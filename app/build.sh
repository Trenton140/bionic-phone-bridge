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
# The Java half of ONNX Runtime (MIT), which runs Smart Turn. A fixed version, checked before it is used and kept in app/lib. The large files are downloaded on the phone: TurnFiles.java.
get() { local f="lib/$1"; mkdir -p lib; [ -f "$f" ] && echo "$3  $f" | sha256sum -c --status && return; echo "Getting $1"; curl -fsSL --retry 3 -o "$f.part" "$2"; echo "$3  $f.part" | sha256sum -c --status || { rm -f "$f.part"; echo "$1 is not the file it should be" >&2; exit 4; }; mv "$f.part" "$f"; }
get onnxruntime.aar https://repo1.maven.org/maven2/com/microsoft/onnxruntime/onnxruntime-android/1.23.0/onnxruntime-android-1.23.0.aar 2b7e4ed3c3028a1b2afac8dc324442c70b8983fc1a7cb6adda4133030d53f20a
cp NOTICES.txt build/assets/
"$BT/aapt2.exe" compile --dir res -o build/res.zip
"$BT/aapt2.exe" link ${DEBUG:+--debug-mode} -I "$JAR" -A build/assets --manifest AndroidManifest.xml --java build/gen -o build/base.apk build/res.zip
mkdir -p build/native && (cd build/native && "$J/jar.exe" xf ../../lib/onnxruntime.aar classes.jar); ORT=build/native/classes.jar
# What needs no phone is tested here first.
mkdir -p build/test && "$J/javac.exe" -d build/test src/app/bionicphone/Mel.java src/app/bionicphone/Pause.java test/*.java && "$J/java.exe" -cp build/test app.bionicphone.PauseTest
"$J/javac.exe" -Xlint:all,-deprecation,-serial,-classfile -Werror --release 17 -classpath "$JAR;$ORT" -d build/classes build/gen/app/bionicphone/R.java src/app/bionicphone/*.java
"$BT/d8.bat" --release --min-api 29 --lib "$JAR" --output build/dex $(find build/classes -name '*.class') "$ORT"
if [ "${COMPILE_ONLY:-}" = "1" ]; then
  echo "COMPILE_ONLY=1: build/dex/classes.dex compiled successfully."
  exit 0
fi
(cd build/dex && "$J/jar.exe" uf ../base.apk classes.dex)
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
ls -la "$OUT"
