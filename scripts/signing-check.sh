#!/usr/bin/env bash
# CI-ONLY (GitHub runner): prove app/build.sh signs with an EXISTING key via SIGNING_DIR, through a folder whose name
# has a space, and that it makes NO new key when the folder is given but empty. Needs the Android build-tools and a
# JDK 17 the runner provides. Uploads nothing (no key, no app leaves the job).
set -euo pipefail
[ -n "${GITHUB_ACTIONS:-}" ] || { echo "runs only on a GitHub runner"; exit 2; }
cd "$(dirname "$0")/.."                         # repo root
: "${JAVA_HOME:?set JAVA_HOME to a JDK 17 folder}"; J="$JAVA_HOME/bin"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"; BT="$SDK/build-tools/36.1.0"
# .bat files are not execute-flagged in Git Bash, so test with -f. If 36.1.0 isn't there, use the newest installed
# build-tools and tell build.sh to match (the signing logic is what's under test, not the exact tool version).
if [ ! -f "$BT/apksigner.bat" ]; then
  latest=$(ls -1 "$SDK/build-tools" 2>/dev/null | sort -V | tail -1)
  [ -n "$latest" ] || { echo "no build-tools installed under $SDK/build-tools"; exit 2; }
  BT="$SDK/build-tools/$latest"; export BUILD_TOOLS="$latest"
  echo "build-tools 36.1.0 not present; using $latest"
fi
[ -f "$BT/apksigner.bat" ] || { echo "apksigner not found at $BT"; exit 2; }

work="$(pwd)/sign-check"; rm -rf "$work"; mkdir -p "$work"
key="$work/key dir with a space"; mkdir -p "$key"       # a space in the folder name, on purpose
pw=$(head -c 24 /dev/urandom | base64 | tr -d '/+=\n'); printf %s "$pw" > "$key/password.txt"
"$J/keytool.exe" -genkeypair -keystore "$key/key.jks" -storepass:file "$key/password.txt" -keypass:file "$key/password.txt" -alias app -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=Bionic Phone Test" 2>/dev/null

# 1) Build and sign with that existing key.
SIGNING_DIR="$key" ./app/build.sh
apk=$(ls BionicPhone-*.apk | head -1); [ -f "$apk" ] || { echo "FAIL: no signed apk"; exit 1; }
"$BT/apksigner.bat" verify "$apk"
badge=$("$BT/aapt2.exe" dump badging "$apk")
want=$(sed -n 's/.*versionName="\([^"]*\)".*/\1/p' app/AndroidManifest.xml); code=$(sed -n 's/.*versionCode="\([0-9]*\)".*/\1/p' app/AndroidManifest.xml)
echo "$badge" | grep -q "versionName='$want'" || { echo "FAIL: versionName not $want"; exit 1; }
echo "$badge" | grep -q "versionCode='$code'" || { echo "FAIL: versionCode not $code"; exit 1; }
echo "OK: built and signed $want with the existing key, folder name with a space"

# 2) Empty folder: build.sh must STOP and create no key.
empty="$work/empty dir"; mkdir -p "$empty"
if SIGNING_DIR="$empty" ./app/build.sh; then echo "FAIL: build.sh should have stopped with an empty SIGNING_DIR"; exit 1; fi
[ ! -e "$empty/key.jks" ] || { echo "FAIL: a new key was created in the given folder"; exit 1; }
echo "PASS: existing-key signing works; an empty SIGNING_DIR stops with no new key"
