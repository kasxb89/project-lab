#!/bin/zsh
set -e
TASK_DIR="${0:A:h}"
cd "$TASK_DIR"

TASK_NODE=''
if command -v node >/dev/null 2>&1; then
  TASK_NODE_CANDIDATE="$(command -v node)"
  if "$TASK_NODE_CANDIDATE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' >/dev/null 2>&1; then
    TASK_NODE="$TASK_NODE_CANDIDATE"
  fi
fi
if [[ -z "$TASK_NODE" ]]; then
  TASK_RUNTIME="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies"
  TASK_NODE="$TASK_RUNTIME/node/bin/node"
  if [[ ! -x "$TASK_NODE" ]] || ! "$TASK_NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' >/dev/null 2>&1; then
    print '未找到 Node.js。请安装 Node.js 24 或以上版本后重新打开。'
    read -r 'TASK_REPLY?按回车退出'
    exit 1
  fi
fi
export PATH="${TASK_NODE:h}:$PATH"
if /usr/bin/curl --fail --silent --max-time 2 http://127.0.0.1:5173/api/health >/dev/null 2>&1; then
  print '云枢AI已在运行：http://127.0.0.1:5173/'
  print '正在检查本地声音服务。若本窗口启动了声音服务，请保持窗口开启；Ctrl+C 仅停止本次启动的服务。'
  exec "$TASK_NODE" scripts/dev.mjs --voice-only
fi
if [[ ! -f node_modules/vite/bin/vite.js ]]; then
  print '请先在此文件夹运行 pnpm install 安装依赖。'
  read -r 'TASK_REPLY?按回车退出'
  exit 1
fi
print '云枢AI：http://127.0.0.1:5173/'
print '保持此窗口开启。声音模型已安装时会自动启动；按 Ctrl+C 后请等待服务保存并退出。'
exec "$TASK_NODE" scripts/dev.mjs
