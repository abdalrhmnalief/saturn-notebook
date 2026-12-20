/* Custom code keyboard + system-keyboard switching. */
import { S, settings } from "./state.js";
import { $, buzz } from "./utils.js";
import { saveSettings } from "./i18n.js";
import { hideCompleteBar, triggerComplete } from "./notebook.js";
import { runCell, stopExecution } from "./engine.js";
import { applyUiPrefs } from "./app.js";

/* ---------------- custom code keyboard ---------------- */
export const KB_ROWS = [
  {cls:"symbols", keys:["Auto","↶","↷","(",")","[","]","{","}",":",";",
    "'","\"","=","_",".",",","+","-","*","/","%","#","<",">","!","&","|","\\","@","$","?","~","`"]},
  {cls:"num", keys:["1","2","3","4","5","6","7","8","9","0"]},
  {cls:"", keys:["q","w","e","r","t","y","u","i","o","p"]},
  {cls:"", keys:["a","s","d","f","g","h","j","k","l"]},
  {cls:"", keys:["⇧","z","x","c","v","b","n","m","⌫"]},
  {cls:"", keys:["⇥","AR/EN","←","→","␣","▶","⏎","⌄"]},
];
export function kbLabel(key){
  if (S.kbShift && /^[a-z]$/.test(key)) return key.toUpperCase();
  if (key === "␣") return "space";
  return key;
}
export function buildCodeKeyboard(){
  const kb = $("#codeKeyboard");
  const oldStrip = kb.querySelector(".kb-row.symbols");
  const stripScroll = oldStrip ? oldStrip.scrollLeft : 0;
  kb.innerHTML = "";
  document.documentElement.style.setProperty(
    "--kb-scale", (settings.kbScale || 100) / 100);
  for (const row of KB_ROWS) {
    const r = document.createElement("div");
    r.className = "kb-row " + row.cls;
    for (const key of row.keys) {
      const isStrip = row.cls === "symbols";
      const b = document.createElement(isStrip ? "div" : "button");
      b.className = "kb-key"
        + (key === "␣" ? " space" : "")
        + (["⇧","⌫","⇥","⌄","←","→","AR/EN"].includes(key) ? " fn" : "")
        + (key === "▶" ? (S.busy ? " stop" : " run") : "")
        + (key === "⏎" ? " enter wide" : "")
        + (key === "⇧" && S.kbShift ? " shift-on" : "")
        + (["⇧","⌫"].includes(key) ? " wide" : "");
      b.textContent = key === "▶" && S.busy ? "■" : kbLabel(key);
      b.dataset.key = key;
      if (isStrip) {
        let startX = 0, startY = 0, startT = 0;
        b.addEventListener("pointerdown", e => {
          e.preventDefault();  // no editor blur; strip still scrolls
          startX = e.clientX; startY = e.clientY; startT = Date.now();
        });
        b.addEventListener("pointerup", e => {
          const moved = Math.hypot(e.clientX - startX, e.clientY - startY);
          if (moved < 12 && Date.now() - startT < 600) kbPress(key);
        });
      } else if (["⌫","←","→"].includes(key)) {
        let delay = null, repeat = null;
        const stop = () => { clearTimeout(delay); clearInterval(repeat); };
        b.addEventListener("pointerdown", e => {
          e.preventDefault();
          kbPress(key);
          delay = setTimeout(() => {
            repeat = setInterval(() => kbPress(key), 55);
          }, 380);
        });
        ["pointerup","pointerleave","pointercancel"].forEach(ev =>
          b.addEventListener(ev, stop));
      } else {
        b.addEventListener("pointerdown", e => {
          e.preventDefault();  // keep editor focus + cursor
          kbPress(key);
        });
      }
      r.appendChild(b);
    }
    kb.appendChild(r);
  }
  const strip = kb.querySelector(".kb-row.symbols");
  if (strip && stripScroll) strip.scrollLeft = stripScroll;
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty(
      "--kb-height", kb.offsetHeight + "px");
  });
}
export function updateKbShift(){
  // Relabel letter keys in place — no rebuild, no flicker,
  // and the symbol strip keeps its scroll position.
  document.querySelectorAll("#codeKeyboard .kb-key").forEach(b => {
    const key = b.dataset.key;
    if (/^[a-z]$/.test(key)) b.textContent = kbLabel(key);
    if (key === "⇧") b.classList.toggle("shift-on", S.kbShift);
  });
}
export function showCodeKeyboard(){
  if (settings.codeKeyboard === false) return;
  buildCodeKeyboard();
  $("#codeKeyboard").classList.add("open");
  document.body.classList.add("kb-open");
}
export function hideCodeKeyboard(){
  $("#codeKeyboard").classList.remove("open");
  document.body.classList.remove("kb-open");
}
export function kbPress(key){
  const cm = S.lastFocusedEditor;
  buzz(8);
  if (key === "⌄") { hideCodeKeyboard(); if (cm) cm.getInputField().blur(); return; }
  if (key === "Auto") {
    settings.autocomplete = settings.autocomplete === false;
    applyUiPrefs();
    if (!settings.autocomplete) hideCompleteBar();
    else if (cm) setTimeout(() => triggerComplete(cm), 60);
    return;
  }
  if (!cm) return;
  if (key === "↶") { cm.undo(); cm.focus(); return; }
  if (key === "↷") { cm.redo(); cm.focus(); return; }
  if (key === "AR/EN") {
    // Temporary switch to the system keyboard (e.g. for Arabic).
    S.systemKbMode = true;
    hideCodeKeyboard();
    $("#kbReturnBtn").classList.add("open");
    for (const c of S.cells) {
      if (c.type === "code" && c.editor) {
        try { c.editor.getInputField().removeAttribute("inputmode"); }
        catch(e) {}
      }
    }
    if (cm) {
      // blur + refocus so Android WebView actually opens the IME.
      cm.getInputField().blur();
      setTimeout(() => cm.focus(), 80);
    }
    return;
  }
  if (key === "▶") {
    if (S.busy) { stopExecution(); return; }
    const cell = S.cells.find(c => c.editor === cm)
      || S.cells.find(c => c.type === "code");
    if (cell) runCell(cell, false);
    return;
  }
  if (key === "⇧") { S.kbShift = !S.kbShift; updateKbShift(); return; }
  cm.focus();
  if (key === "⌫") {
    if (cm.somethingSelected()) cm.replaceSelection("");
    else cm.execCommand("delCharBefore");
  } else if (key === "⏎") {
    const cur = cm.getCursor();
    const line = cm.getLine(cur.line);
    const indent = (line.match(/^\s*/) || [""])[0]
      + (/[:({\[]\s*$/.test(line.slice(0, cur.ch)) ? "    " : "");
    cm.replaceSelection("\n" + indent);
  } else if (key === "⇥") {
    cm.replaceSelection("    ");
  } else if (key === "←") {
    cm.execCommand("goCharLeft");
  } else if (key === "→") {
    cm.execCommand("goCharRight");
  } else if (key === "␣") {
    cm.replaceSelection(" ");
  } else {
    cm.replaceSelection(kbLabel(key));
    if (S.kbShift && /^[a-z]$/.test(key)) {
      S.kbShift = false; updateKbShift();
    }
  }
  cm.scrollIntoView(null, 90);
}
$("#codeKbChk").checked = settings.codeKeyboard !== false;
$("#codeKbChk").onchange = e => {
  settings.codeKeyboard = e.target.checked;
  saveSettings();
  if (!settings.codeKeyboard) {
    hideCodeKeyboard();
    S.systemKbMode = false;
    $("#kbReturnBtn").classList.remove("open");
  }
  for (const c of S.cells) {
    if (c.type === "code" && c.editor) {
      try {
        const inp = c.editor.getInputField();
        if (settings.codeKeyboard) inp.setAttribute("inputmode", "none");
        else inp.removeAttribute("inputmode");
      } catch(err) {}
    }
  }
};
export const kbRange = $("#kbSizeRange");
kbRange.value = settings.kbScale || 100;
$("#kbSizeVal").textContent = (settings.kbScale || 100) + "%";
kbRange.oninput = e => {
  settings.kbScale = Number(e.target.value);
  $("#kbSizeVal").textContent = settings.kbScale + "%";
  saveSettings();
  if ($("#codeKeyboard").classList.contains("open")) buildCodeKeyboard();
};

$("#kbReturnBtn").addEventListener("pointerdown", e => e.preventDefault());
$("#kbReturnBtn").onclick = () => {
  S.systemKbMode = false;
  $("#kbReturnBtn").classList.remove("open");
  for (const c of S.cells) {
    if (c.type === "code" && c.editor) {
      try { c.editor.getInputField().setAttribute("inputmode", "none"); }
      catch(e) {}
    }
  }
  const cm = S.lastFocusedEditor;
  if (cm) {
    // blur first so Android WebView closes the system keyboard,
    // then refocus + show the code keyboard. The blur handler's
    // 180ms check sees the editor focused again and stays open.
    cm.getInputField().blur();
    setTimeout(() => { cm.focus(); showCodeKeyboard(); }, 80);
  } else {
    showCodeKeyboard();
  }
};

