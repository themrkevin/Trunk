#!/usr/bin/env zsh
set -euo pipefail

port="${1:-${TRUNK_API_PORT:-3004}}"
mode="${2:-stop}"
root="${TRUNK_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"

if [[ "$port" != <-> ]]; then
  print -u2 "usage: ensure-api-stopped.zsh [port] [--check|--stop] (default port: ${TRUNK_API_PORT:-3004})"
  exit 2
fi

if [[ "$mode" != "--check" && "$mode" != "--stop" ]]; then
  print -u2 "usage: ensure-api-stopped.zsh [port] [--check|--stop] (default port: ${TRUNK_API_PORT:-3004})"
  exit 2
fi

if ! command -v lsof >/dev/null; then
  print -u2 "lsof is required to check port ${port}."
  exit 2
fi

typeset -a pids=()
typeset -A excluded=()

pid=$$
while (( pid > 1 )) do
  excluded[$pid]=1
  pid="$(ps -p "$pid" -o ppid= 2>/dev/null | tr -d '[:space:]')"
  [[ -n "$pid" ]] || break
done

typeset -A processArgsByPid=()
while read -r processPid processArgs; do
  [[ -n "$processPid" ]] || continue
  processArgsByPid[$processPid]="$processArgs"
  [[ -n "$processPid" ]] || continue
  [[ -z "${excluded[$processPid]:-}" ]] || continue
  if [[ "$processArgs" == *"$root"* && (
    "$processArgs" == *"src/index.ts"* ||
    "$processArgs" == *"tsx watch"* ||
    "$processArgs" == *"npm run dev"*
  ) ]]; then
    pids+=("$processPid")
  fi
done < <(ps -eo pid=,args=)

while read -r listenerPid; do
  [[ -n "$listenerPid" ]] || continue
  if [[ -z "${processArgsByPid[$listenerPid]:-}" ]]; then
    print -u2 "Port ${port} is owned by a process outside this Trunk checkout; refusing to stop it."
    exit 3
  fi
  if [[ "${processArgsByPid[$listenerPid]}" != *"$root"* ]]; then
    print -u2 "Port ${port} is owned by an unrelated process; refusing to stop it."
    exit 3
  fi
done < <(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null)

typeset -aU uniquePids
for pid in "${pids[@]}"; do
  [[ -n "$pid" ]] && uniquePids+=("$pid")
done

if (( ${#uniquePids[@]} == 0 )); then
  print "Port ${port} is free; no Trunk API processes found."
  exit 0
fi

print -r -- "Trunk API process(es) found on port ${port}: ${uniquePids[*]}"
if [[ "$mode" == "--check" ]]; then
  exit 1
fi

kill -TERM "${uniquePids[@]}" 2>/dev/null || true
sleep 0.5

typeset -a remaining=()
while read -r listenerPid; do
  [[ -n "$listenerPid" ]] || continue
  remaining+=("$listenerPid")
done < <(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null)

for listenerPid in "${remaining[@]}"; do
  if [[ "${processArgsByPid[$listenerPid]:-}" == *"$root"* ]]; then
    kill -KILL "$listenerPid" 2>/dev/null || true
  fi
done

print "Stopped existing Trunk API process(es); port ${port} is ready."
