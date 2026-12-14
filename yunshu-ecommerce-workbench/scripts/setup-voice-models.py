"""Download only public, pinned MLX weights. No global cache or duplicate copies."""
import hashlib
import fcntl
import json
from pathlib import Path
import shutil
import subprocess
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
MODELS = [
    ("mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16", "1eccf1cb2519b5a4e8a95b5f0544f3303568164f", ROOT / ".models" / "qwen3-tts-0.6b"),
    ("mlx-community/whisper-small-mlx", "45f3915923c7a79a5a5b5a7d909d39aeb0e5630e", ROOT / ".models" / "whisper-small"),
]
WHISPER_PROCESSOR_REPO = "openai/whisper-small"
WHISPER_PROCESSOR_REVISION = "973afd24965f72e36ca33b3055d56a652f456b4d"
WHISPER_PROCESSOR_FILES = {"preprocessor_config.json", "tokenizer_config.json", "tokenizer.json", "merges.txt", "vocab.json", "normalizer.json", "generation_config.json", "added_tokens.json", "special_tokens_map.json"}


def main():
    for repository, revision, folder in MODELS:
        with urllib.request.urlopen(f"https://huggingface.co/api/models/{repository}/revision/{revision}?blobs=true", timeout=30) as response:
            manifest = json.load(response)
        files = [item for item in manifest["siblings"] if item["rfilename"] != ".gitattributes"]
        missing = sum(max(0, item["size"] - ((folder / item["rfilename"]).stat().st_size if (folder / item["rfilename"]).exists() else 0)) for item in files)
        if shutil.disk_usage(ROOT).free < missing + 2 * 1024 ** 3:
            raise RuntimeError("Model download requires enough space to preserve 2 GB free")
        for item in files:
            target = folder / item["rfilename"]
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists() or target.stat().st_size != item["size"]:
                print(f"Downloading {repository}: {item['rfilename']}", flush=True)
                partial = target.with_name(target.name + ".part")
                if target.exists() and not partial.exists():
                    target.rename(partial)
                # Resume only an incomplete file; completed files are not downloaded again.
                subprocess.run(["curl", "-fL", "--retry", "5", "--retry-delay", "2", "--silent", "--show-error", "-C", "-", f"https://huggingface.co/{repository}/resolve/{revision}/{item['rfilename']}", "-o", str(partial)], check=True)
                if partial.stat().st_size != item["size"]:
                    raise RuntimeError(f"Incomplete model file: {item['rfilename']}")
                partial.rename(target)
            if target.stat().st_size != item["size"]:
                raise RuntimeError(f"Incomplete model file: {item['rfilename']}")
            expected = item.get("lfs", {}).get("sha256")
            if expected:
                digest = hashlib.sha256()
                with target.open("rb") as source:
                    while chunk := source.read(4 * 1024 * 1024):
                        digest.update(chunk)
                if digest.hexdigest() != expected:
                    raise RuntimeError(f"Model checksum mismatch: {item['rfilename']}")
        (folder / "download-manifest.json").write_text(json.dumps({"repository": repository, "revision": revision}), "utf-8")
        print(f"Verified {repository}", flush=True)
    # The older MLX community conversion includes weights only. MLX Audio 0.5.8
    # also requires OpenAI's matching official tokenizer/feature extractor.
    with urllib.request.urlopen(f"https://huggingface.co/api/models/{WHISPER_PROCESSOR_REPO}/revision/{WHISPER_PROCESSOR_REVISION}?blobs=true", timeout=30) as response:
        processor = json.load(response)
    folder = ROOT / ".models" / "whisper-small"
    for item in processor["siblings"]:
        if item["rfilename"] not in WHISPER_PROCESSOR_FILES:
            continue
        target = folder / item["rfilename"]
        if target.exists() and target.stat().st_size == item["size"]:
            continue
        subprocess.run(["curl", "-fsSL", "--retry", "5", f"https://huggingface.co/{WHISPER_PROCESSOR_REPO}/resolve/{WHISPER_PROCESSOR_REVISION}/{item['rfilename']}", "-o", str(target)], check=True)
        if target.stat().st_size != item["size"]:
            raise RuntimeError("Incomplete Whisper tokenizer file")
    print("Verified OpenAI Whisper processor", flush=True)


if __name__ == "__main__":
    (ROOT / ".models").mkdir(parents=True, exist_ok=True)
    with (ROOT / ".models" / ".setup-voice.lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Another voice model download is already running")
        main()
