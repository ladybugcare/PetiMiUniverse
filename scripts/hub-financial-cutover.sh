#!/usr/bin/env bash
# Trava/destrava escritas financeiras no cutover G-03 (staging/preprod).
# Usa a flag hub_ops_flags via API Hub (sem redeploy). Env HUB_FINANCIAL_WRITES_PAUSED=1
# sobrescreve a flag (emergência).
#
# Uso:
#   ./scripts/hub-financial-cutover.sh status
#   ./scripts/hub-financial-cutover.sh pause
#   ./scripts/hub-financial-cutover.sh resume
#   ./scripts/hub-financial-cutover.sh smoke-paused   # espera 503 em POST checkout
#
# Requer: HUB_CUTOVER_API_URL, HUB_CUTOVER_TOKEN, HUB_CUTOVER_CLINIC_ID
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck disable=SC1091
[[ -f "$ROOT/backend/.env.smoke.preprod.local" ]] && set -a && source "$ROOT/backend/.env.smoke.preprod.local" && set +a

API_URL="${HUB_CUTOVER_API_URL:-${HUB_SMOKE_BASE_URL:-https://backend-staging-334260f3.up.railway.app}}"
TOKEN="${HUB_CUTOVER_TOKEN:-${HUB_SMOKE_TOKEN_A:-}}"
CLINIC="${HUB_CUTOVER_CLINIC_ID:-${HUB_SMOKE_CLINIC_A:-}}"
CMD="${1:-status}"

if [[ -z "$TOKEN" || -z "$CLINIC" ]]; then
  echo "Defina HUB_CUTOVER_TOKEN e HUB_CUTOVER_CLINIC_ID (ou HUB_SMOKE_*)." >&2
  exit 2
fi

auth=(-H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json")

status() {
  curl -fsS "${API_URL%/}/api/hub/ops/financial-writes?clinic_id=$CLINIC" "${auth[@]}"
  echo
}

pause() {
  curl -fsS -X PATCH "${API_URL%/}/api/hub/ops/financial-writes" "${auth[@]}" \
    -d "{\"clinic_id\":\"$CLINIC\",\"paused\":true}"
  echo
}

resume() {
  curl -fsS -X PATCH "${API_URL%/}/api/hub/ops/financial-writes" "${auth[@]}" \
    -d "{\"clinic_id\":\"$CLINIC\",\"paused\":false}"
  echo
}

smoke_paused() {
  echo "→ espera FINANCIAL_WRITES_PAUSED (503) em checkout fictício"
  code=$(curl -sS -o /tmp/hub-cutover-smoke.json -w "%{http_code}" -X POST \
    "${API_URL%/}/api/hub/comandas/00000000-0000-4000-8000-000000000001/checkout" \
    "${auth[@]}" \
    -d "{\"clinic_id\":\"$CLINIC\",\"grouping\":\"single\",\"action\":\"leave_pending\"}" || true)
  echo "HTTP $code"
  cat /tmp/hub-cutover-smoke.json; echo
  if [[ "$code" != "503" ]]; then
    # 404/403 também ok se pause middleware rodou antes — preferir body code
    if rg -q 'FINANCIAL_WRITES_PAUSED' /tmp/hub-cutover-smoke.json; then
      echo "OK (código no body)"
      return 0
    fi
    echo "FAIL: esperado 503 FINANCIAL_WRITES_PAUSED" >&2
    exit 1
  fi
  echo "OK"
}

case "$CMD" in
  status) status ;;
  pause) pause ;;
  resume) resume ;;
  smoke-paused) smoke_paused ;;
  *)
    echo "Uso: $0 status|pause|resume|smoke-paused" >&2
    exit 2
    ;;
esac
