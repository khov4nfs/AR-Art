import assert from "node:assert/strict";
import test from "node:test";
import { isTrustedEverieOrigin, isRequestOriginTrusted, getTrustedOrigins } from "./everie-request-origin.ts";

test("permits the exact EVERIE origin", () => {
  assert.equal(isTrustedEverieOrigin("https://everievn.com", "https://everievn.com"), true);
});
test("rejects cross-origin and subdomain CSRF", () => {
  assert.equal(isTrustedEverieOrigin("https://evil.example", "https://everievn.com"), false);
  assert.equal(isTrustedEverieOrigin("https://everievn.com.evil.example", "https://everievn.com"), false);
  assert.equal(isTrustedEverieOrigin("http://everievn.com", "https://everievn.com"), false);
});
test("rejects missing or invalid origins", () => {
  assert.equal(isTrustedEverieOrigin(null, "https://everievn.com"), false);
  assert.equal(isTrustedEverieOrigin("not-a-url", "https://everievn.com"), false);
});

test("isRequestOriginTrusted accepts matching request origin and localhost equivalents", () => {
  const req = new Request("http://localhost:3005/api/test", {
    headers: { origin: "http://127.0.0.1:3005" },
  });
  const origins = getTrustedOrigins(req);
  assert.ok(origins.includes("http://localhost:3005"));
  assert.ok(origins.includes("http://127.0.0.1:3005"));
  assert.equal(isRequestOriginTrusted(req), true);
});

test("isRequestOriginTrusted accepts reverse proxy / Cloudflare tunnel forwarded origin", () => {
  const req = new Request("http://127.0.0.1:3005/api/test", {
    headers: {
      origin: "https://tunnel.example.com",
      "x-forwarded-host": "tunnel.example.com",
      "x-forwarded-proto": "https",
    },
  });
  assert.equal(isRequestOriginTrusted(req), true);
});

test("isRequestOriginTrusted rejects cross-origin request even through tunnel", () => {
  const req = new Request("http://127.0.0.1:3005/api/test", {
    headers: {
      origin: "https://evil.example.com",
      "x-forwarded-host": "tunnel.example.com",
      "x-forwarded-proto": "https",
    },
  });
  assert.equal(isRequestOriginTrusted(req), false);
});

test("isRequestOriginTrusted falls back to referer header if origin is absent", () => {
  const req = new Request("http://127.0.0.1:3005/api/test", {
    headers: {
      referer: "http://127.0.0.1:3005/create",
    },
  });
  assert.equal(isRequestOriginTrusted(req), true);
});

