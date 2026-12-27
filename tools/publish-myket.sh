#!/usr/bin/env bash
# انتشار خودکار نسخهٔ امضاشده در پنل مایکت با API توسعه‌دهندگان.
# مستندات: https://myket.ir/docs/technical/services/publish-release/
# متغیرهای لازم: MYKET_ACCESS_TOKEN, PACKAGE_NAME, APK_PATH
# اختیاری: RELEASE_NOTES_FA, STAGED_ROLLOUT_PERCENT (پیش‌فرض ۱۰۰), MANUAL_PUBLISH (پیش‌فرض true)
set -euo pipefail

: "${MYKET_ACCESS_TOKEN:?MYKET_ACCESS_TOKEN تنظیم نشده (پنل مایکت → توکن‌ها)}"
: "${APK_PATH:?مسیر APK داده نشده}"
PACKAGE_NAME="${PACKAGE_NAME:-ir.amber.hokm}"
VERSION_NAME="${VERSION_NAME:-}"
VERSION_CODE="${VERSION_CODE:-}"
STAGED_ROLLOUT_PERCENT="${STAGED_ROLLOUT_PERCENT:-100}"
MANUAL_PUBLISH="${MANUAL_PUBLISH:-true}"
RELEASE_NOTES_FA="${RELEASE_NOTES_FA:-}"
API="https://developer.myket.ir/api/partners/applications/${PACKAGE_NAME}/release-bundle"

[ -f "$APK_PATH" ] || { echo "فایل APK یافت نشد: $APK_PATH" >&2; exit 1; }

req() { # req METHOD URL [extra curl args...]
  local method="$1"; shift
  local url="$1"; shift
  local body http_code
  body="$(curl --silent --show-error --max-time 300 \
    --output /tmp/myket-body --write-out '%{http_code}' \
    -X "$method" -H "X-Access-Token: ${MYKET_ACCESS_TOKEN}" "$@" "$url")" || {
      echo "درخواست $method به $url ناموفق بود (خطای شبکه)." >&2; exit 1; }
  http_code="$body"
  if [ "$http_code" -lt 200 ] || [ "$http_code" -ge 300 ]; then
    echo "پاسخ $http_code از مایکت:" >&2
    cat /tmp/myket-body >&2
    exit 1
  fi
  cat /tmp/myket-body
}

echo "۱) وضعیت بسته‌های فعلی…"
req GET "${API}?status=JustCreated&offset=1&limit=5" | jq -r '.releases[]? | "\(.title) — \(.status)"' 2>/dev/null || true

echo "۲) ایجاد/ویرایش بستهٔ انتشار…"
TITLE="نسخه ${VERSION_NAME:-نامعلوم}${VERSION_CODE:+ (build ${VERSION_CODE})}"
NOTES="$RELEASE_NOTES_FA"
if [ -z "$NOTES" ]; then NOTES="بهبود ربات، هات‌اسپات و بازی آنلاین."; fi
BUNDLE_JSON="$(jq -n \
  --arg title "$TITLE" \
  --arg notes "$NOTES" \
  --argjson percent "${STAGED_ROLLOUT_PERCENT}" \
  '{title: $title, stagedRolloutPercent: $percent, translationInfos: [{language: "fa", description: $notes}]}')"
printf '%s\n' "$BUNDLE_JSON" | jq . >&2
req PUT "$API" -H 'Content-Type: application/json' --data-binary @- <<< "$BUNDLE_JSON" >/dev/null

echo "۳) بارگذاری فایل APK…"
req PUT "${API}/upload" -F "=@${APK_PATH};type=application/vnd.android.package-archive" >/dev/null

echo "۴) ارسال برای بررسی…"
COMMIT_JSON="$(jq -n --argjson manual "${MANUAL_PUBLISH}" --arg msg "ساخت خودکار GitHub Actions" \
  '{isManualPublish: $manual, message: $msg}')"
req POST "${API}/commit" -H 'Content-Type: application/json' --data-binary "$COMMIT_JSON" >/dev/null

echo "انجام شد: بسته برای بررسی مایکت ارسال شد. وضعیت: $API?status=WaitingForApproval"
