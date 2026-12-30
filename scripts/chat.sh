#!/bin/bash
set -eu
root=$(cd -P "$(dirname "$0")/.." && pwd)
export PATH="$root/.runtime/bin:$PATH"
data="${AVE_HOME:-$HOME/Movies/AI-Video-Editor}"
if ! command -v codex >/dev/null 2>&1; then
  printf '%s\n' '本机终端未发现 Codex CLI，进入本地对话。也可以在 Codex 桌面端打开这个项目。'
  exec bash "$root/scripts/editor.sh"
fi
if [[ ! -d "$data/Data" || ! -d "$root/node_modules/openfilm" ]]; then
  printf '%s\n' '请先运行 bash scripts/install.sh --speech' >&2
  exit 1
fi
exec codex -C "$root" --add-dir "$data"
