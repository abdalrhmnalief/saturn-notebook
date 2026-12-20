/* Unified storage layer (IndexedDB): multi-notebook workspace and
   persistent /data + /output files. File metadata and file bytes live
   in separate stores so listing never loads megabytes into RAM.
   Falls back to localStorage-only (storageOk = false) if IndexedDB
   is unavailable. */
const DB_NAME = "saturn-notebook-db";
const DB_VERSION = 2;
let db = null;
export let storageOk = false;

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx(stores, mode, fn) {
  const t = db.transaction(stores, mode);
  const done = new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
  done.catch(() => {});  // fn may throw first; await done still reports
  const out = await fn(t);
  await done;  // write durability before reporting success
  return out;
}
const normDir = dir => String(dir).replace(/\/+$/, "");

export async function initStorage() {
  if (!window.indexedDB) { storageOk = false; return false; }
  try {
    db = await new Promise((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, DB_VERSION);
      open.onupgradeneeded = e => {
        const d = open.result;
        if (!d.objectStoreNames.contains("notebooks"))
          d.createObjectStore("notebooks", {keyPath: "id"});
        if (!d.objectStoreNames.contains("file_meta"))
          d.createObjectStore("file_meta", {keyPath: "key"});
        if (!d.objectStoreNames.contains("file_blobs"))
          d.createObjectStore("file_blobs", {keyPath: "key"});
        // v1 -> v2: split the old combined files store.
        if (e.oldVersion >= 1 && d.objectStoreNames.contains("files")) {
          const old = open.transaction.objectStore("files");
          const meta = open.transaction.objectStore("file_meta");
          const blobs = open.transaction.objectStore("file_blobs");
          old.openCursor().onsuccess = ev => {
            const cursor = ev.target.result;
            if (!cursor) { d.deleteObjectStore("files"); return; }
            const f = cursor.value;
            meta.put({key: f.key, dir: f.dir, name: f.name,
                      size: f.size, updatedAt: f.updatedAt});
            blobs.put({key: f.key, bytes: f.bytes});
            cursor.continue();
          };
        }
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new Error("indexedDB blocked"));
    });
    db.onclose = () => { storageOk = false; db = null; };
    storageOk = true;
    return true;
  } catch (e) {
    console.error("IndexedDB unavailable, localStorage fallback", e);
    storageOk = false;
    return false;
  }
}

export function newNotebookId() {
  return "nb-" + Date.now().toString(36) + "-"
    + Math.random().toString(36).slice(2, 8);
}

/* ---- notebooks: {id, name, cells, createdAt, updatedAt} ---- */
/** Summaries only (cursor): no cell outputs/images held in RAM. */
export async function listNotebooks() {
  if (!storageOk) return [];
  const out = [];
  await tx("notebooks", "readonly", t => new Promise((resolve, reject) => {
    const cur = t.objectStore("notebooks").openCursor();
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c) { resolve(); return; }
      const n = c.value;
      out.push({id: n.id, name: n.name,
                cellCount: Array.isArray(n.cells) ? n.cells.length : 0,
                createdAt: n.createdAt, updatedAt: n.updatedAt});
      c.continue();
    };
    cur.onerror = () => reject(cur.error);
  }));
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}
export async function getNotebook(id) {
  if (!storageOk || !id) return null;
  return (await tx("notebooks", "readonly",
    t => req(t.objectStore("notebooks").get(id)))) || null;
}
export async function putNotebook(rec) {
  if (!storageOk) return false;
  await tx("notebooks", "readwrite",
    t => req(t.objectStore("notebooks").put(rec)));
  return true;
}
export async function deleteNotebook(id) {
  if (!storageOk) return false;
  await tx("notebooks", "readwrite",
    t => req(t.objectStore("notebooks").delete(id)));
  return true;
}

/* ---- files: file_meta {key,dir,name,size,mtime,updatedAt}
              file_blobs {key,bytes} ---- */
export const FILES_CAP_BYTES = 50 * 1024 * 1024;
export async function putFile(dir, name, bytes, mtime) {
  if (!storageOk) return false;
  dir = normDir(dir);
  const buf = bytes instanceof Uint8Array ? bytes.slice().buffer : bytes;
  const key = dir + "/" + name;
  // Combined /data + /output cap, checked from metadata only.
  const metas = await listFiles();
  const total = metas.reduce((a, f) => a + (f.key === key ? 0 : f.size), 0);
  if (total + buf.byteLength > FILES_CAP_BYTES) return false;
  await tx(["file_meta", "file_blobs"], "readwrite", t => Promise.all([
    req(t.objectStore("file_meta").put({
      key, dir, name, size: buf.byteLength,
      mtime: mtime || null, updatedAt: Date.now()})),
    req(t.objectStore("file_blobs").put({key, bytes: buf})),
  ]));
  return true;
}
/** Metadata only — kilobytes, never the file bytes. */
export async function listFiles(dir) {
  if (!storageOk) return [];
  if (dir) dir = normDir(dir);
  const all = await tx("file_meta", "readonly",
    t => req(t.objectStore("file_meta").getAll()));
  return (all || [])
    .filter(f => !dir || f.dir === dir)
    .sort((a, b) => a.name.localeCompare(b.name));
}
export async function getFileBytes(dir, name) {
  if (!storageOk) return null;
  const rec = await tx("file_blobs", "readonly",
    t => req(t.objectStore("file_blobs").get(normDir(dir) + "/" + name)));
  return rec ? rec.bytes : null;
}
export async function deleteFile(dir, name) {
  if (!storageOk) return false;
  const key = normDir(dir) + "/" + name;
  await tx(["file_meta", "file_blobs"], "readwrite", t => Promise.all([
    req(t.objectStore("file_meta").delete(key)),
    req(t.objectStore("file_blobs").delete(key)),
  ]));
  return true;
}
