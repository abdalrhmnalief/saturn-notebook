# Saturn Notebook

Offline-first Python and Jupyter notebook (`.ipynb`) runtime for Android, built for entry-level Python and data science teaching on low-end devices. Notebooks execute entirely on-device; after the optional libraries are cached once, no network is needed.

Scope, deliberately narrow:

- Read, edit, and execute `.ipynb` v4 notebooks offline.
- `numpy`, `pandas`, `matplotlib`, and `openpyxl` on budget hardware (verified on 4 GB RAM).
- Arabic in `matplotlib` charts via a bundled font and a pure-Python reshaper/BiDi pass; full Arabic (RTL) and English (LTR) UI.
- 10 themes, including high-contrast dark and light, a custom code keyboard, and sanitized Markdown rendering.

Non-goals: this is not a Colab replacement. Heavy ML frameworks and native extensions without Pyodide wheels are out of scope, and Python networking is constrained by the WebView sandbox (CORS/CSP, no raw sockets).

## Architecture

Four layers, kept separate so the UI never blocks on execution and user data survives WebView restarts:

```text
┌────────────────────────────────────────────────────────────────────┐
│  1. Native Android Shell (MainActivity.java)                       │
│  • Virtual HTTPS Origin (https://notebook.local)                   │
│  • Offline Package Cache (pkgcache: Atomic .tmp + SHA-256)         │
│  • Native Bridges (SAF 25MB Cap, .ipynb Intents, ClipboardManager) │
└───────────────────────────────▲────────────────────────────────────┘
                                │ Intercepted HTTPS + @JavascriptInterface
┌───────────────────────────────▼────────────────────────────────────┐
│  2. Frontend / UI Thread (Android System WebView)                  │
│  • CodeMirror Editor + Syntax/Error Highlighting + Code Keyboard   │
│  • Sanitized Markdown (marked) + i18n (AR/EN) + 10 Themes          │
│  • Error Boundary + Diagnostics Reporter                           │
└──────────────▲───────────────────────────────────▲─────────────────┘
               │ postMessage RPC                   │ Async Transactions
               │ (Live Stream, input, Stop)        │ (Notebooks & Files)
┌──────────────▼────────────────────┐  ┌───────────▼─────────────────┐
│  3. Execution Layer (Web Worker)  │  │  4. Storage Layer           │
│  • Pyodide (CPython 3.13 WASM)    │  │  • IndexedDB v2 (storage.js)│
│  • Emscripten MEMFS (/data,/out)  │  │  • notebooks (Cursor-based) │
│  • RUNNER_PY + Output Caps        │  │  • file_meta + file_blobs   │
│  • Matplotlib Agg + Arabic BiDi   │  │  • 50MB Cap + LS Fallback   │
└───────────────────────────────────┘  └─────────────────────────────┘
```

Notes that matter when changing this code:

- Assets are served from the virtual origin `https://notebook.local`, intercepted in `MainActivity`, never `file://`. WASM, Web Workers, and ES modules need a secure context, and localStorage/IndexedDB are bound to this origin — changing it makes existing user data appear lost.
- Optional wheels download once into `pkgcache` (app-private, excluded from backup), are written to `.tmp`, SHA-256-verified, then atomically renamed. Later loads are served offline as same-origin URLs. App code is served `no-cache`; only vendor/runtime files are `immutable`, so APK updates are never masked by stale WebView cache.
- Pyodide runs in a Web Worker (`assets/py-worker.js`). Stop uses `SharedArrayBuffer` + `setInterruptBuffer` when `crossOriginIsolated` is available and falls back to a hard worker restart otherwise — on the baseline device there is no `SharedArrayBuffer`, so the fallback and the native synchronous-XHR `input()` bridge are the operative paths. Do not assume desktop browser capabilities in the WebView.
- Plotting forces `MPLBACKEND=Agg` (no DOM in a worker), captures `plt.show()` figures as PNGs, and reshapes Arabic text — including axis tick labels at the `Formatter` level, since matplotlib rewrites them at draw time — using the bundled `/tmp/arabic.ttf`.
- MEMFS is volatile, so `/data` and `/output` sync to IndexedDB (`saturn-notebook-db`, 50 MB combined cap). Metadata and blobs are separate stores so listings never load file bytes into RAM; notebook listing is cursor-based. IndexedDB failure degrades to a localStorage backup instead of crashing.

## Project Layout

Plain Android build-tools project. No Gradle, no Android Studio layout; sources are at the repository root. Package name is `com.alief.saturnnotebook` (declared in `AndroidManifest.xml`).

```text
.
├── .gitignore
├── AndroidManifest.xml              # Package, .ipynb VIEW/SEND intent filters
├── build.sh                         # aapt2 -> javac -> d8 -> zipalign -> apksigner
├── fetch-deps.sh                    # Local JDK 17 + Android SDK + bundled assets
├── gen-packages.py                  # Regenerates assets/packages.json
├── make-icon.py                     # Regenerates launcher icons from icon-source.jpg
├── icon-source.jpg
├── boot-test.mjs                    # Headless boot test for assets/js/app.js
├── storage-test.mjs                 # IndexedDB shim test for storage.js
├── src/com/alief/saturnnotebook/
│   └── MainActivity.java            # Shell, virtual HTTPS server, bridges, pkgcache
├── res/                             # Launcher icons, drawable, values/colors.xml
└── assets/
    ├── index.html                   # App shell, modals, settings
    ├── styles.css                   # Layout, 10 themes, CodeMirror themes
    ├── py-worker.js                 # Worker host, Pyodide bootstrap, RUNNER_PY
    ├── packages.json                # Offline package catalog
    ├── icon.jpg
    ├── fonts/NotoSansArabic-Regular.ttf
    ├── vendor/                      # CodeMirror 5, marked, JetBrains Mono
    ├── pyodide/                     # Bundled Pyodide 0.29.5 runtime
    └── js/
        ├── app.js                   # UI wiring, settings, diagnostics, init
        ├── engine.js                # Worker RPC, streaming, input, stop/restart
        ├── notebook.js              # Cells, autocomplete, .ipynb parse/serialize
        ├── packages.js              # Wheel downloads, cache UI, preload
        ├── storage.js               # IndexedDB v2, localStorage fallback
        ├── reader.js                # Table of contents, in-notebook search
        ├── keyboard.js              # Custom code keyboard
        ├── state.js                 # Shared state, settings defaults
        ├── utils.js                 # Toast, clipboard, sanitizer, formatting
        └── i18n.js                  # Arabic and English dictionaries
```

## Build & Test

One-time toolchain setup (JDK 17, Android platform 34, build-tools 34, all kept in `./toolchain`; nothing installed system-wide):

```bash
./fetch-deps.sh
```

Syntax-check and headless tests (Node only, no bundler):

```bash
node --check assets/py-worker.js
for f in assets/js/*.js; do node --check "$f"; done
node boot-test.mjs
node storage-test.mjs
```

Build the signed APK. Signing credentials come from the environment and are never committed; `build.sh` fails with a clear message if they are missing, and creates the keystore on first run if it does not exist:

```bash
export KEYSTORE_PASS='...'   # required
export KEY_PASS='...'        # required
export KEYSTORE_PATH=signing.keystore   # optional, this is the default
export KEY_ALIAS=shadow                 # optional, this is the default
./build.sh
# Signed APK: dist/SaturnNotebook.apk
```

`versionCode` and `versionName` are set in `build.sh` (`--version-code` / `--version-name`); bump both on every build users install. Updates must be signed with the same keystore or Android will refuse to install over the previous version.

Verified baseline: Realme C25 (MediaTek Helio G70, 4 GB RAM) — offline `pandas` data cleaning, Arabic `matplotlib` charts, and multi-sheet `openpyxl` Excel export in airplane mode without OOM. Headless checks do not prove touch, layout, or intent-chooser behavior; confirm those on a real device.

## Play Store Handoff Checklist

- [ ] OEM lifecycle testing: WebView/worker survival under aggressive background killers (Xiaomi MIUI/HyperOS, Oppo ColorOS) and older Android System WebView versions.
- [ ] Play policy review: on-demand `.whl` downloads, Data Safety form, and privacy policy.
- [ ] Signing: generate the production keystore for the target Play Console account, store it outside the repo, and inject credentials via CI secrets (`KEYSTORE_PASS`, `KEY_PASS`, `KEYSTORE_PATH`, `KEY_ALIAS`).
- [ ] Optional monetization: native AdMob in `MainActivity.java` only (never AdSense in the WebView), placements outside the editor and keyboard.

## Credits & Third-Party Licenses

Author: Abdulrahman Alief Elgamel

- [Pyodide](https://pyodide.org) (MPL-2.0)
- [CodeMirror](https://codemirror.net) (MIT)
- [marked](https://marked.js.org) (MIT)
- [JetBrains Mono](https://www.jetbrains.com/lp/mono/) (OFL-1.1)
- [Noto Sans Arabic](https://fonts.google.com/noto/specimen/Noto+Sans+Arabic) (OFL-1.1)
