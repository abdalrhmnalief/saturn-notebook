// In-memory IndexedDB shim + storage layer test.
const stores = { notebooks: new Map(), file_meta: new Map(), file_blobs: new Map() };
function fakeReq(result) {
  const r = { result, error: null };
  queueMicrotask(() => r.onsuccess && r.onsuccess());
  return r;
}
function makeStore(name) {
  const map = stores[name];
  const keyOf = v => v.id ?? v.key;
  return {
    getAll: () => fakeReq([...map.values()]),
    get: k => fakeReq(map.get(k)),
    put: v => { map.set(keyOf(v), v); return fakeReq(keyOf(v)); },
    delete: k => { map.delete(k); return fakeReq(undefined); },
    openCursor() {
      const entries = [...map.values()]; let i = 0;
      const r = { error: null };
      const step = () => {
        r.result = i < entries.length
          ? { value: entries[i], continue(){ i++; queueMicrotask(step); } }
          : null;
        r.onsuccess && r.onsuccess();
      };
      queueMicrotask(step);
      return r;
    },
  };
}
globalThis.window = globalThis;
globalThis.indexedDB = {
  open() {
    const r = { error: null };
    const db = {
      objectStoreNames: { contains: n => n in stores },
      createObjectStore(name) { stores[name] = stores[name] || new Map(); },
      transaction(store) {
        const t = { error: null, objectStore: n => makeStore(n) };
        queueMicrotask(() => queueMicrotask(() => t.oncomplete && t.oncomplete()));
        return t;
      },
    };
    r.result = db;
    queueMicrotask(() => { r.onupgradeneeded && r.onupgradeneeded({oldVersion:0});
                           r.onsuccess && r.onsuccess(); });
    return r;
  },
};
const st = await import("./assets/js/storage.js");
console.log("init:", await st.initStorage(), "ok:", st.storageOk);
await st.putNotebook({id:"a", name:"one.ipynb", cells:[{type:"code",source:"x=1"}],
                      createdAt:1, updatedAt:100});
await st.putNotebook({id:"b", name:"two.ipynb", cells:[],
                      createdAt:2, updatedAt:200});
console.log("list order:", (await st.listNotebooks()).map(n=>n.id+":"+n.cellCount).join(","));
console.log("get a:", (await st.getNotebook("a")).name);
await st.putFile("data", "sales.csv", new Uint8Array([1,2,3]));
await st.putFile("output", "clean.xlsx", new Uint8Array([9,9]));
console.log("files meta:", (await st.listFiles()).map(f=>f.key+":"+f.size+":bytes="+(f.bytes!==undefined)).join(" "));
console.log("getFileBytes:", new Uint8Array(await st.getFileBytes("data/", "sales.csv")).join(","));
await st.deleteFile("output", "clean.xlsx");
console.log("after delete:", (await st.listFiles()).length);
await st.deleteNotebook("b");
console.log("notebooks left:", (await st.listNotebooks()).length);
console.log("STORAGE TEST DONE");
