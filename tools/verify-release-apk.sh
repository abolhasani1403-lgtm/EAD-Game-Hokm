#!/usr/bin/env bash
# بررسی نهایی APK پیش از ارسال به مایکت: امضا، پکیج، نسخه‌ها، debuggable/test-only و حجم.
# مصرف: tools/verify-release-apk.sh [path/to/app-release.apk]
set -euo pipefail

APK="${1:-build/outputs/apk/release/app-release.apk}"
EXPECTED_PACKAGE="${EXPECTED_PACKAGE:-ir.amber.hokm}"
MIN_TARGET_SDK="${MIN_TARGET_SDK:-34}"          # الزام مایکت از ۱ آبان ۱۴۰۵
MIN_MIN_SDK="${MIN_MIN_SDK:-21}"
EXPECTED_VERSION_CODE="${EXPECTED_VERSION_CODE:-}"   # اختیاری: کمینهٔ versionCode مجاز
MAX_APK_BYTES="${MAX_APK_BYTES:-524288000}"          # سقف بارگذاری API مایکت: ۵۰۰ مگابایت

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk}}"
BUILD_TOOLS_DIR="$SDK/build-tools/${BUILD_TOOLS_VERSION:-35.0.0}"
if [ -x "$BUILD_TOOLS_DIR/apksigner" ]; then
  APKSIGNER="$BUILD_TOOLS_DIR/apksigner"
  AAPT="$BUILD_TOOLS_DIR/aapt"
else
  APKSIGNER="$(command -v apksigner)"
  AAPT="$(command -v aapt)"
fi

fail() { echo "::error::$*" >&2; exit 1; }

[ -f "$APK" ] || fail "فایل APK یافت نشد: $APK"

echo "== 1) بررسی امضا =="
SIGN_OUT="$("$APKSIGNER" verify --verbose --print-certs "$APK" 2>&1)" || fail "apksigner verify ناموفق بود:
$SIGN_OUT"
echo "$SIGN_OUT"

DN="$(printf '%s\n' "$SIGN_OUT" | sed -n 's/^Signer #1 certificate DN: //p' | head -1)"
SHA1="$(printf '%s\n' "$SIGN_OUT" | sed -n 's/^Signer #1 certificate SHA-1 digest: //p' | tr -d ': ' | tr 'A-Z' 'a-z' | head -1)"
SHA256_CERT="$(printf '%s\n' "$SIGN_OUT" | sed -n 's/^Signer #1 certificate SHA-256 digest: //p' | tr -d ': ' | tr 'A-Z' 'a-z' | head -1)"
[ -n "$DN" ] || fail "گواهی امضا خوانده نشد."

# کلید debug و کلیدهای عمومی AOSP که مایکت رد می‌کند
if printf '%s' "$DN" | grep -qiE 'CN=Android Debug|OU=Android'; then
  fail "این APK با کلید debug امضا شده و در مایکت پذیرفته نمی‌شود."
fi
if printf '%s' "$DN" | grep -qiE 'CN=(testkey|platform|shared|media|networkstack|bluetooth|nfc|sdk_sandbox|cts_uicc[^,]*)'; then
  fail "امضا با یکی از کلیدهای عمومی AOSP است: $DN"
fi
FORBIDDEN_SHA1="61ed377e85d386a8dfee6b864bd85b0bfaa5af81 27196e386b875e76adf700e7ea84e4c6eee33dfa 5b368cff2da2686996bc95eac190eaa4f5630fe5 b79df4a82e90b57ea76525ab7037ab238a42f5d3 7c8bdabd21f953a1b18ccbe7b91393d9fdf94830 dc0605cdd6552d84481d8fcce4a8d28e294e570b 2cdc0be9a0b9ec3d4a0d3a958023a770ba5a0a6d 74847689bd67577964ae628af2301acf8910b499 0697713921e865d01c45c4a88d457a9d96f43927"
for fp in $FORBIDDEN_SHA1; do
  if [ -n "$SHA1" ] && [ "$SHA1" = "$fp" ]; then
    fail "fingerprint گواهی در فهرست کلیدهای غیرمجاز مایکت است: $SHA1"
  fi
done
echo "امضا قابل قبول است — DN: $DN"

echo "== 2) بررسی مانیفست =="
BADGE="$("$AAPT" dump badging "$APK")"
PKG="$(printf '%s\n' "$BADGE" | sed -n "s/^package: name='\([^']*\)' versionCode='\([^']*\)' versionName='\([^']*\)'.*/\1/p")"
VCODE="$(printf '%s\n' "$BADGE" | sed -n "s/^package: name='[^']*' versionCode='\([^']*\)' versionName='\([^']*\)'.*/\1/p")"
VNAME="$(printf '%s\n' "$BADGE" | sed -n "s/^package: name='[^']*' versionCode='\([^']*\)' versionName='\([^']*\)'.*/\2/p")"
MIN_SDK="$(printf '%s\n' "$BADGE" | sed -n "s/.*sdkVersion:'\([0-9]*\)'.*/\1/p" | head -1)"
TARGET_SDK="$(printf '%s\n' "$BADGE" | sed -n "s/.*targetSdkVersion:'\([0-9]*\)'.*/\1/p" | head -1)"

[ "$PKG" = "$EXPECTED_PACKAGE" ] || fail "applicationId باید $EXPECTED_PACKAGE باشد (یافت شد: $PKG)"
[ -n "$VCODE" ] || fail "versionCode خوانده نشد."
[ "$TARGET_SDK" -ge "$MIN_TARGET_SDK" ] || fail "targetSdk=$TARGET_SDK کمتر از حد مجاز مایکت ($MIN_TARGET_SDK) است."
[ "$MIN_SDK" -ge "$MIN_MIN_SDK" ] || fail "minSdk=$MIN_SDK خیلی پایین است."
if [ -n "$EXPECTED_VERSION_CODE" ] && [ "$VCODE" -lt "$EXPECTED_VERSION_CODE" ]; then
  fail "versionCode=$VCODE کمتر از حداقل مجاز $EXPECTED_VERSION_CODE است (مایکت به‌روزرسانی را نمی‌پذیرد)."
fi

if ! { "$AAPT" dump xmltree "$APK" AndroidManifest.xml || "$BUILD_TOOLS_DIR/aapt2" dump xmltree --file AndroidManifest.xml "$APK"; } > /tmp/apk-manifest.txt 2>/dev/null; then
  fail "خواندن مانیفست از APK با aapt ناموفق بود."
fi
if grep -q 'application-debuggable' <<< "$BADGE"; then
  fail "برنامه debuggable است؛ نسخهٔ ریلیز نباید debuggable باشد."
fi
if grep -q 'testOnly' /tmp/apk-manifest.txt; then
  fail "پرچم testOnly در مانیفست هست؛ این APK نصب/بررسی نمی‌شود."
fi

BYTES="$(wc -c < "$APK" | tr -d ' ')"
[ "$BYTES" -le "$MAX_APK_BYTES" ] || fail "حجم APK ($BYTES بایت) از سقف بارگذاری مایکت بیشتر است."

echo "package=$PKG versionCode=$VCODE versionName=$VNAME minSdk=$MIN_SDK targetSdk=$TARGET_SDK size=$((BYTES/1024/1024))MB"

FILE_SHA256="$(sha256sum "$APK" | cut -d' ' -f1)"
APK_PATH_ABS="$(realpath "$APK")"

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "package_name=$PKG"
    echo "version_code=$VCODE"
    echo "version_name=$VNAME"
    echo "min_sdk=$MIN_SDK"
    echo "target_sdk=$TARGET_SDK"
    echo "signer_dn=$DN"
    echo "signer_cert_sha256=$SHA256_CERT"
    echo "apk_sha256=$FILE_SHA256"
    echo "apk_size_bytes=$BYTES"
    echo "apk_path=$APK_PATH_ABS"
  } >> "$GITHUB_OUTPUT"
fi

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### بررسی APK آمادهٔ مایکت"
    echo "| مورد | مقدار |"
    echo "| --- | --- |"
    echo "| پکیج | \`$PKG\` |"
    echo "| versionCode / versionName | \`$VCODE\` / \`$VNAME\` |"
    echo "| minSdk / targetSdk | \`$MIN_SDK\` / \`$TARGET_SDK\` |"
    echo "| حجم | $((BYTES/1024/1024)) مگابایت |"
    echo "| signer DN | \`$DN\` |"
    echo "| cert SHA-256 | \`$SHA256_CERT\` |"
    echo "| APK SHA-256 | \`$FILE_SHA256\` |"
  } >> "$GITHUB_STEP_SUMMARY"
fi

echo "OK: APK برای بارگذاری در مایکت آماده است."
