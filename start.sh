#!/usr/bin/env bash
# Start the skread feed generator (managed by `sm`).
set -euo pipefail
cd "$(dirname "$0")"
export NODE_ENV="${NODE_ENV:-production}"
export PORT="${PORT:-5054}"

# If a prior instance (or an orphan) still holds the port, clear it first.
# This is the stale-green-health-check fix: sm's check otherwise passes
# against a zombie while the fresh process fails to bind.
holder=$(ss -tlnp 2>/dev/null | grep ":${PORT} " | grep -oP 'pid=\K[0-9]+' | head -1 || true)
if [ -n "${holder:-}" ]; then
  echo "port ${PORT} held by pid ${holder}; clearing it"
  kill "$holder" 2>/dev/null || true
  sleep 1
  kill -9 "$holder" 2>/dev/null || true
fi

# Bundle then run plain node: tsx in production cost ~4GB RSS for a 25KB app.
ESBUILD=$(ls node_modules/.pnpm/esbuild@*/node_modules/esbuild/bin/esbuild 2>/dev/null | sort -V | tail -1)
"$ESBUILD" src/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/index.js --log-level=warning
exec node dist/index.js
