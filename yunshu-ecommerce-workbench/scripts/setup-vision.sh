#!/bin/sh
set -eu
task_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
task_python=${VISION_PYTHON:-python3}
task_node=${VISION_NODE:-node}
cd "$task_root"
"$task_python" -c 'import sys; assert sys.version_info >= (3,12), "Python >= 3.12 required by the pinned NumPy version"'
"$task_python" -m venv .venv-vision
.venv-vision/bin/python -m pip install --no-cache-dir -r media-ai-service/vision-requirements.txt
"$task_node" scripts/setup-vision-models.mjs "$@"
"$task_node" --input-type=module -e 'import {getVisionMediaInfo} from "./server/providers/vision-media.mjs"; const info=getVisionMediaInfo(); console.log(JSON.stringify(info)); if(!info.configured)process.exit(1)'
