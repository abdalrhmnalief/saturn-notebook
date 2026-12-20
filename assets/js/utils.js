/* DOM helpers, sanitizer, toast, press feedback. */
import { S, settings } from "./state.js";

export function $(s, el=document){ return el.querySelector(s); }
export const bridge = window.AndroidBridge || null;

export function toast(msg, ms=2600){
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), ms);
}
export async function copyText(text){
  if (bridge && bridge.copyToClipboard) {
    try { if (bridge.copyToClipboard(text)) return true; } catch(e) {}
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch(e) { /* fall through to execCommand */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch(e) { return false; }
}
export function toastAction(msg, label, fn, ms=6000){
  const el = $("#toast");
  el.innerHTML = "";
  const span = document.createElement("span");
  span.textContent = msg;
  const btn = document.createElement("button");
  btn.className = "toast-action";
  btn.textContent = label;
  btn.onclick = () => { el.classList.remove("show"); fn(); };
  el.append(span, btn);
  el.classList.add("show");
  clearTimeout(el._h);
  el._h = setTimeout(() => el.classList.remove("show"), ms);
}
export function setStatus(text, cls=""){
  const el = $("#pyStatus");
  el.textContent = "";
  if (cls.split(/\s+/).includes("booting")) {
    const dot = document.createElement("span");
    dot.className = "pulse-dot";
    dot.setAttribute("aria-hidden", "true");
    el.appendChild(dot);
  }
  const label = document.createElement("span");
  label.textContent = text;
  el.appendChild(label);
  el.className = "status " + cls;
}
export function fmtSize(bytes){
  if (!bytes && bytes !== 0) return "؟";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024*1024) return (bytes/1024).toFixed(0) + " KB";
  return (bytes/1024/1024).toFixed(1) + " MB";
}
export function sanitizeHtml(html){
  const doc = new DOMParser().parseFromString(String(html), "text/html");
  doc.querySelectorAll(
    "script,iframe,object,embed,form,link,meta,base,frame,frameset,style")
    .forEach(el => el.remove());
  doc.querySelectorAll("*").forEach(el => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      const compact = val.replace(/[\u0000-\u0020]+/g, "");
      if (name.startsWith("on") || name === "srcdoc"
          || ((name === "href" || name === "src" || name === "xlink:href"
               || name === "action" || name === "formaction")
              && (compact.startsWith("javascript:")
                  || compact.startsWith("vbscript:")
                  || compact.startsWith("data:text/html")))
          || (name === "style"
              && (val.includes("expression(") || val.includes("javascript:"))))
        el.removeAttribute(attr.name);
    }
  });
  return doc.body.innerHTML;
}
export function escHtml(s){
  return String(s).replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}


export function bytesToBase64(bytes){
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}

export function mimeForFile(name){
  const ext = name.split(".").pop().toLowerCase();
  return {xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          csv:"text/csv", json:"application/json", txt:"text/plain",
          png:"image/png", pdf:"application/pdf"}[ext]
         || "application/octet-stream";
}

export function popSound(freq){
  try {
    if (!S.audioCtx)
      S.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (S.audioCtx.state === "suspended") S.audioCtx.resume();
    const t0 = S.audioCtx.currentTime;
    const osc = S.audioCtx.createOscillator();
    const gain = S.audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, t0);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.55, t0 + 0.09);
    gain.gain.setValueAtTime(0.055, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.1);
    osc.connect(gain).connect(S.audioCtx.destination);
    osc.start(t0); osc.stop(t0 + 0.11);
  } catch(e) {}
}
export function buzz(pattern){
  if (settings.pressFx === false) return;
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch(e) {}
}
export function pressFeedback(el, x, y){
  if (settings.pressFx === false) return;
  // ripple
  const rect = el.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * 2.1;
  const r = document.createElement("span");
  r.className = "ripple";
  r.style.width = r.style.height = size + "px";
  r.style.left = (x - rect.left) + "px";
  r.style.top = (y - rect.top) + "px";
  el.appendChild(r);
  setTimeout(() => r.remove(), 480);
  // haptics + sound, tuned per button kind
  const act = el.dataset.act || "";
  if (el.classList.contains("run-btn") || el.id === "btnRunAll") {
    buzz(22); popSound(660);
  } else if (act === "del" || el.classList.contains("del-btn")) {
    buzz([14, 35, 14]); popSound(220);
  } else if (el.classList.contains("complete-chip")) {
    buzz(9); popSound(880);
  } else if (el.classList.contains("primary") ||
             el.classList.contains("dl-btn")) {
    buzz(16); popSound(560);
  } else {
    buzz(11); popSound(440);
  }
}
document.addEventListener("pointerdown", e => {
  const el = e.target.closest(
    "button, .theme-card, .btn-style-card, .menu-item");
  if (el && !el.disabled && !el.classList.contains("kb-key"))
    pressFeedback(el, e.clientX, e.clientY);
}, {passive: true});
