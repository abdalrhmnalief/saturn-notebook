#!/usr/bin/env bash
# Builds Shadow Notebook APK with plain Android build-tools (no Gradle).
# Prerequisite: ./fetch-deps.sh once (JDK 17 + platform 34 + build-tools 34,
# all kept inside ./toolchain so nothing is installed system-wide).
set -euo pipefail
cd "$(dirname "$0")"

export JAVA_HOME="$PWD/toolchain/jdk"
export PATH="$JAVA_HOME/bin:$PATH"
BT="$PWD/toolchain/sdk/build-tools/34.0.0"
ANDROID_JAR="$PWD/toolchain/sdk/platforms/android-34/android.jar"
JAVAC="$JAVA_HOME/bin/javac"
KEYTOOL="$JAVA_HOME/bin/keytool"

for p in "$BT/aapt2" "$BT/d8" "$BT/zipalign" "$BT/apksigner" "$ANDROID_JAR" "$JAVAC"; do
  [ -e "$p" ] || { echo "missing $p — run ./fetch-deps.sh first"; exit 1; }
done
[ -s assets/packages.json ] || python3 gen-packages.py

rm -rf build
mkdir -p build/gen build/classes build/dex dist

echo "== resources + manifest + assets =="
"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link \
  -o build/base.apk \
  -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml \
  -A assets \
  --min-sdk-version 26 \
  --target-sdk-version 34 \
  --version-code 41 \
  --version-name 3.2.0 \
  build/res.zip

echo "== compile Java =="
"$JAVAC" -source 8 -target 8 -encoding UTF-8 \
  -cp "$ANDROID_JAR" -d build/classes \
  src/com/alief/saturnnotebook/MainActivity.java

echo "== dex =="
"$BT/d8" --lib "$ANDROID_JAR" --min-api 26 \
  --output build/dex \
  build/classes/com/alief/saturnnotebook/*.class

echo "== package =="
python3 - <<'PY'
import zipfile
with zipfile.ZipFile("build/base.apk", "a", zipfile.ZIP_DEFLATED) as z:
    z.write("build/dex/classes.dex", "classes.dex")
print("classes.dex added")
PY
"$BT/zipalign" -f -p 4 build/base.apk build/aligned.apk

echo "== sign =="
# Signing credentials come from the environment; never commit them.
#   KEYSTORE_PATH  keystore file (default: signing.keystore, gitignored)
#   KEY_ALIAS      key alias     (default: shadow)
#   KEYSTORE_PASS  keystore password (required)
#   KEY_PASS       key password      (required)
KEYSTORE_PATH="${KEYSTORE_PATH:-signing.keystore}"
KEY_ALIAS="${KEY_ALIAS:-shadow}"
if [ -z "${KEYSTORE_PASS:-}" ] || [ -z "${KEY_PASS:-}" ]; then
  echo "error: KEYSTORE_PASS and KEY_PASS must be set in the environment" >&2
  echo "  export KEYSTORE_PASS=... KEY_PASS=...   # see README.md" >&2
  exit 1
fi
if [ ! -s "$KEYSTORE_PATH" ]; then
  "$KEYTOOL" -genkeypair -keystore "$KEYSTORE_PATH" \
    -alias "$KEY_ALIAS" -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$KEYSTORE_PASS" -keypass "$KEY_PASS" \
    -dname "CN=Saturn Notebook, O=Educational, C=EG" > /dev/null 2>&1
  echo "created $KEYSTORE_PATH"
fi
"$BT/apksigner" sign \
  --ks "$KEYSTORE_PATH" --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEYSTORE_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --out dist/SaturnNotebook.apk build/aligned.apk

echo "== verify =="
"$BT/apksigner" verify --verbose dist/SaturnNotebook.apk | sed -n "1,5p"
"$BT/aapt2" dump badging dist/SaturnNotebook.apk | sed -n "1,4p"
ls -lh dist/SaturnNotebook.apk
echo "APK READY: dist/SaturnNotebook.apk"
