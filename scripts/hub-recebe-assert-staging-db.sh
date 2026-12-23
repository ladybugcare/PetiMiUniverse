#!/usr/bin/env bash
# Confirma, em modo fail-closed, que o destino das migrations do Recebe é o staging.
# Não aplica migration, não altera vínculo do Supabase e não imprime a URL.
set -euo pipefail

STAGING_REF="afstcbhcbrkvbihtjbww"
PROD_REF="jmfvoabsjxjjrxuzhxzh"
PARSE_ONLY=0
DB_URL="${RECEBE_STAGING_DB_URL:-}"

die() { echo "ERRO: $*" >&2; exit 1; }

usage() {
  cat <<'EOF' >&2
Uso:
  RECEBE_STAGING_DB_URL=<url> ./scripts/hub-recebe-assert-staging-db.sh
  ./scripts/hub-recebe-assert-staging-db.sh [--parse-only] <url>

O destino precisa ser informado de forma explícita.
O projeto vinculado em supabase/.temp/project-ref não autoriza a execução.
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

if [[ "${1:-}" == "--parse-only" ]]; then
  PARSE_ONLY=1
  shift
fi

if [[ $# -ge 1 ]]; then
  DB_URL="$1"
fi

[[ -n "$DB_URL" ]] || die "destino ausente: informe RECEBE_STAGING_DB_URL ou a URL explícita"

if [[ "$DB_URL" == *"$PROD_REF"* ]]; then
  die "destino proibido: referência de produção"
fi

extract_ref() {
  local url="$1"
  local ref=""
  if [[ "$url" =~ db\.([a-z0-9]+)\.supabase\.co ]]; then
    ref="${BASH_REMATCH[1]}"
  elif [[ "$url" =~ postgres\.([a-z0-9]+): ]]; then
    ref="${BASH_REMATCH[1]}"
  elif [[ "$url" =~ @db\.([a-z0-9]+)\.supabase\.co ]]; then
    ref="${BASH_REMATCH[1]}"
  fi
  printf '%s' "$ref"
}

EFFECTIVE_REF="$(extract_ref "$DB_URL")"
[[ -n "$EFFECTIVE_REF" ]] || die "destino não confirmado: referência do projeto ausente na URL"
[[ "$EFFECTIVE_REF" != "$PROD_REF" ]] || die "destino proibido: referência de produção"
[[ "$EFFECTIVE_REF" == "$STAGING_REF" ]] || die "destino divergente: referência efetiva não é o staging autorizado"

if [[ "$PARSE_ONLY" -eq 1 ]]; then
  echo "OK parse staging_ref=${STAGING_REF}"
  exit 0
fi

command -v psql >/dev/null 2>&1 || die "psql ausente: identidade efetiva não pode ser confirmada"

# Identidade efetiva da sessão. current_database sozinho não distingue staging de produção.
# A saída de \conninfo não é impressa, para não vazar host, usuário ou URL.
CONNINFO="$(
  PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=15000' \
    psql "$DB_URL" -v ON_ERROR_STOP=1 -c '\conninfo' 2>/dev/null
)" || die "destino não confirmado: falha na consulta de identidade"

[[ "$CONNINFO" != *"$PROD_REF"* ]] || die "destino proibido: sessão efetiva aponta para produção"
[[ "$CONNINFO" == *"$STAGING_REF"* ]] || die "destino não confirmado: sessão efetiva não identifica o staging autorizado"

IDENTITY="$(
  PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=15000' \
    psql "$DB_URL" -v ON_ERROR_STOP=1 -Atqc "select current_database() || '|' || current_user" 2>/dev/null
)" || die "destino não confirmado: falha na consulta de identidade"

DB_NAME="${IDENTITY%%|*}"
DB_USER="${IDENTITY##*|}"
[[ "$DB_NAME" == "postgres" ]] || die "destino não confirmado: database inesperado"
[[ -n "$DB_USER" ]] || die "destino não confirmado: usuário ausente"
[[ "$DB_USER" != *"$PROD_REF"* ]] || die "destino proibido: usuário efetivo aponta para produção"
if [[ "$DB_USER" == *.* && "$DB_USER" != *"$STAGING_REF"* ]]; then
  die "destino divergente: usuário efetivo não é o staging autorizado"
fi

echo "OK staging_ref=${STAGING_REF} database=${DB_NAME}"
