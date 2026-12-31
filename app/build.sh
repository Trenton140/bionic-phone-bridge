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
"$BT/aapt2.exe" compile --dir res -o build/res.zip
"$BT/aapt2.exe" link ${DEBUG:+--debug-mode} -I "$JAR" -A build/assets --manifest AndroidManifest.xml --java build/gen -o build/base.apk build/res.zip
"$J/javac.exe" -Xlint:all,-deprecation,-serial -Werror --release 17 -classpath "$JAR" -d build/classes build/gen/app/bionicphone/R.java src/app/bionicphone/*.java
"$BT/d8.bat" --release --min-api 29 --lib "$JAR" --output build/dex $(find build/classes -name '*.class')
if [ "${COMPILE_ONLY:-}" = "1" ]; then
  echo "COMPILE_ONLY=1: build/dex/classes.dex compiled successfully."
  exit 0
fi
(cd build/dex && "$J/jar.exe" uf ../base.apk classes.dex)
"$BT/zipalign.exe" -f 4 build/base.apk build/aligned.apk
if [ ! -f signing/key.jks ]; then
  mkdir -p signing; head -c 24 /dev/urandom | base64 | tr -d '/+=\n' > signing/password.txt
  "$J/keytool.exe" -genkeypair -keystore signing/key.jks -storepass:file signing/password.txt -keypass:file signing/password.txt -alias app -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=Bionic Phone" 2>/dev/null
fi
V=$(sed -n 's/.*versionName="\([^"]*\)".*/\1/p' AndroidManifest.xml)
"$BT/apksigner.bat" sign --ks signing/key.jks --ks-pass file:signing/password.txt --out "../BionicPhone-$V${DEBUG:+-debug}.apk" build/aligned.apk
"$BT/apksigner.bat" verify --print-certs "../BionicPhone-$V${DEBUG:+-debug}.apk" | head -2
ls -la "../BionicPhone-$V${DEBUG:+-debug}.apk"
