#!/bin/bash
# macOS, including Apple's Bash 3.2. All settings apply only to this process.
set -euo pipefail
umask 077
fail() { printf '%s\n' "$*" >&2; exit 1; }
case "$#-${1:-}" in
  0-|1---speech) ;;
  *) fail '用法：bash scripts/install.sh [--speech]' ;;
esac
cd -P "$(dirname "$0")/.."
root=$PWD
[[ -f package-lock.json && -f core/env.mjs && -f scripts/guard.mjs ]] || fail '项目文件不完整'
[[ "$(uname -s)" == Darwin ]] || fail '本版安装器面向 macOS'
case "$(uname -m)" in
  arm64) arch=arm64; node_hash=aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735 ;;
  x86_64) arch=x64; node_hash=82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f ;;
  *) fail '未知 Mac 架构' ;;
esac

export AVE_HOME="${AVE_HOME:-$HOME/Movies/AI-Video-Editor}"
[[ "$AVE_HOME" = /* && "$AVE_HOME" != / && "$AVE_HOME" != "$HOME" && "$AVE_HOME" != "$root" ]] ||
  fail 'AVE_HOME 须指向独立的绝对数据目录'
export OPENFILM_HOME="$AVE_HOME/OpenFilmHome"
export XDG_CACHE_HOME="$AVE_HOME/Cache"
export TMPDIR="$XDG_CACHE_HOME/tmp"
export npm_config_cache="$XDG_CACHE_HOME/npm"
export PLAYWRIGHT_BROWSERS_PATH="$XDG_CACHE_HOME/browsers"
export PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT="${PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT:-120000}"
bin="$root/.runtime/bin"
for d in .runtime "$bin" "$AVE_HOME" "$OPENFILM_HOME" "$XDG_CACHE_HOME" "$TMPDIR" "$npm_config_cache" "$PLAYWRIGHT_BROWSERS_PATH"; do
  [[ ! -L "$d" ]] || fail "拒绝写入目录链接 $d"
  mkdir -p "$d"
done
[[ ! -L node_modules ]] || fail 'node_modules 不可指向外部链接'
export PATH="$bin:$PATH"
download() {
  archive=$(mktemp "$XDG_CACHE_HOME/archive.XXXXXXXX")
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 -o "$archive" "$1"
}
link_tool() {
  if [[ ! -e "$bin/$1" && ! -L "$bin/$1" ]]; then
    [[ "$2" = /* && -x "$2" ]] || fail "工具路径无效 $2"
    ln -s "$2" "$bin/$1"
  fi
}

printf '%s\n' '1/4  检查 Node 与 SQLite'
node_version=v26.13.1
if [[ "$(node -v 2>/dev/null || true)" != "$node_version" ]] || ! npm -v >/dev/null 2>&1; then
  dist="node-$node_version-darwin-$arch"
  download "https://nodejs.org/dist/$node_version/$dist.tar.gz"
  [[ "$(shasum -a 256 "$archive" | awk '{print $1}')" == "$node_hash" ]] || fail 'Node 校验失败'
  bundle=$(mktemp -d "$root/.runtime/node.XXXXXXXX")
  tar -xzf "$archive" -C "$bundle"
  link_tool node "$bundle/$dist/bin/node"
  link_tool npm "$bundle/$dist/bin/npm"
else
  link_tool node "$(command -v node)"
  link_tool npm "$(command -v npm)"
fi
hash -r
[[ "$("$bin/node" -v)" == "$node_version" && -x "$bin/npm" ]] || fail '已有 .runtime 工具发生冲突，原文件已保留'
node --input-type=module -e "import {init} from './core/env.mjs'; import {DatabaseSync} from 'node:sqlite';
  init(); const db = new DatabaseSync(':memory:'); console.log(process.version, db.prepare('select sqlite_version() as sqlite').get().sqlite); db.close()"

printf '%s\n' '2/4  检查 FFmpeg / FFprobe'
# The platform tarballs ship executables. Do not invoke package lifecycle scripts.
static_tool() {
  local name="$1" integrity pkg tool
  case "$name-$arch" in
    ffmpeg-arm64) integrity='PhoVSG3pUti6ZlCcftQjfnrqkIt8TIfjuvj7N3yrTe0HucA7K/tEVGfRfDdnQ+YsiekvKdpfh2a3/9bepuCcvw==' ;;
    ffmpeg-x64) integrity='8iBwGbha0ewEF7dtWyrjXmi/V+PiR2srVLA57C0N+hsRhkk1+lA7quVW8cdemHOjp3clgICJS/r0+NToK1B3Ow==' ;;
    ffprobe-arm64) integrity='8iSW6z74+TbhRPWzeBJdFRZsQStStvuAQK3PZfd00Uw0Hg9zpIc9TZjm7ia3s5gtFhlJ4OGHWZNuAhCIc4EvmA==' ;;
    ffprobe-x64) integrity='gVl+2bQ3Inuh/1Zq3Y8iWeRIbqttat45qWqlvzEvKFUuyzGiOBFCZtc6720NUMw7wBX+kMLcAw+ya3gt/muW0Q==' ;;
  esac
  pkg="$name-darwin-$arch"
  download "https://registry.npmjs.org/@seankit/$pkg/-/$pkg-9.0.2.tgz"
  node -e "if (require('node:crypto').createHash('sha512').update(require('node:fs').readFileSync(process.argv[1])).digest('base64') !== process.argv[2]) throw Error('FFmpeg 工具包校验失败')" "$archive" "$integrity"
  tool=$(mktemp "$root/.runtime/$name.XXXXXXXX")
  tar -xOzf "$archive" "package/bin/$name" > "$tool"
  chmod 700 "$tool"
  link_tool "$name" "$tool"
  hash -r
}
can_encode() {
  ffmpeg -nostdin -v error -f lavfi -i 'color=s=32x32:r=25' -f lavfi -i 'sine=440' \
    -t 0.12 -c:v libx264 -fps_mode passthrough -c:a aac -f null -
}
if can_encode >/dev/null 2>&1; then link_tool ffmpeg "$(command -v ffmpeg)"; else static_tool ffmpeg; fi
if ffprobe -version >/dev/null 2>&1; then link_tool ffprobe "$(command -v ffprobe)"; else static_tool ffprobe; fi
hash -r
can_encode
ffmpeg -version | sed -n '1p'
ffprobe -version | sed -n '1p'

printf '%s\n' '3/4  按锁文件安装 OpenFilm 与浏览器'
npm ci --ignore-scripts --no-audit --no-fund
node -e "console.log('OpenFilm', require('./node_modules/openfilm/package.json').version)"
node node_modules/playwright-core/cli.js install chromium-headless-shell
node --input-type=module -e "import {chromium} from 'playwright-core';
  const browser=await chromium.launch({headless:true}); console.log('Chromium',browser.version()); await browser.close()"

printf '%s\n' '4/4  检查项目提交保护与本地语音选项'
if [[ -d .git && ! -L .git && -x .githooks/pre-commit ]]; then
  unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_CONFIG
  [[ "$(git rev-parse --show-toplevel)" == "$root" ]] || fail 'Git 根目录不匹配，已保留现有配置'
  hooks=$(git config --get core.hooksPath || true)
  if [[ -z "$hooks" ]]; then
    git config --local core.hooksPath .githooks
  elif [[ "$hooks" != .githooks ]]; then
    printf '%s\n' '检测到自定义 Git 钩子，已保留。提交前请另行执行 node scripts/guard.mjs。' >&2
  fi
else
  printf '%s\n' '当前目录没有独立 Git 元数据或可执行钩子，跳过 Git 配置。'
fi
if [[ "${1:-}" == --speech ]]; then node core/cli.mjs setup-speech; fi
printf '%s\n' '安装完成。运行 .runtime/bin/node core/cli.mjs doctor 检查本机可用能力。'
