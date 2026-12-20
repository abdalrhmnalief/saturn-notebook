/* Pyodide Web Worker management: RPC, streaming output,
   inline input() (SharedArrayBuffer + native bridge), stop/restart. */
import { S, dataFilesCache, downloadingPackages, inputControl, inputData, interruptBuf, loadedPackages, rpcPending, settings } from "./state.js";
import { $, bridge, buzz, escHtml, fmtSize, setStatus, toast } from "./utils.js";
import { t } from "./i18n.js";
import { FILES_CAP_BYTES, deleteFile, getFileBytes, listFiles,
         putFile, storageOk } from "./storage.js";
import { addCell, autosave, clearErrorLine, completeCache, focusCell, highlightErrorLine, refreshRunButtons, renderCellOutput, renderCell, syncSources } from "./notebook.js";
import { autoLoadCachedImports, cachedFiles, onPkgMessage, preloadCachedLibraries } from "./packages.js";
import { hideCodeKeyboard } from "./keyboard.js";
import { makeBootQueue } from "./reader.js";

/* ---------------- Python engine (Web Worker) ---------------- */
export function rpcCall(method, params, transfer){
  return new Promise((resolve, reject) => {
    if (!S.pyWorker) { reject(new Error("worker not running")); return; }
    const id = ++S.rpcSeq;
    rpcPending.set(id, {resolve, reject});
    S.pyWorker.postMessage({id, method, params: params || {}}, transfer || []);
  });
}
export function onWorkerMessage(e){
  const msg = e.data || {};
  if (msg.type === "event") {
    if (msg.event === "stream") onStreamChunk(msg.kind, msg.text);
    else if (msg.event === "input_request") showInlineInput(msg.prompt);
    else if (msg.event === "pkgMessage") onPkgMessage(msg.name, msg.message);
    return;
  }
  const pending = rpcPending.get(msg.id);
  if (!pending) return;
  rpcPending.delete(msg.id);
  if (msg.ok) pending.resolve(msg.result);
  else pending.reject(new Error(msg.error || "worker error"));
}
export function startWorker(){
  S.pyWorker = new Worker("py-worker.js");
  S.pyWorker.onmessage = onWorkerMessage;
  S.pyWorker.onerror = err => {
    console.error("py-worker", err);
    const failure = new Error(
      (err && err.message) || "Python worker failed to load");
    for (const p of rpcPending.values()) p.reject(failure);
    rpcPending.clear();
  };
  S.pyWorker.postMessage({type: "setBuffers",
                        interrupt: interruptBuf,
                        inputControl, inputData,
                        hasBridge: !!bridge});
}
export async function restoreDataFiles(){
  // Persistent /data + /output from IndexedDB first, then any
  // in-session imports not yet persisted.
  if (storageOk) {
    try {
      for (const f of await listFiles()) {
        const buf = await getFileBytes(f.dir, f.name);
        if (!buf) continue;
        const bytes = new Uint8Array(buf);
        if (f.dir === "data") dataFilesCache.set(f.name, bytes.slice());
        const copy = bytes.slice();
        await rpcCall("fsWrite",
                      {path: "/" + f.dir + "/" + f.name,
                       bytes: copy.buffer},
                      [copy.buffer]);
      }
    } catch(e) { console.error("file restore failed", e); }
  }
  for (const [name, bytes] of dataFilesCache) {
    const copy = bytes.slice();
    await rpcCall("fsWrite",
                  {path: "/data/" + name, bytes: copy.buffer},
                  [copy.buffer]);
  }
}
/** After a successful cell run, mirror /output into IndexedDB. */
export async function syncOutputFiles(){
  if (!storageOk || !S.pyReady) return;
  try {
    const files = await rpcCall("fsList", {dir: "/output"});
    const total = files.reduce((a, f) => a + f.size, 0);
    if (total > FILES_CAP_BYTES) { toast(t("filesTooBig"), 4200); return; }
    const present = new Set(files.map(f => f.name));
    const known = new Map((await listFiles("output"))
      .map(f => [f.name, f]));
    for (const f of files) {
      const old = known.get(f.name);
      // Unchanged size + mtime: do not re-read or re-save the bytes.
      if (old && old.size === f.size && old.mtime === f.mtime) continue;
      const {bytes} = await rpcCall("fsRead", {path: "/output/" + f.name});
      const ok = await putFile("output", f.name,
                               new Uint8Array(bytes), f.mtime);
      if (!ok) { toast(t("filesTooBig"), 4200); return; }
    }
    for (const old of await listFiles("output"))
      if (!present.has(old.name)) await deleteFile("output", old.name);
  } catch(e) { console.error("output sync failed", e); }
}
export function hardRestartWorker(reason){
  const p = doHardRestartWorker(reason);
  S.bootPromise = p;
  return p;
}
async function doHardRestartWorker(reason){
  S.preloadPromise = null;
  if (S.restarting) return;
  S.restarting = true;
  try {
    if (bridge) { try { bridge.cancelAllInputs(); } catch(e) {} }
    if (S.pyWorker) S.pyWorker.terminate();
    for (const p of rpcPending.values())
      p.reject(new Error("kernel restarted"));
    rpcPending.clear();
    loadedPackages.clear();
    completeCache.clear();
    S.pyReady = false;
    S.bootState = "booting";
    setStatus(t("statusLoading"), "booting");
    refreshRunButtons();
    startWorker();
    const {version} = await rpcCall("boot");
    S.pyVersion = version;
    await restoreDataFiles();
    S.pyReady = true;
    S.bootState = "ready";
    setStatus(t("statusReady", {v: S.pyVersion}), "ready");
    if (reason === "killed") toast(t("kernelKilled"), 4200);
    else if (reason === "manual") toast(t("kernelRestarted"));
  } catch(e) {
    console.error(e);
    S.bootState = "error";
    toast(t("bootError") + " " + (e && e.message || e), 5200);
    setStatus(t("statusError"), "");
  } finally {
    S.restarting = false;
    refreshRunButtons();
  }
}
export function stopExecution(){
  if (!S.busy) return;
  cancelInlineInput();
  if (bridge) { try { bridge.cancelAllInputs(); } catch(e) {} }
  if (interruptBuf) {
    Atomics.store(interruptBuf, 0, 2);  // SIGINT -> KeyboardInterrupt
    clearTimeout(S.stopTimer);
    S.stopTimer = setTimeout(() => {
      if (S.busy) hardRestartWorker("killed");
    }, 2500);
  } else {
    hardRestartWorker("killed");
  }
}

/* live streaming output into the running cell */
export function onStreamChunk(kind, text){
  if (!S.runningCell || !S.runningCell.el) return;
  const out = S.runningCell.el.querySelector(".output");
  if (!out) return;
  let pre = out.querySelector(
    kind === "stderr" ? ".live-stderr" : ".live-stdout");
  if (!pre) {
    const block = document.createElement("div");
    block.className = "out-block";
    pre = document.createElement("pre");
    pre.className = kind === "stderr"
      ? "out-error live-stderr" : "out-stdout live-stdout";
    block.appendChild(pre);
    out.appendChild(block);
  }
  pre.textContent += text;
}

/* inline input() inside the running cell */
export const onNativeInputRequest = (id, prompt) =>
  showInlineInput(prompt, id);
export function showInlineInput(prompt, nativeId){
  cancelInlineInput(true);
  if (!S.runningCell || !S.runningCell.el) return;
  if (!nativeId && !inputControl) return;
  S.inlineNativeId = nativeId || null;
  if (S.runningCell.collapsed) {
    S.runningCell.collapsed = false;
    S.runningCell.el.classList.remove("collapsed");
    const btn = S.runningCell.el.querySelector(".collapse-btn");
    if (btn) { btn.textContent = "▾"; btn.title = t("collapse"); }
    if (S.runningCell.editor) S.runningCell.editor.refresh();
  }
  hideCodeKeyboard();  // system keyboard must open for typing
  const out = S.runningCell.el.querySelector(".output");
  const box = document.createElement("div");
  box.className = "inline-input";
  box.innerHTML =
    `<span class="prompt-text" dir="auto"></span>
     <input type="text" dir="auto" autocomplete="off">
     <button class="tbtn primary send"></button>
     <button class="tbtn cancel"></button>`;
  box.querySelector(".prompt-text").textContent = prompt || t("inputPrompt");
  box.querySelector(".send").textContent = t("inputSend");
  box.querySelector(".cancel").textContent = t("inputCancel");
  const input = box.querySelector("input");
  const answer = value => {
    if (S.inlineNativeId && bridge) {
      bridge.submitInput(S.inlineNativeId, value);
      S.inlineNativeId = null;
    } else if (inputControl && inputData) {
      const bytes = new TextEncoder().encode(value);
      const len = Math.min(bytes.length, inputData.length);
      inputData.set(bytes.subarray(0, len));
      Atomics.store(inputControl, 1, len);
      Atomics.store(inputControl, 0, 1);
      Atomics.notify(inputControl, 0);
    }
    box.remove();
    if (S.inlineInputEl === box) S.inlineInputEl = null;
  };
  box.querySelector(".send").onclick = () => answer(input.value);
  box.querySelector(".cancel").onclick = () => cancelInlineInput();
  input.addEventListener("keydown", ev => {
    if (ev.key === "Enter") answer(input.value);
  });
  out.appendChild(box);
  S.inlineInputEl = box;
  box.scrollIntoView({behavior: "smooth", block: "center"});
  setTimeout(() => input.focus(), 60);
}
export function cancelInlineInput(silent){
  if (S.inlineInputEl) { S.inlineInputEl.remove(); S.inlineInputEl = null; }
  if (silent) { S.inlineNativeId = null; return; }
  if (S.inlineNativeId && bridge) {
    bridge.cancelInput(S.inlineNativeId);
    S.inlineNativeId = null;
  }
  if (inputControl
      && Atomics.load(inputControl, 0) === 0 && S.busy) {
    Atomics.store(inputControl, 0, 2);  // cancel -> KeyboardInterrupt
    Atomics.notify(inputControl, 0);
  }
}

export function bootPython(){
  S.bootState = "booting";
  S.bootPromise = (async () => {
    try {
      setStatus(t("statusLoading"), "booting");
      startWorker();
      const {version} = await rpcCall("boot");
      S.pyVersion = version;
      await restoreDataFiles();
      S.pyReady = true;
      S.bootState = "ready";
      setStatus(t("statusReady", {v: S.pyVersion}), "ready");
      refreshRunButtons();
      preloadCachedLibraries();
    } catch (e) {
      console.error(e);
      S.bootState = "error";
      // The overlay is reserved for fatal boot failure only; during a
      // normal boot the notebook is already readable behind it.
      $("#bootMsg").innerHTML =
        t("bootError") + "<br>" +
        escHtml(String(e && e.message || e)) +
        '<br><br><button class="tbtn primary" onclick="location.reload()">'
        + t("retry") + "</button>";
      $("#bootOverlay").classList.add("show");
      setStatus(t("statusError"), "");
      refreshRunButtons();
    }
  })();
  return S.bootPromise;
}

/* Runs requested before the kernel is ready wait for boot, then run
   automatically (deduped per cell / one run-all), instead of being
   refused. */
const bootQueue = makeBootQueue({
  isReady: () => S.pyReady,
  bootPromise: () => S.bootPromise || Promise.resolve(),
  onQueued: () => toast(t("bootQueued"), 3800),
  onFailed: () => toast(t("bootError"), 4600),
  execute: async item => {
    while (S.busy) await new Promise(r => setTimeout(r, 200));
    if (item.all) await runAllNow();
    else if (S.cells.includes(item.cell))
      await runCell(item.cell, item.advance);
  },
});

export async function runCell(cell, advance){
  if (cell.type === "markdown") {
    cell.editingMd = false; renderCell(cell); autosave();
    if (advance) moveToNext(cell);
    return true;
  }
  if (!S.pyReady) {
    if (S.bootState === "error") { toast(t("bootError"), 4600); return; }
    bootQueue.enqueue({cell, advance}, cell);
    return;
  }
  if (S.busy) { toast(t("cellRunning")); return; }
  if (downloadingPackages.size) { toast(t("waitDownload")); return; }
  syncSources();
  clearErrorLine(cell);
  S.busy = true; S.runningCell = cell;
  if (interruptBuf) Atomics.store(interruptBuf, 0, 0);
  refreshRunButtons();
  setStatus(t("statusBusy"), "busy");
  cell.execCount = ++S.execCounter;
  cell.outputs = [];
  if (cell.el) {
    cell.el.classList.add("running");
    cell.el.querySelector(".exec-count").textContent =
      "In [" + cell.execCount + "]:";
    cell.el.querySelector(".output").innerHTML = "";
  }
  try {
    if (S.preloadPromise) await S.preloadPromise;
    await autoLoadCachedImports(cell.source);
    const res = await rpcCall("run",
      {source: cell.source, lang: settings.lang});
    const outs = [];
    if (res.stdout) outs.push({kind:"stdout", text:res.stdout.replace(/\n$/,"")});
    if (res.stderr) outs.push({kind:"error", text:res.stderr.replace(/\n$/,"")});
    for (const d of res.displays || []) outs.push(d);
    if (res.result) outs.push(res.result);
    for (const b64 of res.images || []) outs.push({kind:"img", b64});
    if (res.error) {
      let err = res.error;
      const m = err.match(/ModuleNotFoundError: No module named '([\w.]+)'/);
      if (m) {
        const top = m[1].split(".")[0];
        const pkg = S.packageCatalog.find(p =>
          p.importName === top || p.name === top);
        if (pkg && pkg.kind !== "micropip"
            && pkg.files.every(f => cachedFiles().has(f)))
          err += t("libHintCached");
        else
          err += pkg
            ? t("libHintKnown", {s: fmtSize(pkg.totalBytes)})
            : t("libHintUnknown");
      }
      outs.push({kind:"error", text:err, traceback:true});
    }
    cell.outputs = outs;
  } catch (e) {
    const msg = String(e && e.message || e);
    cell.outputs = [{kind:"error", traceback:true,
                     text: msg === "kernel restarted"
                       ? t("stoppedMsg") : msg}];
  } finally {
    clearTimeout(S.stopTimer);
    cancelInlineInput(true);
    S.busy = false; S.runningCell = null;
    refreshRunButtons();
    completeCache.clear();
    if (cell.el) {
      const failed = cell.outputs.some(o => o.kind === "error");
      cell.el.classList.add(failed ? "flash-err" : "flash-ok");
      setTimeout(() => cell.el &&
        cell.el.classList.remove("flash-ok", "flash-err"), 650);
      buzz(failed ? [18, 45, 18] : [13, 40, 13]);
    }
    if (S.pyReady) setStatus(t("statusReady", {v: S.pyVersion}), "ready");
    if (cell.el) {
      cell.el.classList.remove("running");
      renderCellOutput(cell);
    }
    autosave();
    highlightErrorLine(cell);
    if (!cell.outputs.some(o => o.kind === "error" && o.traceback))
      syncOutputFiles();
    if (advance) moveToNext(cell);
  }
  return !cell.outputs.some(o => o.kind === "error" && o.traceback);
}
export function moveToNext(cell){
  const i = S.cells.indexOf(cell);
  if (i === S.cells.length - 1) addCell(S.cells.length, "code");
  else focusCell(S.cells[i + 1]);
}
export async function runAll(){
  if (S.busy) return;
  if (!S.pyReady) {
    if (S.bootState === "error") { toast(t("bootError"), 4600); return; }
    bootQueue.enqueue({all: true}, "run-all");
    return;
  }
  await runAllNow();
}
async function runAllNow(){
  if (!S.pyReady || S.busy) return;
  const list = [...S.cells];
  for (let i = 0; i < list.length; i++) {
    const cell = list[i];
    if (cell.type !== "code") continue;
    const ok = await runCell(cell, false);
    if (!ok) {
      toast(t("runAllStopped", {n: i + 1}), 4200);
      if (cell.el)
        cell.el.scrollIntoView({behavior:"smooth", block:"center"});
      return;
    }
  }
  toast(t("runAllDone"));
}

