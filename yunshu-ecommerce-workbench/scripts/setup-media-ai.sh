#!/bin/sh
set -eu
task_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
task_python=${MEDIA_AI_PYTHON:-python3}
task_node=${MEDIA_AI_NODE:-node}
cd "$task_root"
"$task_python" -c 'import sys; assert sys.version_info >= (3,11), "Python >= 3.11 required"'
"$task_python" -m venv .venv-media
.venv-media/bin/python -m pip install --no-cache-dir -r media-ai-service/requirements.txt
"$task_node" scripts/setup-media-models.mjs
.venv-media/bin/python media-ai-service/worker.py --health --model-dir "$task_root/.models/media-ai"
