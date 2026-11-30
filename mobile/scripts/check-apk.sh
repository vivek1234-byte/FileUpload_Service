#!/bin/sh
# Safety check for a built VORTEX .apk, run inside the Docker build before anything is released.
# It fails the build if the app asks for more than it needs, the kind of thing that makes
# Google Play Protect warn about or block a sideloaded app.
#   usage: check-apk.sh <path to .apk>
set -eu
APK="$1"
BT="${ANDROID_HOME:?}/build-tools/35.0.0"
fail=0
problem() { echo "APK CHECK FAILED: $*"; fail=1; }

# 1. Permissions: only these are allowed. Anything new must be added here on purpose.
# REQUEST_INSTALL_PACKAGES is allowed on purpose: in-app updates (UpdaterPlugin.java) install only
# VORTEX's own releases, after checking the SHA-256 and that the update is signed with VORTEX's key.
ALLOWED="android.permission.INTERNET
android.permission.REQUEST_INSTALL_PACKAGES
android.permission.READ_EXTERNAL_STORAGE
android.permission.WRITE_EXTERNAL_STORAGE
app.vortex.files.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"
perms=$("$BT/aapt2" dump permissions "$APK" | sed -n "s/^uses-permission: name='\([^']*\)'.*/\1/p")
for p in $perms; do
  echo "$ALLOWED" | grep -qx "$p" || problem "permission $p is not on the allowed list"
done
# Storage permissions only for Android 10 and older (Save to phone); newer Android needs none.
"$BT/aapt2" dump permissions "$APK" | grep -E "EXTERNAL_STORAGE" | grep -qv "maxSdkVersion='29'" \
  && problem "storage permission without maxSdkVersion=29"

manifest=$("$BT/aapt2" dump xmltree --file AndroidManifest.xml "$APK")
attr() { echo "$manifest" | grep -E "android:$1\(" | head -1 | sed 's/.*=\([^ ]*\).*/\1/'; }

# 2. Never debuggable, and users' files never go to cloud backup.
[ "$(attr debuggable)" = "true" ] && problem "app is debuggable"
[ "$(attr allowBackup)" = "false" ] || problem "allowBackup must be false (users' files would be backed up)"
[ "$(attr usesCleartextTraffic)" = "true" ] && problem "plain-HTTP traffic is allowed"

# 3. Recent Android target (Play Protect warns about apps built for old Android versions).
target=$("$BT/aapt2" dump badging "$APK" | sed -n "s/^targetSdkVersion:'\([0-9]*\)'.*/\1/p")
[ "${target:-0}" -ge 35 ] || problem "targetSdkVersion $target is too old (need 35 or newer)"

# 4. Signed with a real release key (not a debug key), and the signature is valid.
"$BT/apksigner" verify "$APK" || problem "signature does not verify"
"$BT/apksigner" verify --print-certs "$APK" | grep -q "CN=Android Debug" && problem "signed with a debug key"

if [ "$fail" -ne 0 ]; then exit 1; fi
echo "APK check passed: permissions = $(echo $perms | tr ' ' ','), target SDK $target, backup off, release-signed"
