import assert from "node:assert/strict";
import test from "node:test";
import {
  ConversionLocks, MAX_PENDING_CONVERSIONS, SESSION_IDLE_MS,
  SESSION_LIFETIME_MS, sessionExpired, remainingUploadBytes,
} from "./video-conversion-sessions.ts";

test("admission is exclusive while separate uploads can proceed", () => {
  const locks = new ConversionLocks();
  const admission = locks.tryAcquire("admission");
  assert.ok(admission);
  assert.equal(locks.tryAcquire("admission"), null);
  const first = locks.tryAcquire("session:first");
  const second = locks.tryAcquire("session:second");
  assert.ok(first && second);
  assert.equal(locks.tryAcquire("session:first"), null);
  admission();
  assert.ok(locks.tryAcquire("admission"));
  first();
  const next = locks.tryAcquire("session:first");
  assert.ok(next);
  first(); // an old release cannot unlock a new operation
  assert.equal(locks.tryAcquire("session:first"), null);
  next();
  second();
  assert.equal(MAX_PENDING_CONVERSIONS, 3);
});

test("only one encoder runs and failure or restart cannot leave a held lock", () => {
  const locks = new ConversionLocks();
  const release = locks.tryAcquire("encoder");
  assert.ok(release);
  assert.equal(locks.tryAcquire("encoder"), null);
  release();
  assert.ok(locks.tryAcquire("encoder"));
  assert.ok(new ConversionLocks().tryAcquire("encoder"));
});

test("abandoned sessions expire quickly but chunk activity extends the idle deadline", () => {
  const created = 1000;
  assert.equal(sessionExpired(created, created, created + SESSION_IDLE_MS), false);
  assert.equal(sessionExpired(created, created, created + SESSION_IDLE_MS + 1), true);
  assert.equal(sessionExpired(created, created + SESSION_IDLE_MS, created + SESSION_IDLE_MS + 1), false);
  assert.equal(sessionExpired(created, created + SESSION_LIFETIME_MS, created + SESSION_LIFETIME_MS + 1), true);
});

test("disk reservation includes only source bytes not already on disk", () => {
  assert.equal(remainingUploadBytes(240, 8), 232);
  assert.equal(remainingUploadBytes(240, 240), 0);
  assert.equal(remainingUploadBytes(240, 250), 0);
});
