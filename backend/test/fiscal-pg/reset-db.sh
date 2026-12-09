#!/usr/bin/env bash
# Recria o banco de teste fiscal em PostgreSQL real e aplica as migrations na ordem de produção.
#   FISCAL_PG_HOST (default /tmp) · FISCAL_PG_PORT (55432) · FISCAL_PG_USER (postgres) · FISCAL_PG_DB (fiscal_test)
#   PSQL (default: psql do PATH ou libpq do Homebrew)
# Uso: ./reset-db.sh [--no-206]   (--no-206 para inspecionar o estado legado)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MIG="$HERE/../../database_migrations/petimi_hub"
HOST="${FISCAL_PG_HOST:-/tmp}"
PORT="${FISCAL_PG_PORT:-55432}"
USER_NAME="${FISCAL_PG_USER:-postgres}"
DB="${FISCAL_PG_DB:-fiscal_test}"
PSQL_BIN="${PSQL:-$(command -v psql || echo /opt/homebrew/opt/libpq/bin/psql)}"

psql_db() { PGOPTIONS="${PGOPTIONS:--c client_min_messages=warning}" "$PSQL_BIN" -X -q -v ON_ERROR_STOP=1 -h "$HOST" -p "$PORT" -U "$USER_NAME" "$@"; }

psql_db -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB"

psql_db -d "$DB" -f "$HERE/supabase-bootstrap.sql"
psql_db -d "$DB" -f "$HERE/base-schema.sql"
for f in \
  195_create_fiscal_emitters_unit_links_and_config.sql \
  196_create_fiscal_tax_profiles_and_catalog_links.sql \
  197_create_fiscal_obligations_documents_outbox.sql \
  199_fiscal_snapshot_header_discount_known.sql \
  200_hub_fiscal_reserve_identity_and_enqueue.sql \
  201_fiscal_catalog_links_group_inheritance.sql; do
  psql_db -d "$DB" -1 -f "$MIG/$f"
done
psql_db -d "$DB" -1 -f "$HERE/seed-legacy.sql"

if [[ "${1:-}" != "--no-206" ]]; then
  psql_db -d "$DB" -1 -f "$MIG/206_fiscal_reaudit_integrity.sql"
fi
echo "fiscal_test pronto (${1:-com 206})"
