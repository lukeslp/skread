#!/usr/bin/env bash
# Build and start the skread feed generator under a service manager.
set -euo pipefail
cd "$(dirname "$0")"
export NODE_ENV="${NODE_ENV:-production}"
export PORT="${PORT:-5054}"

# A port conflict exits with Node's EADDRINUSE error. The service manager owns restarts.
# Keep the existing build lookup until dependency changes receive separate review.
ESBUILD=$(ls node_modules/.pnpm/esbuild@*/node_modules/esbuild/bin/esbuild 2>/dev/null | sort -V | tail -1)
"$ESBUILD" src/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/index.js --log-level=warning
exec node dist/index.js
