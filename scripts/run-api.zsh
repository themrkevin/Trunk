#!/usr/bin/env zsh
set -euo pipefail

mode="${1:-dev}"
root="$(cd "$(dirname "$0")/.." && pwd)"
port="${TRUNK_API_PORT:-${PORT:-3004}}"

export TRUNK_API_PORT="$port"
export PORT="$port"

case "$mode" in
  dev)
    ;;
  dev-clean)
    zsh "$root/scripts/ensure-api-stopped.zsh" "$port" --stop
    ;;
  local-auth)
    export AUTH_REQUIRED=true
    export LOCAL_AUTH_TOKEN="${LOCAL_AUTH_TOKEN:-test-token}"
    ;;
  local-auth-clean)
    zsh "$root/scripts/ensure-api-stopped.zsh" "$port" --stop
    export AUTH_REQUIRED=true
    export LOCAL_AUTH_TOKEN="${LOCAL_AUTH_TOKEN:-test-token}"
    ;;
  *)
    print -u2 "usage: run-api.zsh [dev|dev-clean|local-auth|local-auth-clean]"
    exit 2
    ;;
esac

cd "$root"
exec npm run dev --workspace api
