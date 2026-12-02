#!/usr/bin/env bash
# Build and start the skread feed generator under a service manager.
set -euo pipefail
cd "$(dirname "$0")"
export NODE_ENV="${NODE_ENV:-production}"
export PORT="${PORT:-5054}"

# A port conflict exits with Node's EADDRINUSE error. The service manager owns restarts.
pnpm build
exec node dist/index.js
