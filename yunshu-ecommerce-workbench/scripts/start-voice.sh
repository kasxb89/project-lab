#!/bin/sh
set -eu
task_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$task_root"
if [ ! -x .venv-voice/bin/python ]; then
  printf '%s\n' 'Run sh scripts/setup-voice.sh first (Python >= 3.10).' >&2
  exit 1
fi
exec .venv-voice/bin/python voice-service/service.py
