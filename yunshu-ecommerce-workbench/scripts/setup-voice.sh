#!/bin/sh
set -eu
task_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
task_python=${VOICE_PYTHON:-python3}
cd "$task_root"
"$task_python" -c 'import sys; assert sys.version_info >= (3,10), "Python >= 3.10 required"'
"$task_python" -m venv .venv-voice
task_backend=${VOICE_BACKEND:-$("$task_python" -c 'import platform; print("mlx" if platform.system() == "Darwin" else "cuda")')}
if [ "$task_backend" = mlx ]; then
  .venv-voice/bin/python -m pip install --no-cache-dir -r voice-service/requirements-mac.txt
  .venv-voice/bin/python scripts/setup-voice-models.py
elif [ "$task_backend" = cuda ]; then
  .venv-voice/bin/python -m pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cu128
  .venv-voice/bin/python -m pip install --no-cache-dir -r voice-service/requirements-cuda.txt
  .venv-voice/bin/python -c 'import torch; assert torch.cuda.is_available(), "CUDA GPU unavailable"'
  .venv-voice/bin/python -c 'from huggingface_hub import snapshot_download; snapshot_download("Qwen/Qwen3-TTS-12Hz-0.6B-Base",local_dir=".models/qwen3-tts-cuda",max_workers=2)'
  printf '%s\n' 'CUDA model saved to .models/qwen3-tts-cuda; set VOICE_MODEL to that absolute path.'
else
  printf '%s\n' 'VOICE_BACKEND must be mlx or cuda' >&2
  exit 1
fi
printf '%s\n' 'Dependencies and model files ready. Start with: sh scripts/start-voice.sh'
