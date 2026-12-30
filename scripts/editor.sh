#!/bin/bash
set -eu
root=$(cd -P "$(dirname "$0")/.." && pwd)
export PATH="$root/.runtime/bin:$PATH"
if [ ! -f "$root/node_modules/openfilm/bin/openfilm.mjs" ]; then
  printf '%s\n' "请先运行 bash scripts/install.sh --speech" >&2
  exit 1
fi
exec node "$root/core/cli.mjs" "$@"
