import { ASSET_RELEASE } from "./physical-assets.mjs";

// Bump the feature schema when normalization, mask selection or tensor layout
// changes. Include the pinned model/runtime release and exact input bytes.
const SCHEMA = "object-reference-v1";
const DB = "everie-ar-reference-features";
const STORE = "references";
const LIMIT = 12;
const TIMEOUT = 1500;
export async function referenceKey(frame) {
  if (!frame.alpha || !frame.rgba) return null;
  const header = JSON.stringify([SCHEMA, ASSET_RELEASE, frame.rect, frame.rgba.byteLength,
    frame.alpha.byteLength, frame.originalRgba?.byteLength ?? 0]);
  const bytes = await new Blob([header, frame.rgba, frame.alpha, frame.originalRgba ?? new ArrayBuffer(0)]).arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,"0")).join("");
}
function validVector(v) {
  return v instanceof Float32Array && v.length === 384 && v.every(Number.isFinite);
}
function validPatches(patches, minimum) {
  return Array.isArray(patches) && patches.length >= minimum && patches.length <= 256 &&
    patches.every(p => p && Number.isFinite(p.x) && p.x >= 0 && p.x <= 1 &&
      Number.isFinite(p.y) && p.y >= 0 && p.y <= 1 && validVector(p.vector) &&
      (p.contextVector === undefined || validVector(p.contextVector)));
}
export function validReferenceFeatures(record) {
  return record?.schema === SCHEMA && record?.release === ASSET_RELEASE &&
    validPatches(record.patches, 8) &&
    (record.scenePatches === undefined || (validPatches(record.scenePatches, 8) &&
      record.scenePatches.every(p => typeof p.foreground === "boolean")));
}
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB,1);
    let expired = false;
    const timer = setTimeout(() => { expired = true; reject(new Error("Reference cache unavailable")); },TIMEOUT);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE,{keyPath:"key"});
      store.createIndex("writtenAt","writtenAt");
    };
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (expired) request.result.close(); else resolve(request.result);
    };
  });
}
async function transaction(mode, operation) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE,mode);
      let value;
      const timer = setTimeout(() => {
        try { tx.abort(); } catch { /* already finished */ }
        reject(new Error("Reference cache timed out"));
      },TIMEOUT);
      tx.oncomplete = () => { clearTimeout(timer); resolve(value); };
      tx.onabort = tx.onerror = () => { clearTimeout(timer); reject(tx.error); };
      try { operation(tx.objectStore(STORE), result => { value = result; }); }
      catch (error) { clearTimeout(timer); try { tx.abort(); } catch {} reject(error); }
    });
  } finally { db.close(); }
}
export async function readReferenceFeatures(key) {
  if (!key) return null;
  try {
    const record = await transaction("readonly",(store,set) => {
      const request = store.get(key);
      request.onsuccess = () => set(request.result);
    });
    return validReferenceFeatures(record) ? record : null;
  } catch { return null; }
}
export async function writeReferenceFeatures(key, patches, scenePatches) {
  if (!key) return;
  const record = { key, schema: SCHEMA, release: ASSET_RELEASE, writtenAt: Date.now(), patches, scenePatches };
  if (!validReferenceFeatures(record)) return;
  try {
    await transaction("readwrite",store => {
      store.put(record);
      const count = store.count();
      count.onsuccess = () => {
        let extra = count.result - LIMIT;
        if (extra <= 0) return;
        const cursor = store.index("writtenAt").openCursor();
        cursor.onsuccess = () => {
          if (!cursor.result || extra <= 0) return;
          if (cursor.result.primaryKey !== key) { cursor.result.delete(); extra--; }
          if (extra > 0) cursor.result.continue();
        };
      };
    });
  } catch { /* browser quota or private mode must not block AR */ }
}
