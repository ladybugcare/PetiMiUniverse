#!/usr/bin/env bash
# PetMi Hub — cron de efeitos pós-settle (G-04)
#
# Endpoint: POST /api/hub/comandas/settlement-effects/reconcile
# Auth: CRON_SECRET (mesmo do cash-auto-close)
#
# Este script NÃO cria o serviço Railway sozinho (requer approve/deploy).
# Uso:
#   ./scripts/hub-settlement-effects-cron.sh smoke   # dispara 1x contra BACKEND_URL
#   ./scripts/hub-settlement-effects-cron.sh print-setup
#
# Setup Railway (staging) — espelhar cash-auto-close-cron:
#   - Schedule sugerido: */10 * * * * (a cada 10 min)
#   - Comando: curl -fsS -X POST "$BACKEND_URL/api/hub/comandas/settlement-effects/reconcile" \
#       -H "Authorization: Bearer $CRON_SECRET" -H "Content-Type: application/json" -d '{}'
#   - Env: BACKEND_URL, CRON_SECRET (shared com o serviço backend)

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

cmd="${1:-print-setup}"

print_setup() {
  cat <<'EOF'
# Railway — criar serviço cron (staging) — NÃO executar sem approve de deploy

Nome sugerido: settlement-effects-cron
Environment: staging
Schedule: */10 * * * *
Start command:
  curl -fsS -X POST "${BACKEND_URL}/api/hub/comandas/settlement-effects/reconcile" \
    -H "Authorization: Bearer ${CRON_SECRET}" \
    -H "Content-Type: application/json" \
    -d '{}'

Variables: BACKEND_URL, CRON_SECRET (iguais ao cash-auto-close-cron)

Disparo manual após criar:
  railway cron run --service settlement-effects-cron --environment staging --yes

Smoke local/staging (sem criar serviço):
  ./scripts/hub-settlement-effects-cron.sh smoke
EOF
}

smoke() {
  if [[ -z "${BACKEND_URL:-}" ]]; then
    echo "BACKEND_URL obrigatório" >&2
    exit 1
  fi
  if [[ -z "${CRON_SECRET:-}" ]]; then
    echo "CRON_SECRET obrigatório" >&2
    exit 1
  fi
  curl -fsS -X POST "${BACKEND_URL%/}/api/hub/comandas/settlement-effects/reconcile" \
    -H "Authorization: Bearer ${CRON_SECRET}" \
    -H "Content-Type: application/json" \
    -d '{}'
  echo
}

case "$cmd" in
  print-setup) print_setup ;;
  smoke) smoke ;;
  *)
    echo "Uso: $0 [print-setup|smoke]" >&2
    exit 2
    ;;
esac
