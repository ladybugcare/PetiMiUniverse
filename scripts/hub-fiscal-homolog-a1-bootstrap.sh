#!/usr/bin/env bash
# Bootstrap seguro do A1 de homologação (ritual PoC 1) para o Hub local.
# - PFX fora do Git (~/.local/petmi-fiscal-homolog/)
# - Senha em arquivo chmod 600 (entrada oculta no TTY) — nunca no vault
# - Gera backend/.env.fiscal.homolog.local (gitignored via .env*.local)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SECURE_DIR="${HUB_FISCAL_SECURE_DIR:-$HOME/.local/petmi-fiscal-homolog}"
PFX_PATH="${HUB_FISCAL_HOMOLOG_PFX_PATH:-$SECURE_DIR/ladybug.pfx}"
PASS_FILE="${HUB_FISCAL_HOMOLOG_PFX_PASSWORD_FILE:-$SECURE_DIR/pass.txt}"
ENV_OUT="$ROOT/backend/.env.fiscal.homolog.local"
CLINIC_ID="${HUB_FISCAL_ALLOWED_CLINIC_IDS:-d1a0a111-1111-4111-8111-111111111111}"

mkdir -p "$SECURE_DIR"
chmod 700 "$SECURE_DIR"

if [[ ! -f "$PFX_PATH" ]]; then
  echo "PFX não encontrado em: $PFX_PATH"
  echo "Copie o A1 Ladybug Labs para esse path (fora do repositório) e rode de novo."
  exit 1
fi

# Bloqueio: PFX não pode estar dentro do monorepo
case "$PFX_PATH" in
  "$ROOT"/*)
    echo "BLOQUEIO: PFX está dentro do repositório Git ($PFX_PATH)."
    exit 1
    ;;
esac

if [[ ! -f "$PASS_FILE" ]]; then
  if [[ ! -t 0 ]]; then
    echo "Senha ausente. Crie $PASS_FILE (chmod 600) ou rode em terminal interativo."
    exit 1
  fi
  echo -n "Senha do certificado A1 Ladybug (entrada oculta): "
  # shellcheck disable=SC2162
  stty -echo
  read SENHA
  stty echo
  echo
  printf '%s' "$SENHA" > "$PASS_FILE"
  unset SENHA
  chmod 600 "$PASS_FILE"
  echo "Senha gravada em $PASS_FILE (chmod 600)."
else
  MODE=$(stat -f '%Lp' "$PASS_FILE" 2>/dev/null || stat -c '%a' "$PASS_FILE")
  if [[ "$MODE" != "600" && "$MODE" != "400" ]]; then
    echo "[AVISO] $PASS_FILE com permissões $MODE — aplicando chmod 600."
    chmod 600 "$PASS_FILE"
  fi
fi

cat > "$ENV_OUT" <<EOF
# Gerado por scripts/hub-fiscal-homolog-a1-bootstrap.sh — NÃO commitar
# A1 efêmero: path + senha fora do Git. Vault real permanece bloqueado.

HUB_FISCAL_DEPLOYMENT_ENV=development
HUB_FISCAL_ENABLED=true
HUB_FISCAL_ALLOWED_CLINIC_IDS=${CLINIC_ID}

HUB_FISCAL_HOMOLOG_PFX_PATH=${PFX_PATH}
HUB_FISCAL_HOMOLOG_PFX_PASSWORD_FILE=${PASS_FILE}

# Aliases PoC 1 (mesmo ritual)
POC_PFX_PATH=${PFX_PATH}
POC_PFX_PASSWORD_FILE=${PASS_FILE}
POC_CNPJ=62312291000100
POC_CMUN=3513009
POC_CTRIB_NAC=080201
EOF

chmod 600 "$ENV_OUT"
echo "OK: $ENV_OUT"
echo "PFX: $PFX_PATH"
echo "Próximo: carregar o env ao subir a API (o loadEnv do backend lê .env.*.local)."
echo "Clinic allowlist: $CLINIC_ID (Clínica Ladybug)"
echo "Unit sugerida na UI: 3ed9bfaa-e528-4e0b-ae15-d843c4309b98"
