#!/usr/bin/env bash
# Start the skread feed generator (managed by `sm`).
set -euo pipefail
cd "$(dirname "$0")"
export NODE_ENV="${NODE_ENV:-production}"
export PORT="${PORT:-5054}"
exec ./node_modules/.bin/tsx src/index.ts
