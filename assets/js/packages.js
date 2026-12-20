/* Library manager: catalog, download with real progress,
   shared-dependency-safe delete, auto-load cached imports. */
import { S, downloadingPackages, loadedPackages, settings } from "./state.js";
import { $, bridge, escHtml, fmtSize, setStatus, toast } from "./utils.js";
import { t } from "./i18n.js";
import { rpcCall } from "./engine.js";

function wantedCachedPkgs(source){
  if (!S.packageCatalog.length) return [];
  const wanted = new Set();
  for (const m of source.matchAll(/^\s*from\s+([A-Za-z_]\w*)/gm))
    wanted.add(m[1]);
  for (const m of source.matchAll(/^\s*import\s+([^\n#;]+)/gm)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0].trim()
        .split(".")[0];
      if (/^[A-Za-z_]\w*$/.test(name)) wanted.add(name);
    }
  }
  if (!wanted.size) return [];
  const cached = cachedFiles();
  return S.packageCatalog.filter(pkg =>
    pkg.kind !== "micropip"
    && (wanted.has(pkg.importName) || wanted.has(pkg.name))
    && !loadedPackages.has(pkg.name)
    && pkg.files.every(f => cached.has(f)));
}
async function loadPkgsBatch(pkgs){
  if (!pkgs.length) return;
  const targets = [];
  for (const pkg of pkgs) {
    if (pkg.kind === "wheel")
      targets.push(...pkg.files.map(f => "pyodide/" + f));
    else targets.push(pkg.name);
  }
  await rpcCall("loadPackage", {names: targets,
    name: pkgs.map(p => p.name).join(", ")});
  for (const pkg of pkgs) loadedPackages.add(pkg.name);
}
export async function autoLoadCachedImports(source){
  const pkgs = wantedCachedPkgs(source);
  if (!pkgs.length) return;
  setStatus(t("preparingLibs",
    {names: pkgs.map(p => p.name).join(" + ")}), "busy");
  try { await loadPkgsBatch(pkgs); }
  catch(e) { /* the cell error will explain */ }
}
/* Optional background preload (settings.preloadLibs, off by default):
   loads cached libraries the open notebook imports, so the first run
   is fast. Costs RAM, hence opt-in with a warning in settings. */
export function preloadCachedLibraries(){
  if (!settings.preloadLibs || !S.pyReady || S.busy
      || downloadingPackages.size || S.preloadPromise) return;
  const source = S.cells.filter(c => c.type === "code")
    .map(c => c.source).join("\n");
  const pkgs = wantedCachedPkgs(source);
  if (!pkgs.length) return;
  setStatus(t("preparingLibs",
    {names: pkgs.map(p => p.name).join(" + ")}), "busy");
  S.preloadPromise = (async () => {
    try { await loadPkgsBatch(pkgs); } catch(e) { /* run will retry */ }
    finally {
      S.preloadPromise = null;
      if (!S.busy)
        setStatus(t("statusReady", {v: S.pyVersion}), "ready");
    }
  })();
}

/* ---------------- library manager ---------------- */
export async function loadCatalog(){
  try {
    const r = await fetch("packages.json");
    S.packageCatalog = await r.json();
  } catch(e) { S.packageCatalog = []; }
}
export function cachedFiles(){
  if (!bridge) return new Set();
  try { return new Set(JSON.parse(bridge.listCached())); }
  catch(e) { return new Set(); }
}
export function remainingBytes(pkg, cached){
  if (pkg.kind === "micropip") return pkg.totalBytes;
  // files[0] is the package itself; files[i+1] matches deps[i].
  let sum = 0;
  pkg.files.forEach((f, i) => {
    if (!cached.has(f))
      sum += i === 0 ? pkg.bytes : (pkg.deps[i - 1]?.bytes || 0);
  });
  return sum;
}
export function renderPackages(){
  if (downloadingPackages.size) return;  // never wipe a live progress bar
  const cached = cachedFiles();
  const list = $("#pkgList");
  if (!S.packageCatalog.length) {
    list.innerHTML = '<div class="sub">' + t("libEmpty") + "</div>";
    return;
  }
  list.innerHTML = "";
  for (const pkg of S.packageCatalog) {
    const installed = pkg.kind !== "micropip"
      && pkg.files.every(f => cached.has(f));
    const remaining = remainingBytes(pkg, cached);
    const loaded = loadedPackages.has(pkg.name);
    const div = document.createElement("div");
    div.className = "pkg";
    const depsText = pkg.deps && pkg.deps.length
      ? t("dependsOn") + pkg.deps.map(d => d.name).join(", ")
      : t("noDeps");
    const desc = settings.lang === "en" && pkg.descEn ? pkg.descEn : pkg.desc;
    div.innerHTML = `
      <div class="pkg-top">
        <span class="pkg-name">${escHtml(pkg.name)}</span>
        <span class="mono" style="color:var(--muted);font-size:12px" dir="ltr">v${escHtml(pkg.version)}</span>
        ${loaded ? `<span class="pkg-badge loaded">${t("loadedNow")}</span>`
          : installed ? `<span class="pkg-badge installed">${t("installedBadge")}</span>`
          : `<span class="pkg-badge">${t("notInstalled")}</span>`}
      </div>
      <div class="pkg-desc">${escHtml(desc)}</div>
      <div class="pkg-meta">
        <span class="pkg-size">${installed
          ? t("onDeviceZero")
          : remaining < pkg.totalBytes
            ? t("remaining", {r: fmtSize(remaining), t: fmtSize(pkg.totalBytes)})
            : t("totalDownload", {t: fmtSize(pkg.totalBytes)})}</span>
        <span class="pkg-deps">${escHtml(depsText)}</span>
        <span class="pkg-actions">
          ${installed && !loaded
            ? `<button class="del-btn" data-del="${escHtml(pkg.name)}">${t("deleteFromDevice")}</button>` : ""}
          <button class="dl-btn" data-dl="${escHtml(pkg.name)}" ${loaded ? "disabled" : ""}>
            ${loaded ? t("readyBtn") : installed ? t("runOffline") : t("download")}
          </button>
        </span>
      </div>
      <div class="progress"><div></div></div>
      <div class="pkg-deps pkg-msg" style="margin-top:6px"></div>`;
    list.appendChild(div);
  }
  list.querySelectorAll("[data-dl]").forEach(btn => {
    btn.onclick = () => downloadPackage(
      S.packageCatalog.find(p => p.name === btn.dataset.dl), btn);
  });
  list.querySelectorAll("[data-del]").forEach(btn => {
    btn.onclick = () => {
      const pkg = S.packageCatalog.find(p => p.name === btn.dataset.del);
      if (bridge && pkg) {
        // Keep files other installed libraries still need
        // (deleting pandas must not take numpy with it).
        const neededElsewhere = new Set();
        const dependents = [];
        for (const other of S.packageCatalog) {
          if (other.name === pkg.name || other.kind === "micropip")
            continue;
          if (other.files.every(f => cached.has(f))) {
            other.files.forEach(f => neededElsewhere.add(f));
            if (other.files.some(f => pkg.files.includes(f)))
              dependents.push(other.name);
          }
        }
        const toDelete = pkg.files
          .filter(f => !neededElsewhere.has(f));
        if (!toDelete.length) {
          toast(t("deleteBlocked",
                  {n: pkg.name, deps: dependents.join(", ")}), 4600);
          return;
        }
        toDelete.forEach(f => bridge.deleteCached(f));
      }
      toast(t("deletedPkg", {n: btn.dataset.del}));
      renderPackages();
    };
  });
  const uniqueCached = new Map();  // filename -> bytes
  for (const p of S.packageCatalog) {
    if (p.kind === "micropip") continue;
    p.files.forEach((f, i) => {
      if (cached.has(f) && !uniqueCached.has(f))
        uniqueCached.set(f, i === 0 ? p.bytes : (p.deps[i - 1]?.bytes || 0));
    });
  }
  const totalCached = [...uniqueCached.values()]
    .reduce((sum, b) => sum + b, 0);
  $("#libNote").textContent = totalCached
    ? t("libTotalCached", {s: fmtSize(totalCached)})
    : t("libNoneYet");
}

export async function downloadPackage(pkg, btn){
  S.preloadPromise = null;
  if (!pkg) return;
  if (!S.pyReady) { toast(t("waitEngineFirst")); return; }
  if (downloadingPackages.size) { toast(t("waitDownload")); return; }
  if (S.busy) { toast(t("cellRunning")); return; }
  const cached = cachedFiles();
  const installed = pkg.kind !== "micropip"
    && pkg.files.every(f => cached.has(f));
  const remaining = remainingBytes(pkg, cached);
  if (!installed && navigator.onLine === false) {
    toast(t("offlineMsg"), 4200);
    return;
  }
  // Two-tap confirmation so nobody burns data by accident.
  if (!installed && btn.dataset.armed !== "1") {
    btn.dataset.armed = "1";
    btn.textContent = t("confirmDownload", {s: fmtSize(remaining)});
    clearTimeout(btn._armTimer);
    btn._armTimer = setTimeout(() => {
      if (btn.isConnected && !downloadingPackages.size) renderPackages();
    }, 4000);
    return;
  }
  clearTimeout(btn._armTimer);
  const card = btn.closest(".pkg");
  const bar = card.querySelector(".progress");
  const msg = card.querySelector(".pkg-msg");
  btn.disabled = true;
  downloadingPackages.add(pkg.name);
  const cachedNow = cachedFiles();
  const fileSizes = {};
  let totalRemaining = 0;
  pkg.files.forEach((f, i) => {
    fileSizes[f] = i === 0 ? pkg.bytes : (pkg.deps[i - 1]?.bytes || 0);
    if (!cachedNow.has(f)) totalRemaining += fileSizes[f];
  });
  S.downloadingCard = {pkg, bar, msg, fileSizes, totalRemaining,
                     fileProgress: {}};
  bar.classList.add("on");
  msg.textContent = installed
    ? t("loadingFromDevice", {n: pkg.name})
    : t("downloading", {n: pkg.name, s: fmtSize(remaining)});
  try {
    if (pkg.kind === "micropip") {
      await rpcCall("micropipInstall", {name: pkg.name});
    } else {
      await rpcCall("loadPackage", {name: pkg.name,
        files: pkg.kind === "wheel" ? pkg.files : undefined});
    }
    await rpcCall("importModule", {name: pkg.importName});
    loadedPackages.add(pkg.name);
    toast(t("pkgReady", {n: pkg.name, i: pkg.importName}));
  } catch (e) {
    console.error(e);
    msg.textContent = "";
    toast(installed
      ? t("pkgFailInstalled", {n: pkg.name})
      : t("pkgFailDownload"), 4200);
  } finally {
    downloadingPackages.delete(pkg.name);
    S.downloadingCard = null;
    renderPackages();
  }
}
export function onPkgMessage(name, message){
  if (S.downloadingCard && S.downloadingCard.pkg.name === name)
    S.downloadingCard.msg.textContent = message;
}
/* Real per-file progress from the native cache downloader. */
export const onDownloadProgress = function(fileName, pct){
  if (!S.downloadingCard) return;
  const {pkg, bar, msg, fileSizes, totalRemaining, fileProgress}
    = S.downloadingCard;
  if (!pkg.files.includes(fileName)) return;
  fileProgress[fileName] = pct;
  let done = 0;
  for (const f of pkg.files)
    done += (fileSizes[f] || 0) * (fileProgress[f] || 0) / 100;
  const overall = totalRemaining > 0
    ? Math.min(100, Math.round(done * 100 / totalRemaining))
    : pct;
  const fill = bar.querySelector("div");
  if (fill) {
    fill.classList.add("real");
    fill.style.width = overall + "%";
  }
  msg.textContent = t("downloading", {n: pkg.name, s: overall + "%"});
};

