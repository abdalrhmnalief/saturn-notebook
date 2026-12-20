#!/usr/bin/env bash
# Downloads everything needed to build Shadow Notebook:
#  - Pyodide core runtime (bundled into the APK, works offline)
#  - CodeMirror + marked + JetBrains Mono (bundled editor assets)
#  - Temurin JDK 17 + Android cmdline-tools/platform/build-tools (build only)
set -euo pipefail
cd "$(dirname "$0")"
PYODIDE_VERSION="0.29.5"
CM="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.18"

mkdir -p assets/pyodide assets/vendor downloads toolchain

echo "== Pyodide $PYODIDE_VERSION core =="
for f in pyodide.js pyodide.asm.js pyodide.asm.wasm python_stdlib.zip pyodide-lock.json; do
  if [ ! -s "assets/pyodide/$f" ]; then
    curl -fL --retry 3 -o "assets/pyodide/$f" \
      "https://cdn.jsdelivr.net/pyodide/v$PYODIDE_VERSION/full/$f"
  fi
  ls -lh "assets/pyodide/$f"
done

echo "== Editor vendor assets =="
dl() { # url dest
  if [ ! -s "$2" ]; then curl -fL --retry 3 -o "$2" "$1"; fi
  ls -lh "$2"
}
dl "$CM/codemirror.min.js"                 assets/vendor/codemirror.min.js
dl "$CM/codemirror.min.css"                assets/vendor/codemirror.min.css
dl "$CM/mode/python/python.min.js"         assets/vendor/python.min.js
dl "$CM/mode/xml/xml.min.js"               assets/vendor/xml.min.js
dl "$CM/mode/markdown/markdown.min.js"     assets/vendor/markdown.min.js
dl "$CM/addon/edit/closebrackets.min.js"   assets/vendor/closebrackets.min.js
dl "$CM/addon/edit/matchbrackets.min.js"   assets/vendor/matchbrackets.min.js
dl "$CM/addon/selection/active-line.min.js" assets/vendor/active-line.min.js
for t in dracula eclipse solarized material-palenight monokai; do
  dl "$CM/theme/$t.min.css" "assets/vendor/theme-$t.min.css"
done
dl "https://cdn.jsdelivr.net/npm/marked@12.0.2/marked.min.js" assets/vendor/marked.min.js
dl "https://cdn.jsdelivr.net/fontsource/fonts/jetbrains-mono@latest/latin-400-normal.woff2" \
   assets/vendor/JetBrainsMono-Regular.woff2
dl "https://cdn.jsdelivr.net/fontsource/fonts/jetbrains-mono@latest/latin-700-normal.woff2" \
   assets/vendor/JetBrainsMono-Bold.woff2

echo "== JDK 17 (Temurin) =="
if [ ! -x toolchain/jdk/bin/javac ]; then
  curl -fL --retry 3 -o downloads/jdk17.tar.gz \
    "https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse"
  mkdir -p toolchain/jdk-tmp
  tar -xzf downloads/jdk17.tar.gz -C toolchain/jdk-tmp --strip-components=1
  mv toolchain/jdk-tmp toolchain/jdk
fi
toolchain/jdk/bin/java -version

echo "== Android SDK cmdline-tools =="
if [ ! -x toolchain/sdk/cmdline-tools/latest/bin/sdkmanager ]; then
  curl -fL --retry 3 -o downloads/cmdline-tools.zip \
    "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip"
  mkdir -p toolchain/sdk/cmdline-tools/latest
  python3 - <<'PY'
import zipfile
z = zipfile.ZipFile("downloads/cmdline-tools.zip")
for name in z.namelist():
    if name.startswith("cmdline-tools/"):
        target = "toolchain/sdk/cmdline-tools/latest/" + name[len("cmdline-tools/"):]
        if name.endswith("/"):
            continue
        import os
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with z.open(name) as src, open(target, "wb") as dst:
            dst.write(src.read())
PY
  chmod +x toolchain/sdk/cmdline-tools/latest/bin/*
fi

export JAVA_HOME="$PWD/toolchain/jdk"
export ANDROID_HOME="$PWD/toolchain/sdk"
SDKMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
echo "== Android platform 34 + build-tools 34 =="
yes | "$SDKMANAGER" --sdk_root="$ANDROID_HOME" --licenses > /dev/null 2>&1 || true
"$SDKMANAGER" --sdk_root="$ANDROID_HOME" "platforms;android-34" "build-tools;34.0.0"

echo "== Done. Sizes =="
du -sh assets toolchain/sdk toolchain/jdk
ls toolchain/sdk/build-tools/34.0.0/ | head -30
