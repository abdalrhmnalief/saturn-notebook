/* Notebook model, CodeMirror rendering, autocomplete,
   .ipynb parse/serialize, sample notebook. */
import { LS_AUTOSAVE, S, settings } from "./state.js";
import { $, bridge, copyText, escHtml, sanitizeHtml, toast, toastAction } from "./utils.js";
import { saveSettings, t } from "./i18n.js";
import { rpcCall, runCell, stopExecution } from "./engine.js";
import { hideCodeKeyboard, showCodeKeyboard } from "./keyboard.js";
import { THEMES } from "./app.js";
import { newNotebookId, putNotebook, storageOk } from "./storage.js";

/* ---------------- notebook model ---------------- */
export function newCell(type="code", source=""){
  return {id: ++S.cellSeq, type, source, outputs: [], execCount: null,
          collapsed: false,
          editor: null, el: null, editingMd: type === "markdown" && !source};
}
export function clearErrorLine(cell){
  if (cell.editor && cell._errorLine != null) {
    try {
      cell.editor.removeLineClass(cell._errorLine, "background",
                                  "cm-error-line");
    } catch(e) {}
    cell._errorLine = null;
  }
}
export function highlightErrorLine(cell){
  clearErrorLine(cell);
  if (!cell.editor) return;
  const err = (cell.outputs || []).find(o => o.traceback);
  if (!err) return;
  const m = String(err.text).match(/File "<cell>", line (\d+)/);
  if (!m) return;
  const line = Number(m[1]) - 1;
  if (line < 0 || line >= cell.editor.lineCount()) return;
  cell.editor.addLineClass(line, "background", "cm-error-line");
  cell._errorLine = line;
}
export function syncSources(){
  for (const c of S.cells) if (c.editor) c.source = c.editor.getValue();
}
export function serializeCurrent(){
  syncSources();
  return {
    name: $("#nbName").value,
    cells: S.cells.map(c => ({type:c.type, source:c.source,
                            outputs:c.outputs, execCount:c.execCount,
                            collapsed: !!c.collapsed})),
  };
}
export async function saveNow(){
  clearTimeout(S.autosaveTimer);
  const data = serializeCurrent();
  if (storageOk && S.activeNotebookId) {
    try {
      await putNotebook({id: S.activeNotebookId, name: data.name,
                         cells: data.cells,
                         createdAt: S.activeCreatedAt || Date.now(),
                         updatedAt: Date.now()});
      const el = $("#savedState");
      if (el) el.textContent = t("savedAuto");
    } catch(e) { console.error("notebook save failed", e); }
  }
  // Light localStorage backup (trimmed progressively under quota).
  try {
    localStorage.setItem(LS_AUTOSAVE, JSON.stringify(data));
    return;
  } catch(e) { /* quota: trim below, code always survives */ }
  try {
    data.cells.forEach(c => c.outputs = c.outputs
      .filter(o => o.kind !== "img")
      .map(o => {
        if (o.kind === "html" && o.html.length > 4000)
          return {...o, html: o.html.slice(0, 4000) + "…"};
        if (o.text && o.text.length > 3000)
          return {...o, text: o.text.slice(0, 3000) + "\n…"};
        return o;
      }));
    localStorage.setItem(LS_AUTOSAVE, JSON.stringify(data));
    return;
  } catch(e) {}
  try {
    data.cells.forEach(c => c.outputs = []);
    localStorage.setItem(LS_AUTOSAVE, JSON.stringify(data));
  } catch(e) { /* give up silently */ }
}
export function autosave(){
  clearTimeout(S.autosaveTimer);
  S.autosaveTimer = setTimeout(saveNow, 400);
}

export function sampleNotebook(){
  return [
    newCell("markdown",
`# مرحباً بك في Saturn Notebook

دفتر **Jupyter** يعمل على جهازك مباشرة، دون خادم ودون اتصال
بالإنترنت بعد التنزيل الأول للمكتبات التي تختارها.

- اضغط ▶ في أي خلية برمجية لتشغيلها
- \`Shift+Enter\` لتشغيل الخلية والانتقال إلى التالية
- من «المكتبات» يمكنك تنزيل numpy وpandas وغيرهما، ويظهر
  حجم كل مكتبة قبل بدء التنزيل`),
    newCell("code",
`# الخلية الأولى: تعمل بيئة بايثون الأساسية دون أي مكتبات
name = "أحمد"
for i in range(1, 4):
    print(f"المحاولة {i} — مرحباً {name}")

numbers = [3, 1, 4, 1, 5, 9]
print("المجموع:", sum(numbers))
print("المتوسط:", sum(numbers) / len(numbers))`),
    newCell("code",
`# إذا كان السطر الأخير تعبيراً، تظهر نتيجته أسفل الخلية كما في Jupyter
squares = [n * n for n in range(1, 8)]
squares`),
    newCell("markdown",
`## تجربة المكتبات

نزّل **numpy** من مدير المكتبات، حيث يظهر حجمها قبل التنزيل،
ثم شغّل الخلية التالية. يحدث التنزيل مرة واحدة، وبعدها تعمل
المكتبة دون اتصال.`),
    newCell("code",
`import numpy as np

arr = np.array([10, 20, 30, 40])
print("المصفوفة:", arr)
print("المتوسط:", arr.mean())
print("القيمة القصوى:", arr.max())`),
    newCell("code",
`# بعد تنزيل pandas وmatplotlib، جرّب ما يلي:
# import pandas as pd
# import matplotlib.pyplot as plt
#
# df = pd.DataFrame({"اليوم": ["السبت", "الأحد", "الاثنين"],
#                    "المبيعات": [120, 200, 160]})
# display(df)
# df.plot(x="اليوم", y="المبيعات", kind="bar")
# plt.show()`),
  ];
}

export function sampleNotebookEn(){
  return [
    newCell("markdown",
`# Welcome to Saturn Notebook

A **Jupyter** notebook running directly on your device, with no
server and no internet needed after the one-time downloads of the
libraries you choose.

- Tap ▶ on any code cell to run it
- \`Shift+Enter\` runs the cell and moves to the next
- In Libraries you can download numpy, pandas and more; every
  size is shown before downloading`),
    newCell("code",
`# First cell: core Python works with no libraries at all
name = "friend"
for i in range(1, 4):
    print(f"Attempt {i} — hello {name}")

numbers = [3, 1, 4, 1, 5, 9]
print("Sum:", sum(numbers))
print("Mean:", sum(numbers) / len(numbers))`),
    newCell("code",
`# If the last line is an expression, its value shows below,
# exactly like Jupyter
squares = [n * n for n in range(1, 8)]
squares`),
    newCell("markdown",
`## Try the libraries

Download **numpy** from the library manager, where its size is
shown before downloading, then run the next cell. The download
happens once; afterwards it works offline.`),
    newCell("code",
`import numpy as np

arr = np.array([10, 20, 30, 40])
print("Array:", arr)
print("Mean:", arr.mean())
print("Max:", arr.max())`),
  ];
}

export function setActiveNotebook(id, createdAt){
  S.activeNotebookId = id;
  S.activeCreatedAt = createdAt || Date.now();
  settings.activeNotebookId = id;
  saveSettings();
}
export function isCurrentEmpty(){
  syncSources();
  return S.cells.every(c => !c.source.trim()
    && !(c.outputs && c.outputs.length));
}
/** Open an external .ipynb as a NEW workspace notebook (unless the
 *  current one is untouched/empty), never destroying current work. */
export async function openExternalNotebook(name, cellData){
  await saveNow();
  if (!isCurrentEmpty() || !S.activeNotebookId)
    setActiveNotebook(newNotebookId(), Date.now());
  loadNotebookData(name, cellData);
  await saveNow();
}
export function loadNotebookData(name, cellData){
  $("#nbName").value = name || "notebook.ipynb";
  S.cells = cellData.map(d => {
    const c = newCell(d.type === "markdown" ? "markdown" : "code", d.source || "");
    c.outputs = d.outputs || [];
    c.execCount = (d.execCount ?? null);
    c.collapsed = !!d.collapsed;
    c.editingMd = false;
    return c;
  });
  if (!S.cells.length) S.cells = [newCell("code", "")];
  S.execCounter = Math.max(0, ...S.cells.map(c => c.execCount || 0));
  renderAll();
  autosave();
}

/* ---------------- code autocomplete ---------------- */
export const PY_KEYWORDS = ["False","None","True","and","as","assert","async","await",
  "break","class","continue","def","del","elif","else","except","finally",
  "for","from","global","if","import","in","is","lambda","nonlocal","not",
  "or","pass","raise","return","try","while","with","yield"];
export const PY_BUILTINS = ["abs","all","any","bool","dict","display","enumerate",
  "float","input","int","isinstance","len","list","max","min","open","print",
  "range","repr","round","set","sorted","str","sum","tuple","type","zip"];
export const SNIPPETS = [
  ["read_csv", "pd.read_csv('/data/')", "pd.read_csv('/data/…')"],
  ["read_excel", "pd.read_excel('/data/')", "pd.read_excel('/data/…')"],
  ["to_excel", "to_excel('clean.xlsx', index=False)", "to_excel('clean.xlsx')"],
  ["to_csv", "to_csv('clean.csv', index=False)", "to_csv('clean.csv')"],
  ["groupby", "groupby('').sum()", "groupby('…').sum()"],
  ["dropna", "dropna()", "dropna()"],
  ["fillna", "fillna(0)", "fillna(0)"],
  ["drop_duplicates", "drop_duplicates()", "drop_duplicates()"],
  ["head", "head()", "head()"],
  ["describe", "describe()", "describe()"],
  ["value_counts", "value_counts()", "value_counts()"],
  ["import_pandas", "import pandas as pd", "import pandas as pd"],
  ["import_numpy", "import numpy as np", "import numpy as np"],
  ["import_matplotlib", "import matplotlib.pyplot as plt",
   "import matplotlib.pyplot as plt"],
];
export const completeCache = new Map();

export function notebookNames(){
  const names = new Set();
  syncSources();
  for (const c of S.cells) {
    if (c.type !== "code") continue;
    const src = c.source;
    for (const m of src.matchAll(/^(?:def|class)\s+([A-Za-z_]\w*)/gm))
      names.add(m[1]);
    for (const m of src.matchAll(/^([A-Za-z_]\w*)\s*=(?!=)/gm))
      names.add(m[1]);
    for (const m of src.matchAll(/import\s+[\w.]+\s+as\s+([A-Za-z_]\w*)/g))
      names.add(m[1]);
    for (const m of src.matchAll(/for\s+([A-Za-z_]\w*)\s+in\b/g))
      names.add(m[1]);
  }
  return names;
}

export function saturnHint(cm, callback){
  const cur = cm.getCursor();
  const line = cm.getLine(cur.line).slice(0, cur.ch);
  const token = cm.getTokenAt(cur);
  if (token.type === "string" || token.type === "comment")
    return callback(null);

  const dotMatch = line.match(/([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\.(\w*)$/);
  if (dotMatch) {
    const expr = dotMatch[1], prefix = dotMatch[2];
    const from = {line: cur.line, ch: cur.ch - prefix.length};
    const finish = names => {
      const list = names
        .filter(n => n.startsWith(prefix))
        .sort()
        .slice(0, 60)
        .map(n => ({text: n, displayText: n}));
      callback(list.length ? {list, from, to: cur} : null);
    };
    if (completeCache.has(expr)) return finish(completeCache.get(expr));
    if (!S.pyReady || S.busy) return callback(null);
    const seq = ++S.completeSeq;
    rpcCall("complete", {expr}).then(names => {
      if (seq !== S.completeSeq) return;  // user kept typing: stale
      completeCache.set(expr, names);
      setTimeout(() => completeCache.delete(expr), 30000);
      finish(names);
    }).catch(() => callback(null));
    return;
  }

  const wordMatch = line.match(/([A-Za-z_]\w*)$/);
  if (!wordMatch) return callback(null);
  const prefix = wordMatch[1];
  if (prefix.length < 1) return callback(null);
  const from = {line: cur.line, ch: cur.ch - prefix.length};

  const candidates = new Map();
  const add = (text, display) => {
    if (text.startsWith(prefix) && text !== prefix && !candidates.has(text))
      candidates.set(text, {text, displayText: display || text});
  };
  for (const n of notebookNames()) add(n);
  const finishList = () => {
    for (const k of PY_KEYWORDS) add(k);
    for (const b of PY_BUILTINS) add(b);
    for (const [key, text, display] of SNIPPETS)
      if (key.startsWith(prefix) || text.startsWith(prefix))
        candidates.set(text, {text, displayText: display});
    const list = [...candidates.values()]
      .sort((a, b) => a.text.length - b.text.length
                      || a.text.localeCompare(b.text))
      .slice(0, 50);
    callback(list.length ? {list, from, to: cur} : null);
  };
  if (S.pyReady && !S.busy) {
    const seq = ++S.completeSeq;
    rpcCall("globals").then(names => {
      if (seq !== S.completeSeq) return;
      for (const n of names) add(n);
      finishList();
    }).catch(finishList);
    return;
  }
  finishList();
}
saturnHint.async = true;

export function hideCompleteBar(){
  const bar = $("#completeBar");
  if (bar) { bar.classList.remove("open"); bar.innerHTML = ""; }
  document.body.classList.remove("complete-open");
}
export function showCompleteBar(cm, result){
  const bar = $("#completeBar");
  if (!result || !result.list || !result.list.length) {
    hideCompleteBar();
    return;
  }
  bar.innerHTML = "";
  for (const item of result.list.slice(0, 30)) {
    const chip = document.createElement("button");
    chip.className = "complete-chip";
    chip.textContent = item.displayText || item.text;
    // mousedown/touchstart before editor blur, so the tap always lands.
    chip.addEventListener("mousedown", e => e.preventDefault());
    chip.onclick = () => {
      cm.replaceRange(item.text, result.from, result.to);
      hideCompleteBar();
      cm.focus();
      // If the inserted text ends with a dot or bracket, keep completing.
      if (/[.(]$/.test(item.text))
        setTimeout(() => triggerComplete(cm), 60);
    };
    bar.appendChild(chip);
  }
  bar.scrollLeft = 0;
  bar.classList.add("open");
  document.body.classList.add("complete-open");
}
export function triggerComplete(cm){
  if (!cm || !settings.autocomplete) { hideCompleteBar(); return; }
  saturnHint(cm, result => {
    if (cm.hasFocus()) showCompleteBar(cm, result);
  });
}

/* ---------------- rendering ---------------- */
export function currentCmTheme(){
  return (THEMES.find(t => t.id === settings.theme) || THEMES[0]).cm;
}
export function applyTheme(){
  document.body.dataset.theme = settings.theme;
  document.body.classList.toggle("line-numbers-on", !!settings.lineNumbers);
  document.documentElement.style.setProperty("--font-size", settings.fontSize + "px");
  for (const c of S.cells) if (c.editor) {
    c.editor.setOption("theme", currentCmTheme());
    c.editor.setOption("lineNumbers", settings.lineNumbers);
    c.editor.refresh();
  }
  document.querySelectorAll(".theme-card").forEach(el =>
    el.classList.toggle("selected", el.dataset.themeId === settings.theme));
  saveSettings();
}

export function outputHtml(outputs){
  return outputs.map(o => {
    if (o.kind === "stdout")
      return `<div class="out-block"><pre class="out-stdout">${escHtml(o.text)}</pre></div>`;
    if (o.kind === "result")
      return `<div class="out-block"><pre class="out-result">${escHtml(o.text)}</pre></div>`;
    if (o.kind === "error")
      return `<div class="out-block"><pre class="out-error">${escHtml(o.text)}</pre></div>`;
    if (o.kind === "html")
      return `<div class="out-block out-html">${sanitizeHtml(o.html)}</div>`;
    if (o.kind === "img")
      return `<div class="out-block"><img class="out-img" src="data:image/png;base64,${o.b64}"></div>`;
    return "";
  }).join("");
}

export function validateFocusedEditor(){
  if (S.lastFocusedEditor
      && !S.cells.some(c => c.editor === S.lastFocusedEditor)) {
    S.lastFocusedEditor = null;
    hideCodeKeyboard();
    hideCompleteBar();
  }
}
export function renderAll(){
  const main = $("#cells");
  main.innerHTML = "";
  S.cells.forEach((cell, idx) => main.appendChild(buildCellEl(cell, idx)));

  const addRow = document.createElement("div");
  addRow.className = "add-row";
  addRow.innerHTML = `
    <button class="add-btn" id="addCode">${t("addCode")}</button>
    <button class="add-btn" id="addMd">${t("addMd")}</button>`;
  main.appendChild(addRow);
  $("#addCode").onclick = () => { addCell(S.cells.length, "code"); };
  $("#addMd").onclick = () => { addCell(S.cells.length, "markdown"); };
  validateFocusedEditor();
}

export function outputText(outputs){
  const parts = [];
  for (const o of outputs || []) {
    if (o.kind === "stdout" || o.kind === "result" || o.kind === "error")
      parts.push(o.text || "");
    else if (o.kind === "html") {
      const doc = new DOMParser().parseFromString(o.html || "", "text/html");
      const rows = doc.querySelectorAll("tr");
      if (rows.length) {
        rows.forEach(tr => parts.push(
          [...tr.querySelectorAll("th,td")]
            .map(td => td.textContent.trim()).join("\t")));
      } else {
        parts.push(doc.body.textContent.trim());
      }
    }
  }
  return parts.filter(p => p !== "").join("\n");
}
export function renderCellOutput(cell){
  if (!cell.el) return;
  const out = cell.el.querySelector(".output");
  if (!out) return;
  const showBar = cell.type === "code" && cell.outputs.length > 0
    && !(S.busy && S.runningCell === cell);
  out.innerHTML = (showBar
    ? `<div class="out-bar">
         <button class="out-bar-btn" data-out="copy">${t("copyOutput")}</button>
         <button class="out-bar-btn" data-out="clear">${t("clearOutput")}</button>
       </div>` : "")
    + outputHtml(cell.outputs);
  const copyBtn = out.querySelector('[data-out="copy"]');
  if (copyBtn) copyBtn.onclick = async () => {
    const text = outputText(cell.outputs);
    if (!text.trim()) { toast(t("outputImageOnly"), 3800); return; }
    if (await copyText(text)) toast(t("outputCopied"));
  };
  const clearBtn = out.querySelector('[data-out="clear"]');
  if (clearBtn) clearBtn.onclick = () => {
    if (S.busy && S.runningCell === cell) return;
    cell.outputs = [];
    cell.execCount = null;
    clearErrorLine(cell);
    const ec = cell.el.querySelector(".exec-count");
    if (ec) ec.textContent = "In [ ]:";
    renderCellOutput(cell);
    autosave();
    toast(t("outputCleared"));
  };
}
export function renderCell(cell){
  const idx = S.cells.indexOf(cell);
  const oldEl = cell.el;
  const fresh = buildCellEl(cell, idx);  // sets cell.el = fresh
  if (oldEl && oldEl.parentNode)
    oldEl.parentNode.replaceChild(fresh, oldEl);
  else
    $("#cells").insertBefore(fresh, $("#cells .add-row"));
  validateFocusedEditor();
}
export function buildCellEl(cell, idx){
  const el = document.createElement("section");
  el.className = "cell" + (cell.collapsed ? " collapsed" : "");
  cell.el = el;
  const isCode = cell.type === "code";
  el.innerHTML = `
    <div class="cell-head">
      <button class="icon-btn collapse-btn" data-act="collapse"
        title="${cell.collapsed ? t("expand") : t("collapse")}">${cell.collapsed ? "▸" : "▾"}</button>
      <span class="exec-count">${isCode
        ? "In [" + (cell.execCount ?? " ") + "]:" : "Markdown"}</span>
      ${isCode
        ? `<button class="run-btn" data-act="run" ${S.busy ? "disabled" : ""}>${t("run")}</button>`
        : `<button class="type-toggle" data-act="toggleMd">${cell.editingMd ? t("preview") : t("edit")}</button>`}
      <span class="spacer"></span>
      <button class="type-toggle" data-act="switchType" title="${t("switchType")}">${isCode ? t("codeToMd") : t("mdToCode")}</button>
      <button class="icon-btn" data-act="up" title="${t("up")}">↑</button>
      <button class="icon-btn" data-act="down" title="${t("down")}">↓</button>
      <button class="icon-btn" data-act="addBelow" title="${t("addBelow")}">＋</button>
      <button class="icon-btn" data-act="duplicate" title="${t("duplicateCell")}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>
      <button class="icon-btn" data-act="copyCell" title="${t("copyCell")}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg></button>
      <button class="icon-btn" data-act="del" title="${t("del")}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg></button>
    </div>
    <div class="cell-preview" data-act="collapse">${escHtml(
      (cell.source.split("\n").find(l => l.trim()) || "…").trim().slice(0, 90))}</div>
    <div class="editor-wrap"></div>
    <div class="output"></div>`;

  el.querySelectorAll("[data-act]").forEach(btn => {
    btn.onclick = () => cellAction(cell, btn.dataset.act);
  });
  if (isCode) renderCellOutput(cell);

  const wrap = el.querySelector(".editor-wrap");
  if (!isCode && !cell.editingMd) {
    const div = document.createElement("div");
    div.className = "md-rendered";
    div.innerHTML = window.marked
      ? sanitizeHtml(marked.parse(cell.source || t("mdEmpty")))
      : escHtml(cell.source);
    div.ondblclick = () => { cell.editingMd = true; renderCell(cell); focusCell(cell); };
    wrap.appendChild(div);
    cell.editor = null;
  } else {
    const ta = document.createElement("textarea");
    ta.value = cell.source;
    wrap.appendChild(ta);
    cell.editor = CodeMirror.fromTextArea(ta, {
      mode: isCode ? "python" : "markdown",
      theme: currentCmTheme(),
      lineNumbers: settings.lineNumbers,
      indentUnit: 4, tabSize: 4, indentWithTabs: false,
      autoCloseBrackets: true, matchBrackets: true,
      styleActiveLine: true, lineWrapping: true,
      viewportMargin: Infinity,
      extraKeys: {
        "Ctrl-Space": cm => triggerComplete(cm),
        "Shift-Enter": () => runCell(cell, true),
        "Ctrl-Enter": () => runCell(cell, false),
        "Cmd-Enter": () => runCell(cell, false),
        "Tab": cm => {
          if (cm.somethingSelected()) cm.indentSelection("add");
          else cm.replaceSelection("    ", "end");
        },
      },
    });
    if (isCode && settings.codeKeyboard !== false && !S.systemKbMode) {
      try {
        cell.editor.getInputField().setAttribute("inputmode", "none");
      } catch(e) {}
    }
    requestAnimationFrame(() => cell.editor && cell.editor.refresh());
    cell.editor.on("change", () => { cell.source = cell.editor.getValue(); clearErrorLine(cell); autosave(); });
    cell.editor.on("focus", () => {
      S.lastFocusedEditor = cell.editor;
      if (isCode && settings.codeKeyboard !== false && !S.systemKbMode)
        showCodeKeyboard();
    });
    cell.editor.on("blur", () => {
      setTimeout(() => {
        const ae = document.activeElement;
        if (!ae || !ae.classList.contains("complete-chip"))
          hideCompleteBar();
        if ((!ae || !ae.closest("#codeKeyboard"))
            && !S.cells.some(c => c.type === "code" && c.editor
                                && c.editor.hasFocus()))
          hideCodeKeyboard();
      }, 180);
    });
    if (isCode) {
      const scheduleHint = cm => {
        if (settings.autocomplete === false) return;
        clearTimeout(cm._hintTimer);
        cm._hintTimer = setTimeout(() => {
          if (!cm.hasFocus()) return;
          const cur = cm.getCursor();
          const before = cm.getLine(cur.line).slice(0, cur.ch);
          if (/[A-Za-z0-9_.]$/.test(before)) triggerComplete(cm);
          else hideCompleteBar();
        }, 180);
      };
      // "change" fires reliably with mobile IMEs (Gboard composition),
      // unlike inputRead which some keyboards never send.
      cell.editor.on("change", (cm, change) => {
        if (change.origin === "setValue") return;
        scheduleHint(cm);
      });
      cell.editor.on("cursorActivity", cm => {
        if (cm.somethingSelected()) hideCompleteBar();
      });
    }
  }
  return el;
}

export function expandCell(cell){
  if (!cell.collapsed) return;
  cell.collapsed = false;
  if (cell.el) {
    cell.el.classList.remove("collapsed");
    const btn = cell.el.querySelector(".collapse-btn");
    if (btn) { btn.textContent = "▾"; btn.title = t("collapse"); }
  }
  if (cell.editor) cell.editor.refresh();
}
export function flashCell(cell){
  if (!cell.el) return;
  cell.el.classList.remove("flash-nav");
  void cell.el.offsetWidth;  // restart the pulse animation
  cell.el.classList.add("flash-nav");
  clearTimeout(cell._flashTimer);
  cell._flashTimer = setTimeout(() =>
    cell.el && cell.el.classList.remove("flash-nav"), 1100);
}
export function focusCell(cell){
  if (cell.editor) { cell.editor.focus(); cell.editor.setCursor(cell.editor.lineCount(), 0); }
  if (cell.el) cell.el.scrollIntoView({behavior:"smooth", block:"center"});
}
export function addCell(atIndex, type){
  syncSources();
  const c = newCell(type, "");
  S.cells.splice(atIndex, 0, c);
  const el = buildCellEl(c, atIndex);
  const main = $("#cells");
  const ref = S.cells[atIndex + 1]?.el || main.querySelector(".add-row");
  main.insertBefore(el, ref);
  autosave(); focusCell(c);
}
export function cellAction(cell, act){
  syncSources();
  const i = S.cells.indexOf(cell);
  if (act === "collapse") {
    cell.collapsed = !cell.collapsed;
    if (cell.el) {
      cell.el.classList.toggle("collapsed", cell.collapsed);
      const btn = cell.el.querySelector(".collapse-btn");
      if (btn) {
        btn.textContent = cell.collapsed ? "▸" : "▾";
        btn.title = cell.collapsed ? t("expand") : t("collapse");
      }
      const prev = cell.el.querySelector(".cell-preview");
      if (prev) prev.textContent =
        (cell.source.split("\n").find(l => l.trim()) || "…")
          .trim().slice(0, 90);
    }
    autosave();
    if (!cell.collapsed && cell.editor) cell.editor.refresh();
  }
  else if (act === "run") {
    if (S.busy && S.runningCell === cell) stopExecution();
    else runCell(cell, false);
  }
  else if (act === "toggleMd") {
    cell.editingMd = !cell.editingMd;
    renderCell(cell); autosave();
    if (cell.editingMd) focusCell(cell);
  }
  else if (act === "switchType") {
    cell.type = cell.type === "code" ? "markdown" : "code";
    cell.editingMd = cell.type === "markdown";
    cell.outputs = []; cell.execCount = null;
    renderCell(cell); autosave();
  }
  else if (act === "up" && i > 0) {
    [S.cells[i-1], S.cells[i]] = [S.cells[i], S.cells[i-1]];
    cell.el.parentNode.insertBefore(cell.el, S.cells[i].el);
    if (cell.editor) cell.editor.refresh();
    if (S.cells[i].editor) S.cells[i].editor.refresh();
    autosave();
  }
  else if (act === "down" && i < S.cells.length - 1) {
    [S.cells[i+1], S.cells[i]] = [S.cells[i], S.cells[i+1]];
    S.cells[i].el.parentNode.insertBefore(S.cells[i].el, cell.el);
    if (cell.editor) cell.editor.refresh();
    if (S.cells[i].editor) S.cells[i].editor.refresh();
    autosave();
  }
  else if (act === "addBelow") addCell(i + 1, "code");
  else if (act === "copyCell") {
    const text = cell.editor ? cell.editor.getValue() : cell.source;
    if (!text.trim()) { toast(t("cellEmpty")); return; }
    copyText(text).then(ok => { if (ok) toast(t("cellCopied")); });
  }
  else if (act === "duplicate") {
    const copy = newCell(cell.type, cell.source);
    copy.outputs = JSON.parse(JSON.stringify(cell.outputs || []));
    copy.collapsed = cell.collapsed;
    copy.editingMd = cell.editingMd;
    S.cells.splice(i + 1, 0, copy);
    const el = buildCellEl(copy, i + 1);
    cell.el.after(el);
    autosave();
    focusCell(copy);
  }
  else if (act === "del") {
    if (S.cells.length === 1) { toast(t("keepOneCell")); return; }
    const snapshot = {type: cell.type, source: cell.source,
      outputs: JSON.parse(JSON.stringify(cell.outputs || [])),
      execCount: cell.execCount, collapsed: cell.collapsed,
      editingMd: cell.editingMd};
    S.cells.splice(i, 1);
    if (cell.el) cell.el.remove();
    validateFocusedEditor();
    autosave();
    toastAction(t("cellDeleted"), t("undo"), () => {
      const restored = newCell(snapshot.type, snapshot.source);
      restored.outputs = snapshot.outputs;
      restored.execCount = snapshot.execCount;
      restored.collapsed = snapshot.collapsed;
      restored.editingMd = snapshot.editingMd;
      const at = Math.min(i, S.cells.length);
      S.cells.splice(at, 0, restored);
      const el = buildCellEl(restored, at);
      const main = $("#cells");
      const ref = S.cells[at + 1] && S.cells[at + 1].el;
      if (ref) main.insertBefore(el, ref);
      else main.insertBefore(el, $("#cells .add-row"));
      autosave();
      focusCell(restored);
    });
  }
}
export function refreshRunButtons(){
  document.querySelectorAll(".cell").forEach(el => {
    const btn = el.querySelector(".run-btn");
    if (!btn) return;
    const isRunning = S.busy && S.runningCell && S.runningCell.el === el;
    btn.disabled = S.busy && !isRunning;
    btn.classList.toggle("stop", !!isRunning);
    btn.textContent = isRunning ? t("stop") : t("run");
  });
  const all = $("#btnRunAll");
  all.disabled = false;  // tappable during boot: queues run-all
  all.classList.toggle("stop", S.busy);
  all.textContent = S.busy ? t("stop") : t("runAll");
  all.removeAttribute("data-i18n");
  // keyboard run key mirrors busy state
  document.querySelectorAll("#codeKeyboard .kb-key").forEach(b => {
    if (b.dataset.key === "▶") {
      b.textContent = S.busy ? "■" : "▶";
      b.classList.toggle("stop", S.busy);
      b.classList.toggle("run", !S.busy);
    }
  });
}


/* ---------------- .ipynb open / save ---------------- */
export function notebookToJson(){
  syncSources();
  return JSON.stringify({
    cells: S.cells.map(c => ({
      cell_type: c.type,
      execution_count: c.type === "code" ? c.execCount : null,
      metadata: c.collapsed
        ? {collapsed: true, jupyter: {source_hidden: true}} : {},
      outputs: c.type === "code" ? c.outputs.map(o => {
        if (o.kind === "error" && o.traceback) {
          const lines = o.text.split("\n");
          const last = [...lines].reverse().find(l => l.trim()) || "";
          const m = last.match(/^([\w.]+(?:Error|Exception|Interrupt|Exit)):\s*(.*)$/);
          return {output_type:"error",
                  ename: m ? m[1] : "Error",
                  evalue: m ? m[2] : last,
                  traceback: lines};
        }
        if (o.kind === "stdout" || o.kind === "error")
          return {output_type:"stream",
                  name:o.kind === "error" ? "stderr" : "stdout",
                  text:o.text + "\n"};
        if (o.kind === "img")
          return {output_type:"display_data", metadata:{},
                  data:{"image/png":o.b64}};
        if (o.kind === "html")
          return {output_type:"display_data", metadata:{},
                  data:{"text/html":o.html}};
        return {output_type:"execute_result", execution_count:c.execCount,
                metadata:{}, data:{"text/plain":o.text}};
      }) : [],
      source: c.source.split("\n").map((l, i, a) =>
        i < a.length - 1 ? l + "\n" : l),
    })),
    metadata: {
      kernelspec: {display_name:"Python 3", language:"python", name:"python3"},
      language_info: {name:"python"},
    },
    nbformat: 4, nbformat_minor: 5,
  }, null, 1);
}
export function parseNotebook(text){
  const nb = JSON.parse(text);
  if (!nb || !Array.isArray(nb.cells))
    throw new Error(t("invalidNotebook"));
  return nb.cells.map(c => {
    const source = Array.isArray(c.source) ? c.source.join("") : (c.source || "");
    const outputs = [];
    for (const o of c.outputs || []) {
      if (o.output_type === "stream")
        outputs.push({kind: o.name === "stderr" ? "error" : "stdout",
                      text: (Array.isArray(o.text) ? o.text.join("") : o.text || "").replace(/\n$/,"")});
      else if (o.output_type === "error")
        outputs.push({kind:"error", traceback:true,
                      text: (o.traceback || []).join("\n").replace(/\[[0-9;]*m/g,"")
                            || (o.ename + ": " + o.evalue)});
      else if (o.data && o.data["image/png"])
        outputs.push({kind:"img", b64: String(o.data["image/png"]).replace(/\s/g,"")});
      else if (o.data && o.data["text/html"])
        outputs.push({kind:"html",
                      html: Array.isArray(o.data["text/html"])
                        ? o.data["text/html"].join("") : o.data["text/html"]});
      else if (o.data && o.data["text/plain"])
        outputs.push({kind:"result",
                      text: Array.isArray(o.data["text/plain"])
                        ? o.data["text/plain"].join("") : o.data["text/plain"]});
    }
    return {type: c.cell_type === "markdown" ? "markdown" : "code",
            source, outputs,
            collapsed: !!(c.metadata && (c.metadata.collapsed ||
              (c.metadata.jupyter && c.metadata.jupyter.source_hidden))),
            execCount: c.execution_count ?? null};
  });
}
export const onNotebookOpened = async function(b64, name){
  if (!b64) { toast(t("noFileOpened")); return; }
  try {
    const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
    const text = new TextDecoder("utf-8").decode(bytes);
    await openExternalNotebook(name, parseNotebook(text));
    toast(t("openedFile", {n: name}));
  } catch(e) {
    toast(t("readFail", {e: e.message}), 4200);
  }
};
export const onNotebookSaved = function(ok){
  toast(ok ? t("savedOk") : t("savedFail"));
};
export function openNotebook(){
  if (bridge) { bridge.openNotebook(); return; }
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = ".ipynb,application/json";
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try { await openExternalNotebook(f.name, parseNotebook(await f.text())); }
    catch(e) { toast(t("readFail", {e: e.message}), 4200); }
  };
  inp.click();
}
export function saveNotebook(){
  let name = $("#nbName").value.trim() || "notebook.ipynb";
  if (!name.endsWith(".ipynb")) name += ".ipynb";
  $("#nbName").value = name;
  const content = notebookToJson();
  if (bridge) { bridge.saveNotebook(content, name); return; }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], {type:"application/json"}));
  a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}

