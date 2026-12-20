// Boot harness: stub DOM/browser globals, import app.js, report errors.
function makeEl(tag = "div") {
  const el = {
    tagName: tag.toUpperCase(), children: [], dataset: {}, style: {},
    classList: { add(){}, remove(){}, toggle(){}, contains(){ return false; } },
    value: "", textContent: "", innerHTML: "", checked: false, disabled: false,
    addEventListener(){}, removeEventListener(){}, appendChild(c){ this.children.push(c); return c; },
    insertBefore(c){ this.children.push(c); return c; }, remove(){},
    setAttribute(){}, getAttribute(){ return null; }, removeAttribute(){},
    querySelector(){ return makeEl(); }, querySelectorAll(){ return []; },
    closest(){ return null; }, focus(){}, blur(){}, click(){},
    getBoundingClientRect(){ return {left:0, top:0, width:100, height:40}; },
    scrollIntoView(){}, setSelectionRange(){},
  };
  el.style.setProperty = () => {};
  return el;
}
const els = new Map();
globalThis.window = globalThis; globalThis.addEventListener = () => {};
globalThis.document = {
  documentElement: makeEl("html"), body: makeEl("body"),
  querySelector(sel){ if (!els.has(sel)) els.set(sel, makeEl()); return els.get(sel); },
  querySelectorAll(){ return []; },
  createElement(tag){ return makeEl(tag); },
  addEventListener(){},
};
globalThis.localStorage = {
  _m: new Map(),
  getItem(k){ return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v){ this._m.set(k, String(v)); },
  removeItem(k){ this._m.delete(k); },
};
Object.defineProperty(globalThis, "navigator", {value:{vibrate(){return true;}}});
globalThis.DOMParser = class { parseFromString(){ return { querySelectorAll(){ return []; }, body: { innerHTML: "" } }; } };
globalThis.marked = { parse(s){ return "<p>" + s + "</p>"; } };
function makeEditor() {
  return {
    getValue(){ return ""; }, setValue(){}, on(){}, focus(){}, refresh(){},
    getInputField(){ return makeEl("textarea"); },
    setOption(){}, getCursor(){ return {line:0, ch:0}; },
    getLine(){ return ""; }, replaceRange(){}, setCursor(){},
    getWrapperElement(){ return makeEl(); }, lineCount(){ return 1; },
  };
}
globalThis.CodeMirror = { fromTextArea(){ return makeEditor(); } };
globalThis.Worker = class { constructor(){} postMessage(){} terminate(){} };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ packages: [] }) });
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);

await import("./assets/js/app.js");
console.log("BOOT OK");
console.log("hooks:", ["__onBackPressed","__onNotebookOpened","__onNotebookSaved",
  "__onDataFileOpened","__onFileExported","__onDownloadProgress",
  "__onNativeInputRequest"].map(h => h + "=" + typeof globalThis[h]).join(" "));
const nb = await import("./assets/js/notebook.js");
const st = await import("./assets/js/state.js");
console.log("cells:", st.S.cells.length);
const parsed = nb.parseNotebook(JSON.stringify({cells:[
  {cell_type:"code", source:["print(1)"], outputs:[]},
  {cell_type:"markdown", source:["# hi"]}], metadata:{}, nbformat:4, nbformat_minor:5}));
console.log("parseNotebook:", JSON.stringify(parsed));
const json = nb.notebookToJson();
console.log("notebookToJson cells:", JSON.parse(json).cells.length);
setTimeout(() => console.log("DONE"), 300);
