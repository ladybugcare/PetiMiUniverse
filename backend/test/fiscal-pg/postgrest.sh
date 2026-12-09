#!/usr/bin/env bash
# Baixa (uma vez) o PostgREST fixado na mesma versão usada pela Supabase CLI e imprime o caminho do binário.
# Versão e SHA-256 são travados aqui; qualquer divergência aborta. Usado localmente e no CI.
#   POSTGREST_CACHE_DIR (default: backend/.cache/postgrest)
set -euo pipefail

VERSION="v13.0.7"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CACHE="${POSTGREST_CACHE_DIR:-$HERE/../../.cache/postgrest}/$VERSION"

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) ASSET="macos-aarch64"; SHA="c0757fa1e59af142d4a0f0fe5eb2f9815a1098498aa64b54971a16a5757660d7" ;;
  Darwin-x86_64) ASSET="macos-x86-64"; SHA="cda0b3f62aaac6d220161d062ccf81f0cc73383683add56fc6f4adcddc1029c5" ;;
  Linux-x86_64) ASSET="linux-static-x86-64"; SHA="4153f81ccc40e7b735edc89cd84b49da25ba27eb37d57c7f6a82c9005a0b762b" ;;
  Linux-aarch64) ASSET="ubuntu-aarch64"; SHA="ded5ac7f15f6655df4bb8911e5d3f50500b26d95e150e6f48009f0dfc1df6748" ;;
  *) echo "plataforma sem binário PostgREST fixado: $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac

BIN="$CACHE/postgrest"
if [[ ! -x "$BIN" ]]; then
  mkdir -p "$CACHE"
  TARBALL="$CACHE/postgrest-$VERSION-$ASSET.tar.xz"
  curl -fsSL -o "$TARBALL" \
    "https://github.com/PostgREST/postgrest/releases/download/$VERSION/postgrest-$VERSION-$ASSET.tar.xz"
  ACTUAL="$( (command -v sha256sum >/dev/null && sha256sum "$TARBALL" || shasum -a 256 "$TARBALL") | cut -d' ' -f1)"
  if [[ "$ACTUAL" != "$SHA" ]]; then
    rm -f "$TARBALL"
    echo "SHA-256 divergente para postgrest $VERSION ($ASSET): $ACTUAL" >&2
    exit 1
  fi
  tar -xJf "$TARBALL" -C "$CACHE"
  rm -f "$TARBALL"
  chmod +x "$BIN"
fi

REPORTED="$("$BIN" --version 2>&1 | head -1)"
if [[ "$REPORTED" != *"${VERSION#v}"* ]]; then
  echo "binário em $BIN reporta '$REPORTED', esperado $VERSION" >&2
  exit 1
fi
echo "$BIN"
