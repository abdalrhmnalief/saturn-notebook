

/* Shared mutable state + settings.
   ES module bindings cannot be reassigned from another module, so the
   app's top-level `let` variables live on this object as S.<name>. */
export const APP_VERSION = "3.2.0";
export const S = {
  pyWorker: null, rpcSeq: 0, runningCell: null, stopTimer: null,
  pyReady: false, busy: false, execCounter: 0,
  bootPromise: null, bootState: "booting",  // booting | ready | error
  cells: [], cellSeq: 0, packageCatalog: [], pyVersion: "",
  preloadPromise: null,
  autosaveTimer: null, lastFocusedEditor: null, completeSeq: 0,
  restarting: false, inlineInputEl: null, inlineNativeId: null,
  downloadingCard: null, newArmed: false, restartArmed: false,
  audioCtx: null, kbShift: false, systemKbMode: false,
  activeNotebookId: null, activeCreatedAt: null,
};
export const rpcPending = new Map();
export const sabAvailable = window.crossOriginIsolated
  && typeof SharedArrayBuffer === "function";
export const interruptBuf = sabAvailable
  ? new Int32Array(new SharedArrayBuffer(4)) : null;
export const inputControl = sabAvailable
  ? new Int32Array(new SharedArrayBuffer(8)) : null;
export const inputData = sabAvailable
  ? new Uint8Array(new SharedArrayBuffer(64 * 1024)) : null;
export const dataFilesCache = new Map();  // /data imports, restored on restart
export const loadedPackages = new Set();   // imported in this session
export const downloadingPackages = new Set();

export const LS_SETTINGS = "saturn-nb-settings";
export const LS_AUTOSAVE = "saturn-nb-autosave";
export function lsGetMigrated(newKey, oldKey){
  let v = localStorage.getItem(newKey);
  if (v === null) {
    v = localStorage.getItem(oldKey);
    if (v !== null) {
      try {
        localStorage.setItem(newKey, v);
        localStorage.removeItem(oldKey);
      } catch(e) {}
    }
  }
  return v;
}
export const settings = Object.assign(
  {theme:"dracula", fontSize:15, lineNumbers:true, lang:"ar", uiScale:100, btnStyle:"pill", autocomplete:true, showCompleteBtn:true, pressFx:true, codeKeyboard:true, kbScale:100, preloadLibs:false},
  JSON.parse(lsGetMigrated(LS_SETTINGS, "shadow-nb-settings") || "{}"));

