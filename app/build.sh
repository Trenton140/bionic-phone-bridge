#!/usr/bin/env bash
# DEBUG=1 makes a test version whose screens can be inspected from the computer.
# Builds a signed APK with the Android command-line tools (no Gradle, so it stays light on memory).
set -euo pipefail
cd "$(dirname "$0")"
# Needs JDK 17 or newer (JAVA_HOME), and build-tools and platform android-36 from the Android SDK. Run it in Git Bash.
SDK="${ANDROID_HOME:-$LOCALAPPDATA/Android/Sdk}"; BT="$SDK/build-tools/${BUILD_TOOLS:-36.1.0}"; JAR="$SDK/platforms/android-36/android.jar"
: "${JAVA_HOME:?Set JAVA_HOME to your JDK folder}"; export JAVA_HOME; J="$JAVA_HOME/bin"
rm -rf build && mkdir -p build/gen build/classes build/dex build/assets && cp ../bridge/ui/* build/assets/
# the page's files share their names, so a name that is used twice would break the app
(cd ../bridge/ui && cat text.js net.js speed.js more.js talk.js extras.js app.js) > build/all.js && { ! command -v node >/dev/null || node --check build/all.js || exit 1; }
#
# Smart Turn (BSD 2-Clause) and what runs it, ONNX Runtime (MIT). Fixed versions, checked before they are used, and kept in app/lib. See NOTICES.txt.
get() { local f="lib/$1"; mkdir -p lib; [ -f "$f" ] && echo "$3  $f" | sha256sum -c --status && return; echo "Getting $1"; curl -fsSL --retry 3 -o "$f.part" "$2"; echo "$3  $f.part" | sha256sum -c --status || { rm -f "$f.part"; echo "$1 is not the file it should be" >&2; exit 4; }; mv "$f.part" "$f"; }
get smart-turn.onnx https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx 2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f
get onnxruntime.aar https://repo1.maven.org/maven2/com/microsoft/onnxruntime/onnxruntime-android/1.23.0/onnxruntime-android-1.23.0.aar 2b7e4ed3c3028a1b2afac8dc324442c70b8983fc1a7cb6adda4133030d53f20a
cp lib/smart-turn.onnx NOTICES.txt build/assets/
"$BT/aapt2.exe" compile --dir res -o build/res.zip
"$BT/aapt2.exe" link ${DEBUG:+--debug-mode} -I "$JAR" -A build/assets --manifest AndroidManifest.xml --java build/gen -o build/base.apk build/res.zip
# Nearly every phone is arm64. An old 32-bit phone only gets the small part: without any, the app couldn't be installed there at all, and with the big one it
# would be 6 MB larger for everyone. Smart Turn then stays off on it. Other processors only for the emulator.
mkdir -p build/native/lib && (cd build/native && "$J/jar.exe" xf ../../lib/onnxruntime.aar classes.jar jni)
for k in arm64-v8a armeabi-v7a ${DEBUG:+x86_64}; do mv "build/native/jni/$k" build/native/lib/; done; rm build/native/lib/armeabi-v7a/libonnxruntime.so; ORT=build/native/classes.jar
# What needs no phone is tested here first.
mkdir -p build/test && "$J/javac.exe" -d build/test src/app/bionicphone/Mel.java src/app/bionicphone/Pause.java test/*.java && "$J/java.exe" -cp build/test app.bionicphone.PauseTest
"$J/javac.exe" -Xlint:all,-deprecation,-serial,-classfile -Werror --release 17 -classpath "$JAR;$ORT" -d build/classes build/gen/app/bionicphone/R.java src/app/bionicphone/*.java
"$BT/d8.bat" --release --min-api 29 --lib "$JAR" --output build/dex $(find build/classes -name '*.class') "$ORT"
if [ "${COMPILE_ONLY:-}" = "1" ]; then
  echo "COMPILE_ONLY=1: build/dex/classes.dex compiled successfully."
  exit 0
fi
(cd build/dex && "$J/jar.exe" uf ../base.apk classes.dex)
(cd build/native && "$J/jar.exe" uf ../base.apk lib)
"$BT/zipalign.exe" -f 4 build/base.apk build/aligned.apk
# Signing key: SIGNING_DIR may point at an existing key folder (e.g. where 4.8 was built). When it is set, a missing
# key is a hard error -- never make a new one, because an app signed with a different key cannot install over the old
# one and the pairing would be lost. When it is unset, fall back to a local ./signing key (generated for dev if absent).
SIGN="${SIGNING_DIR:-signing}"
if [ ! -f "$SIGN/key.jks" ]; then
  if [ -n "${SIGNING_DIR:-}" ]; then echo "the signing key is missing in the folder given; refusing to create a new one (it could not install over the existing app)." >&2; exit 3; fi
  mkdir -p "$SIGN"; head -c 24 /dev/urandom | base64 | tr -d '/+=\n' > "$SIGN/password.txt"
  "$J/keytool.exe" -genkeypair -keystore "$SIGN/key.jks" -storepass:file "$SIGN/password.txt" -keypass:file "$SIGN/password.txt" -alias app -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=Bionic Phone" 2>/dev/null
fi
V=$(sed -n 's/.*versionName="\([^"]*\)".*/\1/p' AndroidManifest.xml)
OUT="$(pwd)/../BionicPhone-$V${DEBUG:+-debug}.apk"; ALIGNED="$(pwd)/build/aligned.apk"
# Run apksigner from INSIDE the key folder, so the password is a plain file name: Git Bash rewrites a file: arg that
# holds a full path, which breaks signing. --out and the input stay absolute.
( cd "$SIGN" && "$BT/apksigner.bat" sign --ks key.jks --ks-pass file:password.txt --out "$OUT" "$ALIGNED" )
"$BT/apksigner.bat" verify --print-certs "$OUT" | head -2
unzip -l "$OUT" | grep assets/smart-turn.onnx >/dev/null || { echo "Smart Turn is missing in the app" >&2; exit 5; }
ls -la "$OUT"
