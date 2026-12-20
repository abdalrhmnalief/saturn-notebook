/* UI wiring, themes/settings, data import/export, init,
   and explicit registration of every window.* hook Android calls. */
import { APP_VERSION, LS_AUTOSAVE, S, dataFilesCache, lsGetMigrated, settings } from "./state.js";
import { $, bridge, buzz, bytesToBase64, copyText, escHtml, fmtSize, mimeForFile, popSound, toast } from "./utils.js";
import { applyLanguage, saveSettings, t } from "./i18n.js";
import { addCell, applyTheme, autosave, buildCellEl, expandCell, flashCell, focusCell, hideCompleteBar, loadNotebookData, newCell, openNotebook, renderAll, sampleNotebook, sampleNotebookEn, saveNotebook, saveNow, serializeCurrent, setActiveNotebook, syncSources, triggerComplete, onNotebookOpened, onNotebookSaved } from "./notebook.js";
import { deleteFile, deleteNotebook, getNotebook, initStorage,
         listFiles, listNotebooks, newNotebookId, putFile,
         putNotebook, storageOk } from "./storage.js";
import { bootPython, cancelInlineInput, hardRestartWorker, rpcCall, runAll, stopExecution, onNativeInputRequest } from "./engine.js";
import { loadCatalog, renderPackages, onDownloadProgress, preloadCachedLibraries } from "./packages.js";
import { hideCodeKeyboard } from "./keyboard.js";
import { extractHeadings, findMatches } from "./reader.js";

/* Local error boundary: keep the last 20 errors for diagnostics. */
const errorLog = [];
function logError(kind, msg){
  errorLog.push(new Date().toISOString() + " [" + kind + "] " + msg);
  if (errorLog.length > 20) errorLog.shift();
}
window.addEventListener("error", e =>
  logError("error", (e.message || e.type)
    + (e.filename ? " @ " + e.filename + ":" + e.lineno : "")));
window.addEventListener("unhandledrejection", e =>
  logError("rejection", String(e.reason && e.reason.message || e.reason)));
export const onFileTooBig = function(){
  toast(t("fileTooBig"), 4600);
};

export const THEMES = [
  {id:"dracula",  name:"دراكولا الليلي", nameEn:"Dracula Night", cm:"dracula",
   sw:["#282a36","#bd93f9","#ff79c6","#50fa7b"]},
  {id:"light",    name:"النهاري النظيف", nameEn:"Clean Daylight", cm:"eclipse",
   sw:["#ffffff","#6c3fd4","#c2185b","#1a8f4a"]},
  {id:"sepia",    name:"الورقي الدافئ", nameEn:"Warm Paper", cm:"solarized light",
   sw:["#fdf6e3","#b58900","#cb4b16","#5d7d1e"]},
  {id:"midnight", name:"منتصف الليل", nameEn:"Midnight", cm:"material-palenight",
   sw:["#0d1220","#5ea8ff","#7ee0d2","#3ddc97"]},
  {id:"forest",   name:"الغابة الهادئة", nameEn:"Quiet Forest", cm:"monokai",
   sw:["#14201a","#8fd14f","#ffd166","#69db7c"]},
  {id:"matte",    name:"الأسود المطفي", nameEn:"Matte Black", cm:"material-darker",
   sw:["#0a0a0a","#bdbdbd","#7dd3a8","#4ade80"]},
  {id:"shadow",   name:"الظل", nameEn:"Shadow", cm:"base16-dark",
   sw:["#0b0c10","#c7cede","#e53935","#69db7c"]},
  {id:"gruvbox",  name:"جروف بوكس", nameEn:"Gruvbox", cm:"gruvbox-dark",
   sw:["#282828","#fabd2f","#fe8019","#b8bb26"]},
  {id:"hc-dark",  name:"تباين عالٍ داكن", nameEn:"High Contrast Dark", cm:"hc-dark",
   sw:["#0A0D12","#60A5FA","#C4B5FD","#4ADE80"]},
  {id:"hc-light", name:"تباين عالٍ فاتح", nameEn:"High Contrast Light", cm:"hc-light",
   sw:["#FAF9F5","#2563EB","#7C3AED","#15803D"]},
];


export const onDataFileOpened = async function(b64, name){
  if (!b64) return;
  if (!S.pyReady) { toast(t("dataImportWait"), 3800); return; }
  try {
    const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
    const safe = (name || "data.csv").replace(/[^\w.\- ]/g, "_");
    dataFilesCache.set(safe, bytes);  // survives worker restarts
    putFile("data", safe, bytes);     // and app restarts (IndexedDB)
    const copy = bytes.slice();
    await rpcCall("fsWrite",
                  {path: "/data/" + safe, bytes: copy.buffer},
                  [copy.buffer]);
    const ext = safe.split(".").pop().toLowerCase();
    let snippet;
    if (ext === "csv" || ext === "tsv")
      snippet = "import pandas as pd\n\ndf = pd.read_csv('/data/" + safe + "')\ndf.head()";
    else if (ext === "xlsx" || ext === "xls")
      snippet = "import pandas as pd\n\n# تتطلب مكتبة openpyxl من مدير المكتبات\n"
        + "df = pd.read_excel('/data/" + safe + "')\ndf.head()";
    else if (ext === "json")
      snippet = "import pandas as pd\n\ndf = pd.read_json('/data/" + safe + "')\ndf.head()";
    else
      snippet = "with open('/data/" + safe + "', encoding='utf-8') as f:\n"
        + "    print(f.read()[:1000])";
    syncSources();
    const c = newCell("code", snippet);
    S.cells.push(c);
    const el = buildCellEl(c, S.cells.length - 1);
    $("#cells").insertBefore(el, $("#cells .add-row"));
    autosave(); focusCell(c);
    toast(t("dataImported", {n: safe}), 3800);
  } catch(e) {
    toast(t("readFail", {e: e.message}), 4200);
  }
};
export const onFileExported = function(ok){
  toast(ok ? t("fileExported") : t("exportFail"));
};

export async function renderExportList(){
  const list = $("#exportList");
  list.innerHTML = "";
  for (const dir of ["output", "data"]) {
    let files = [];
    if (S.pyReady) {
      try { files = await rpcCall("fsList", {dir: "/" + dir}); }
      catch(e) { files = []; }
    }
    if (!files.length && storageOk)
      files = (await listFiles(dir)).map(f => ({name: f.name, size: f.size}));
    const head = document.createElement("div");
    head.className = "drawer-section";
    head.textContent = t(dir === "output" ? "outputFiles" : "dataFiles");
    list.appendChild(head);
    if (!files.length) {
      const empty = document.createElement("div");
      empty.className = "sub";
      empty.textContent = t("exportEmpty");
      list.appendChild(empty);
      continue;
    }
    for (const {name, size} of files) {
      const div = document.createElement("div");
      div.className = "pkg";
      div.innerHTML = `
        <div class="pkg-top"><span class="pkg-name">${escHtml(name)}</span></div>
        <div class="pkg-meta">
          <span class="pkg-size">${fmtSize(size)}</span>
          <span class="pkg-actions">
            <button class="dl-btn save">${t("saveToDevice")}</button>
            <button class="dl-btn del">${t("deleteFile")}</button>
          </span>
        </div>`;
      div.querySelector(".save").onclick = async () => {
        try {
          const {bytes} = await rpcCall("fsRead",
                                        {path: "/" + dir + "/" + name});
          const arr = new Uint8Array(bytes);
          if (bridge) {
            bridge.saveBinaryFile(bytesToBase64(arr), name, mimeForFile(name));
          } else {
            const a = document.createElement("a");
            a.href = URL.createObjectURL(
              new Blob([arr], {type: mimeForFile(name)}));
            a.download = name; a.click();
            URL.revokeObjectURL(a.href);
          }
        } catch(e) { toast(t("exportFail")); }
      };
      div.querySelector(".del").onclick = async () => {
        await deleteFile(dir, name);
        if (dir === "data") dataFilesCache.delete(name);
        if (S.pyReady) {
          try { await rpcCall("fsDelete", {path: "/" + dir + "/" + name}); }
          catch(e) {}
        }
        renderExportList();
      };
      list.appendChild(div);
    }
  }
}

/* ---------------- My Notebooks workspace ---------------- */
export async function createNotebook(name, cellData){
  await saveNow();
  setActiveNotebook(newNotebookId(), Date.now());
  loadNotebookData(name, cellData);
  await saveNow();
}
export async function openNotebookRecord(id){
  if (id === S.activeNotebookId) { closeOverlays(); return; }
  const rec = await getNotebook(id);
  if (!rec) return;
  await saveNow();
  setActiveNotebook(rec.id, rec.createdAt);
  loadNotebookData(rec.name, rec.cells);
  closeOverlays();
  preloadCachedLibraries();
}
export async function renderNotebooks(){
  const list = $("#nbList");
  const notebooks = await listNotebooks();
  list.innerHTML = "";
  for (const rec of notebooks) {
    const div = document.createElement("div");
    div.className = "pkg nb-card"
      + (rec.id === S.activeNotebookId ? " nb-current" : "");
    const when = new Date(rec.updatedAt).toLocaleString(
      settings.lang === "en" ? "en-GB" : "ar-EG",
      {day:"numeric", month:"short", hour:"2-digit", minute:"2-digit"});
    div.innerHTML = `
      <div class="pkg-top"><span class="pkg-name">${escHtml(rec.name)}</span>
        ${rec.id === S.activeNotebookId
          ? `<span class="nb-badge">${t("currentNb")}</span>` : ""}</div>
      <div class="pkg-meta">
        <span class="pkg-size">${t("cellsCount", {n: rec.cellCount})}
          · ${t("lastEdit", {d: when})}</span>
        <span class="pkg-actions">
          <button class="dl-btn dup">${t("duplicate")}</button>
          <button class="dl-btn del">${t("deleteNb")}</button>
        </span>
      </div>`;
    div.onclick = () => openNotebookRecord(rec.id);
    div.querySelector(".dup").onclick = async e => {
      e.stopPropagation();
      await saveNow();
      const fresh = await getNotebook(rec.id);
      await putNotebook({id: newNotebookId(),
        name: fresh.name.replace(/\.ipynb$/i, "") + t("copySuffix")
              + ".ipynb",
        cells: fresh.cells, createdAt: Date.now(),
        updatedAt: Date.now()});
      toast(t("nbDuplicated"));
      renderNotebooks();
    };
    let armed = false;
    div.querySelector(".del").onclick = async e => {
      e.stopPropagation();
      const all = await listNotebooks();
      if (all.length <= 1) { toast(t("lastNbKeep")); return; }
      if (!armed) {
        armed = true;
        toast(t("deleteNbConfirm"), 3800);
        setTimeout(() => armed = false, 4000);
        return;
      }
      await deleteNotebook(rec.id);
      toast(t("nbDeleted"));
      if (rec.id === S.activeNotebookId) {
        const next = await getNotebook((await listNotebooks())[0].id);
        setActiveNotebook(next.id, next.createdAt);
        loadNotebookData(next.name, next.cells);
      }
      renderNotebooks();
    };
    list.appendChild(div);
  }
}

/* ---------------- UI wiring ---------------- */
export function openOverlay(id){
  $("#" + id).classList.add("open");
  if (id === "libOverlay") renderPackages();
  if (id === "nbOverlay") renderNotebooks();
}
export function closeOverlays(){
  document.querySelectorAll(".overlay.open")
    .forEach(o => o.classList.remove("open"));
}
export function openDrawer(){
  $("#drawer").classList.add("open");
  $("#drawerScrim").classList.add("open");
  $("#drawer").setAttribute("aria-hidden", "false");
}
export function closeDrawer(){
  $("#drawer").classList.remove("open");
  $("#drawerScrim").classList.remove("open");
  $("#drawer").setAttribute("aria-hidden", "true");
}
$("#btnMenu").onclick = openDrawer;
$("#drawerScrim").onclick = closeDrawer;
document.querySelectorAll("#drawer .menu-item").forEach(b =>
  b.addEventListener("click", closeDrawer));
document.querySelectorAll(".lang-btn").forEach(b => {
  b.onclick = () => {
    if (settings.lang !== b.dataset.lang) {
      settings.lang = b.dataset.lang;
      applyLanguage();
    }
  };
});
export const onBackPressed = function(){
  if (!$("#searchBar").hidden) { closeSearch(); return true; }
  if ($("#tocOverlay").classList.contains("open")) {
    $("#tocOverlay").classList.remove("open"); return true;
  }
  if ($("#completeBar").classList.contains("open")) {
    hideCompleteBar(); return true;
  }
  if ($("#codeKeyboard").classList.contains("open")) {
    hideCodeKeyboard();
    if (S.lastFocusedEditor) S.lastFocusedEditor.getInputField().blur();
    return true;
  }
  if ($("#drawer").classList.contains("open")) { closeDrawer(); return true; }
  if (document.querySelector(".overlay.open")) { closeOverlays(); return true; }
  return false;
};
document.querySelectorAll("[data-close]").forEach(b =>
  b.onclick = () => $("#" + b.dataset.close).classList.remove("open"));
document.querySelectorAll(".overlay").forEach(o =>
  o.addEventListener("click", e => { if (e.target === o) o.classList.remove("open"); }));

$("#btnOpen").onclick = openNotebook;
$("#btnImportData").onclick = () => {
  if (!S.pyReady) { toast(t("dataImportWait"), 3800); return; }
  if (bridge) { bridge.openDataFile(); return; }
  const inp = document.createElement("input");
  inp.type = "file";
  inp.accept = ".csv,.tsv,.xlsx,.xls,.json,.txt";
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    window.__onDataFileOpened(bytesToBase64(bytes), f.name);
  };
  inp.click();
};
$("#btnExportFiles").onclick = () => {
  renderExportList();
  openOverlay("exportOverlay");
};
$("#btnSave").onclick = saveNotebook;
$("#btnRunAll").onclick = () => { if (S.busy) stopExecution(); else runAll(); };
$("#btnLibs").onclick = () => openOverlay("libOverlay");
$("#btnLibsBottom").onclick = () => openOverlay("libOverlay");
$("#btnAddCell").onclick = () => addCell(S.cells.length, "code");
// Keep the keyboard up: never let the toggle (or the suggestion strip)
// steal focus from the editor.
$("#btnComplete").addEventListener("pointerdown", e => e.preventDefault());
$("#btnComplete").addEventListener("mousedown", e => e.preventDefault());
$("#completeBar").addEventListener("pointerdown", e => {
  if (e.target.closest(".complete-chip")) e.preventDefault();
});
$("#btnComplete").onclick = () => {
  settings.autocomplete = settings.autocomplete === false;
  applyUiPrefs();
  const cm = S.lastFocusedEditor
    || (S.cells.find(c => c.type === "code" && c.editor) || {}).editor;
  if (!settings.autocomplete) {
    hideCompleteBar();
    if (cm && !cm.hasFocus()) cm.focus();
    return;
  }
  if (cm) { if (!cm.hasFocus()) cm.focus();
            setTimeout(() => triggerComplete(cm), 80); }
};
$("#btnTheme").onclick = () => openOverlay("themeOverlay");
$("#btnSettings").onclick = () => openOverlay("settingsOverlay");
$("#btnFoldAll").onclick = () => {
  syncSources();
  const anyOpen = S.cells.some(c => !c.collapsed);
  S.cells.forEach(c => {
    c.collapsed = anyOpen;
    if (c.el) {
      c.el.classList.toggle("collapsed", anyOpen);
      const btn = c.el.querySelector(".collapse-btn");
      if (btn) {
        btn.textContent = anyOpen ? "▸" : "▾";
        btn.title = anyOpen ? t("expand") : t("collapse");
      }
      const prev = c.el.querySelector(".cell-preview");
      if (prev) prev.textContent =
        (c.source.split("\n").find(l => l.trim()) || "…")
          .trim().slice(0, 90);
    }
    if (!anyOpen && c.editor) c.editor.refresh();
  });
  autosave();
  toast(anyOpen ? t("foldedAll") : t("expandedAll"));
};
$("#btnClearOut").onclick = () => {
  S.cells.forEach(c => {
    c.outputs = []; c.execCount = null;
    if (c.el) {
      const out = c.el.querySelector(".output");
      if (out) out.innerHTML = "";
      const ec = c.el.querySelector(".exec-count");
      if (ec && c.type === "code") ec.textContent = "In [ ]:";
    }
  });
  S.execCounter = 0; autosave();
  toast(t("clearedOutputs"));
};
$("#btnNew").onclick = () => createNotebook(t("newName"),
  [{type:"code", source:"", outputs:[], execCount:null}]);
$("#btnSample").onclick = async () => {
  const cells = settings.lang === "en" ? sampleNotebookEn() : sampleNotebook();
  await createNotebook(t("sampleName"), cells.map(c => ({
    type: c.type, source: c.source, outputs: [], execCount: null,
    collapsed: !!c.collapsed})));
  toast(t("sampleReady"));
};
$("#btnMyNotebooks").onclick = () => openOverlay("nbOverlay");
$("#btnDiagnostics").onclick = async () => {
  const report = [
    "Saturn Notebook v" + APP_VERSION,
    "crossOriginIsolated: " + !!window.crossOriginIsolated,
    "SharedArrayBuffer: " + (typeof SharedArrayBuffer === "function"),
    "IndexedDB ok: " + storageOk,
    "online: " + navigator.onLine,
    "userAgent: " + navigator.userAgent,
    "errors (" + errorLog.length + "):",
    ...errorLog,
  ].join("\n");
  if (await copyText(report)) toast(t("diagnosticsCopied"));
  else toast(report.slice(0, 200), 6000);
};
$("#btnNbNew").onclick = async () => {
  await createNotebook(t("newName"),
    [{type:"code", source:"", outputs:[], execCount:null}]);
  closeOverlays();
};
$("#btnNbOpen").onclick = () => { closeOverlays(); openNotebook(); };
$("#btnRestart").onclick = () => {
  if (!S.restartArmed) {
    S.restartArmed = true;
    toast(t("restartConfirm"), 3800);
    setTimeout(() => S.restartArmed = false, 4000);
    return;
  }
  S.restartArmed = false;
  saveNow();  // writes IDB + local backup before kernel restart
  clearTimeout(S.stopTimer);
  cancelInlineInput(true);
  hardRestartWorker("manual");
};
$("#nbName").addEventListener("input", autosave);

/* themes */
export function buildThemeGrid(){
  $("#themeGrid").innerHTML = THEMES.map(th => `
    <div class="theme-card" data-theme-id="${th.id}">
      <div class="swatches">${th.sw.map(c =>
        `<span style="background:${c}"></span>`).join("")}</div>
      ${settings.lang === "en" ? th.nameEn : th.name}
    </div>`).join("");
  document.querySelectorAll(".theme-card").forEach(card => {
    card.onclick = () => {
      settings.theme = card.dataset.themeId;
      applyTheme();
      toast(t("themeChanged"));
    };
  });
  document.querySelectorAll(".theme-card").forEach(el =>
    el.classList.toggle("selected", el.dataset.themeId === settings.theme));
}
buildThemeGrid();
document.querySelector(".app-ver").textContent =
  "Saturn Notebook · v" + APP_VERSION;
$("#creditsVersion").textContent = "v" + APP_VERSION;

/* settings */
export const fontRange = $("#fontSizeRange");
fontRange.value = settings.fontSize;
$("#fontSizeVal").textContent = settings.fontSize + "px";
fontRange.oninput = () => {
  settings.fontSize = Number(fontRange.value);
  $("#fontSizeVal").textContent = settings.fontSize + "px";
  applyTheme();
};
export const acChk = $("#autocompleteChk");
acChk.checked = settings.autocomplete !== false;
acChk.onchange = () => {
  settings.autocomplete = acChk.checked;
  if (!settings.autocomplete) hideCompleteBar();
  applyUiPrefs();
};
export const lnChk = $("#lineNumbersChk");
lnChk.checked = settings.lineNumbers;
lnChk.onchange = () => { settings.lineNumbers = lnChk.checked; applyTheme(); };

/* ---------------- UI scale + button styles ---------------- */
export const BTN_STYLES = ["pill", "rounded", "square", "soft", "ghost", "gradient"];
export function applyUiPrefs(){
  document.body.dataset.btnStyle = settings.btnStyle || "pill";
  document.body.style.zoom = "";
  document.documentElement.style.setProperty(
    "--ui-scale", (settings.uiScale || 100) / 100);
  const cbtn = $("#btnComplete");
  if (cbtn) {
    cbtn.style.display = settings.showCompleteBtn === false ? "none" : "";
    const on = settings.autocomplete !== false;
    cbtn.textContent = t(on ? "completeOn" : "completeOff");
    cbtn.classList.toggle("on", on);
    cbtn.classList.toggle("off", !on);
    cbtn.removeAttribute("data-i18n");
  }
  const scChk = $("#showCompleteChk");
  if (scChk) scChk.checked = settings.showCompleteBtn !== false;
  const acChk2 = $("#autocompleteChk");
  if (acChk2) acChk2.checked = settings.autocomplete !== false;
  const range = $("#uiScaleRange");
  if (range) range.value = settings.uiScale || 100;
  const val = $("#uiScaleVal");
  if (val) val.textContent = (settings.uiScale || 100) + "%";
  document.querySelectorAll(".btn-style-card").forEach(el =>
    el.classList.toggle("selected", el.dataset.style === settings.btnStyle));
  saveSettings();
}
export function buildBtnStyleGrid(){
  const grid = $("#btnStyleGrid");
  if (!grid) return;
  grid.innerHTML = BTN_STYLES.map(st => `
    <div class="btn-style-card" data-style="${st}">
      <button class="btn-preview" data-style="${st}" tabindex="-1">▶</button>
      ${t("style" + st[0].toUpperCase() + st.slice(1))}
    </div>`).join("");
  grid.querySelectorAll(".btn-style-card").forEach(card => {
    card.onclick = () => {
      settings.btnStyle = card.dataset.style;
      applyUiPrefs();
    };
  });
  applyUiPrefs();
}
$("#uiScaleRange").oninput = e => {
  settings.uiScale = Number(e.target.value);
  applyUiPrefs();
  for (const c of S.cells) if (c.editor) c.editor.refresh();
};
$("#showCompleteChk").onchange = e => {
  settings.showCompleteBtn = e.target.checked;
  applyUiPrefs();
};

/* ---------------- press feedback ---------------- */

$("#preloadLibsChk").checked = settings.preloadLibs === true;
$("#preloadLibsChk").onchange = e => {
  settings.preloadLibs = e.target.checked;
  saveSettings();
  if (settings.preloadLibs) preloadCachedLibraries();
};
$("#pressFxChk").checked = settings.pressFx !== false;
$("#pressFxChk").onchange = e => {
  settings.pressFx = e.target.checked;
  saveSettings();
  if (settings.pressFx) { buzz(16); popSound(560); }
};



/* ---------------- reader: table of contents + search ---------------- */
function openToc(){
  syncSources();
  const list = $("#tocList");
  list.innerHTML = "";
  const headings = extractHeadings(S.cells);
  if (!headings.length) {
    const empty = document.createElement("div");
    empty.className = "sub toc-empty";
    empty.textContent = t("tocEmpty");
    list.appendChild(empty);
  }
  for (const h of headings) {
    const btn = document.createElement("button");
    btn.className = "toc-item toc-lvl" + h.level;
    btn.textContent = h.text;
    btn.onclick = () => {
      $("#tocOverlay").classList.remove("open");
      expandCell(h.cell);
      if (h.cell.el)
        h.cell.el.scrollIntoView({behavior: "smooth", block: "start"});
      flashCell(h.cell);
    };
    list.appendChild(btn);
  }
  openOverlay("tocOverlay");
}
$("#btnToc").onclick = openToc;

let searchMatches = [], searchIdx = -1, searchTimer = null;
function clearSearchMark(){
  document.querySelectorAll(".cell.search-current")
    .forEach(el => el.classList.remove("search-current"));
}
function updateSearchCount(){
  $("#searchCount").textContent =
    (searchMatches.length ? searchIdx + 1 : 0)
    + " / " + searchMatches.length;
}
function gotoMatch(i){
  if (!searchMatches.length) { searchIdx = -1; updateSearchCount(); return; }
  searchIdx = ((i % searchMatches.length) + searchMatches.length)
    % searchMatches.length;
  const cell = searchMatches[searchIdx].cell;
  expandCell(cell);
  clearSearchMark();
  if (cell.el) {
    cell.el.classList.add("search-current");
    cell.el.scrollIntoView({behavior: "smooth", block: "center"});
  }
  flashCell(cell);
  updateSearchCount();
}
function runSearch(){
  syncSources();
  searchMatches = findMatches(S.cells, $("#searchInput").value);
  if (searchMatches.length) gotoMatch(0);
  else { searchIdx = -1; clearSearchMark(); updateSearchCount(); }
}
function openSearch(){
  $("#searchBar").hidden = false;
  const inp = $("#searchInput");
  inp.focus();
  inp.select();
  if (inp.value) runSearch();
}
function closeSearch(){
  $("#searchBar").hidden = true;
  searchMatches = []; searchIdx = -1;
  clearSearchMark();
  updateSearchCount();
  $("#searchInput").blur();
}
$("#btnSearch").onclick = () =>
  $("#searchBar").hidden ? openSearch() : closeSearch();
$("#searchClose").onclick = closeSearch;
$("#searchNext").onclick = () => gotoMatch(searchIdx + 1);
$("#searchPrev").onclick = () => gotoMatch(searchIdx - 1);
$("#searchInput").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 150);
});
$("#searchInput").addEventListener("keydown", e => {
  if (e.key === "Enter") {
    e.preventDefault();
    gotoMatch(searchIdx + (e.shiftKey ? -1 : 1));
  }
});

/* ---------------- init ---------------- */
/* Every hook the Android shell calls, registered explicitly. */
window.__onBackPressed = onBackPressed;
window.__onNotebookOpened = onNotebookOpened;
window.__onNotebookSaved = onNotebookSaved;
window.__onDataFileOpened = onDataFileOpened;
window.__onFileExported = onFileExported;
window.__onDownloadProgress = onDownloadProgress;
window.__onNativeInputRequest = onNativeInputRequest;
window.__onFileTooBig = onFileTooBig;

(async function init(){
  document.body.dataset.theme = settings.theme;
  document.documentElement.style.setProperty(
    "--font-size", settings.fontSize + "px");
  applyTheme();
  applyUiPrefs();
  loadCatalog();
  bootPython();
  const ok = await initStorage();
  if (!ok) toast(t("storageFallback"), 4200);
  let restored = false;
  if (ok) {
    const notebooks = await listNotebooks();
    if (notebooks.length) {
      const summary = notebooks.find(
        n => n.id === settings.activeNotebookId) || notebooks[0];
      const rec = await getNotebook(summary.id);
      setActiveNotebook(rec.id, rec.createdAt);
      loadNotebookData(rec.name, rec.cells);
      restored = true;
    }
  }
  if (!restored) {
    // First run / migration: localStorage autosave becomes the first
    // IndexedDB notebook; the light backup stays in place.
    let saved = null;
    try {
      saved = JSON.parse(
        lsGetMigrated(LS_AUTOSAVE, "shadow-nb-autosave") || "null");
    } catch(e) { /* corrupted autosave: fall back to sample */ }
    setActiveNotebook(newNotebookId(), Date.now());
    if (saved && Array.isArray(saved.cells) && saved.cells.length) {
      loadNotebookData(saved.name, saved.cells);
    } else {
      S.cells = settings.lang === "en" ? sampleNotebookEn() : sampleNotebook();
      $("#nbName").value = t("sampleName");
      renderAll();
    }
    await saveNow();
  }
  applyLanguage(true);  // cells already rendered above
  // Workspace restored: a notebook arriving from "Open with"/Share can
  // now safely open on top of it without racing the restore.
  if (bridge && bridge.notifyReady) bridge.notifyReady();
})();
