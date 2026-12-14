"""Private, single-worker speech service. No browser CORS or public media route."""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import io
import json
import logging
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("VOICE_DATA_DIR", ROOT / ".data" / "voice")).resolve()
BACKEND = os.environ.get("VOICE_BACKEND", "mlx" if platform.system() == "Darwin" else "cuda")
TTS_MODEL = os.environ.get("VOICE_MODEL", str(ROOT / ".models" / "qwen3-tts-0.6b") if BACKEND == "mlx" else "Qwen/Qwen3-TTS-12Hz-0.6B-Base")
ASR_MODEL = os.environ.get("VOICE_ASR_MODEL", str(ROOT / ".models" / "whisper-small"))
TTS_LABEL = os.environ.get("VOICE_MODEL_LABEL", "Qwen/Qwen3-TTS-12Hz-0.6B-Base")
ASR_LABEL = os.environ.get("VOICE_ASR_MODEL_LABEL", "openai/whisper-small")
MAX_AUDIO_BYTES = 20 * 1024 * 1024
MAX_BODY_BYTES = 29 * 1024 * 1024
MAX_QUEUE = int(os.environ.get("VOICE_MAX_QUEUE", "8"))
UUID_PATTERN = re.compile(r"^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")
LANGUAGES = {"auto", "chinese", "english", "japanese", "korean", "german", "french", "russian", "portuguese", "spanish", "italian"}
logger = logging.getLogger("reframe.voice")


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AudioInput(StrictModel):
    data: str = Field(min_length=4, max_length=28 * 1024 * 1024)
    mime: str = Field(max_length=80)
    name: str = Field(default="reference.wav", max_length=200)


class VoiceInput(StrictModel):
    name: str = Field(min_length=1, max_length=100)
    reference: AudioInput
    referenceText: str = Field(min_length=1, max_length=2000)
    language: str = Field(default="Chinese", max_length=30)
    authorizationConfirmed: bool


class SpeechInput(StrictModel):
    voiceId: str
    text: str = Field(min_length=1, max_length=1000)
    language: str = Field(default="Chinese", max_length=30)


class TranscriptionInput(StrictModel):
    audio: AudioInput
    language: str | None = Field(default="zh", max_length=10)


def language(value: str) -> str:
    normalized = value.strip().lower()
    if normalized not in LANGUAGES:
        raise HTTPException(400, {"code": "INVALID_INPUT", "message": "不支持此语音语言"})
    return normalized


def voice_path(voice_id: str) -> Path:
    if not isinstance(voice_id, str) or not UUID_PATTERN.fullmatch(voice_id):
        raise HTTPException(400, {"code": "INVALID_INPUT", "message": "音色 ID 无效"})
    return DATA / "voices" / voice_id


def public_voice(metadata: dict) -> dict:
    return {key: value for key, value in metadata.items() if key not in {"referenceText", "referenceSha256"}}


def get_voice(voice_id: str) -> dict:
    try:
        return json.loads((voice_path(voice_id) / "voice.json").read_text("utf-8"))
    except (OSError, ValueError):
        raise HTTPException(404, {"code": "VOICE_NOT_FOUND", "message": "本地音色不存在，请重新创建"})


def ffmpeg() -> str:
    configured = os.environ.get("VOICE_FFMPEG_PATH") or os.environ.get("FFMPEG_PATH")
    if configured:
        return configured
    for candidate in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/Applications/乐一 AI.app/Contents/Resources/ffmpeg/ffmpeg"):
        if Path(candidate).is_file():
            return candidate
    found = shutil.which("ffmpeg")
    if not found:
        raise HTTPException(503, {"code": "DEPENDENCY_MISSING", "message": "声音服务需要 FFmpeg"})
    return found


def normalize_audio(audio: AudioInput, *, maximum_seconds: float, minimum_seconds: float = 0.1, target_sample_rate: int = 24000) -> tuple[bytes, float]:
    import numpy as np
    import soundfile as sf

    accepted = {"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3", "audio/mp4", "audio/x-m4a", "audio/webm", "video/webm", "video/mp4", "audio/ogg", "audio/flac"}
    if audio.mime.lower().split(";")[0].strip() not in accepted:
        raise HTTPException(400, {"code": "INVALID_INPUT", "message": "参考录音需为 WAV、MP3、M4A、WebM、OGG 或 FLAC"})
    try:
        encoded = base64.b64decode(audio.data, validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(400, {"code": "INVALID_INPUT", "message": "参考录音编码无效"})
    if not encoded or len(encoded) > MAX_AUDIO_BYTES:
        raise HTTPException(413, {"code": "INPUT_TOO_LARGE", "message": "参考录音不能超过 20 MB"})
    with tempfile.TemporaryDirectory(prefix="audio-", dir=DATA / "tmp") as tmp:
        source = Path(tmp) / "input"
        target = Path(tmp) / "reference.wav"
        source.write_bytes(encoded)
        try:
            subprocess.run([ffmpeg(), "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", str(source), "-vn", "-t", str(maximum_seconds + 1), "-ac", "1", "-ar", str(target_sample_rate), "-c:a", "pcm_s16le", str(target)], check=True, timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            samples, sample_rate = sf.read(str(target), dtype="float32")
        except (subprocess.SubprocessError, OSError, RuntimeError):
            raise HTTPException(400, {"code": "INVALID_AUDIO", "message": "录音无法解码或没有有效音轨"})
        duration = len(samples) / sample_rate
        if not minimum_seconds <= duration <= maximum_seconds + 0.005:
            raise HTTPException(400, {"code": "INVALID_DURATION", "message": f"录音实际时长需为 {minimum_seconds:g}–{maximum_seconds:g} 秒"})
        if not np.all(np.isfinite(samples)) or float(np.sqrt(np.mean(samples ** 2))) < 0.00001:
            raise HTTPException(400, {"code": "SILENT_AUDIO", "message": "录音没有可辨认的声音，请重新录制"})
        return target.read_bytes(), duration


def cpu_asr_threads() -> int:
    value = os.environ.get("VOICE_ASR_CPU_THREADS", "2").strip()
    if not re.fullmatch(r"[1-8]", value):
        raise RuntimeError("VOICE_ASR_CPU_THREADS must be an integer from 1 to 8")
    return int(value)


def cpu_asr_installed(value: str) -> bool:
    if not value.startswith(("/", ".")):
        return False
    folder = Path(value)
    try:
        configuration = json.loads((folder / "config.json").read_text("utf-8"))
        return isinstance(configuration, dict) and all(
            (folder / name).is_file() and (folder / name).stat().st_size > 0
            for name in ("model.bin", "tokenizer.json", "vocabulary.txt")
        )
    except (OSError, ValueError, TypeError):
        return False


class Engine:
    def __init__(self):
        self.tts = None
        self.asr = None
        self.prompt_cache: dict = {}
        self.tts_error = None
        self.asr_error = None
        self.pending = 0
        self.cpu_threads = cpu_asr_threads() if BACKEND == "cpu" else None
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="voice-inference")
        self.lock = asyncio.Lock()

    def status(self) -> dict:
        def installed(value: str) -> bool:
            if not value.startswith(("/", ".")):
                return False  # Remote identifiers are not evidence of a local download.
            folder = Path(value)
            if not (folder / "config.json").is_file():
                return False
            try:
                configuration = json.loads((folder / "config.json").read_text("utf-8"))
                if configuration.get("model_type") == "qwen3_tts" and not installed(str(folder / "speech_tokenizer")):
                    return False
            except (OSError, ValueError, TypeError, AttributeError):
                return False
            index = folder / "model.safetensors.index.json"
            if index.is_file():
                try:
                    shards = set(json.loads(index.read_text("utf-8"))["weight_map"].values())
                    return bool(shards) and all(
                        isinstance(name, str) and (folder / name).resolve().is_relative_to(folder.resolve())
                        and (folder / name).is_file() and (folder / name).stat().st_size > 0
                        for name in shards
                    )
                except (OSError, ValueError, KeyError, TypeError):
                    return False
            return any((folder / name).is_file() and (folder / name).stat().st_size > 0 for name in ("model.safetensors", "weights.npz"))
        return {
            "status": "ok", "provider": "qwen-local", "backend": BACKEND,
            "tts": {"model": TTS_LABEL, "installed": BACKEND != "cpu" and installed(TTS_MODEL), "loaded": self.tts is not None, "error": self.tts_error, "supported": BACKEND in {"mlx", "cuda"}},
            "asr": {"model": ASR_LABEL, "installed": cpu_asr_installed(ASR_MODEL) if BACKEND == "cpu" else installed(ASR_MODEL), "loaded": self.asr is not None, "error": self.asr_error, "supported": BACKEND in {"mlx", "cpu"}},
            "activeOrQueued": self.pending, "limits": {"concurrency": 1, "maxQueue": MAX_QUEUE, "maxAudioBytes": MAX_AUDIO_BYTES, "cloneMinSeconds": 3, "cloneMaxSeconds": 30, "transcriptionMaxSeconds": 120, "maxTextCharacters": 1000},
        }

    async def run(self, function, *args):
        async with self.lock:
            if self.pending >= MAX_QUEUE + 1:
                raise HTTPException(429, {"code": "BUSY", "message": "声音服务队列已满，请稍后重试"})
            self.pending += 1
        future = asyncio.get_running_loop().run_in_executor(self.executor, function, *args)
        # Keep capacity reserved while a disconnected client's GPU work finishes.
        future.add_done_callback(lambda _: setattr(self, "pending", max(0, self.pending - 1)))
        try:
            return await asyncio.shield(future)
        except HTTPException:
            raise
        except Exception as error:
            logger.error("Inference failed: %s", type(error).__name__)
            raise HTTPException(503, {"code": "INFERENCE_FAILED", "message": "本地模型推理失败，请查看声音服务日志并检查模型依赖"})

    def load_tts(self):
        if BACKEND == "cpu":
            raise HTTPException(503, {"code": "TTS_NOT_CONFIGURED", "message": "CPU 转写服务未配置语音合成模型"})
        if self.tts is not None:
            return self.tts
        if BACKEND == "mlx" and not self.status()["tts"]["installed"]:
            raise HTTPException(503, {"code": "MODEL_NOT_INSTALLED", "message": "本地语音模型及声音 tokenizer 权重尚未完整安装，请等待下载校验完成"})
        try:
            if BACKEND == "mlx":
                from mlx_audio.tts.utils import load_model
                self.tts = load_model(TTS_MODEL)
            elif BACKEND == "cuda":
                import torch
                from qwen_tts import Qwen3TTSModel
                if not torch.cuda.is_available():
                    raise RuntimeError("CUDA is unavailable")
                self.tts = Qwen3TTSModel.from_pretrained(TTS_MODEL, device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa")
            else:
                raise RuntimeError("Unsupported backend")
            self.tts_error = None
            return self.tts
        except Exception as error:
            self.tts_error = type(error).__name__
            logger.error("TTS load failed: %s", type(error).__name__)
            raise

    def create_voice(self, payload: VoiceInput) -> dict:
        if not payload.authorizationConfirmed:
            raise HTTPException(400, {"code": "AUTHORIZATION_REQUIRED", "message": "请确认你有权使用这段录音创建音色"})
        # ASR-only CPU workers must not create a misleading ready clone profile.
        # No reference audio is decoded or persisted when synthesis is unsupported.
        if BACKEND not in {"mlx", "cuda"}:
            raise HTTPException(503, {"code": "VOICE_CLONING_UNAVAILABLE", "message": "当前本地服务只支持语音转写，请使用已配置的云端系统音色"})
        lang = language(payload.language)
        name, transcript = payload.name.strip(), payload.referenceText.strip()
        if not name or not transcript:
            raise HTTPException(400, {"code": "INVALID_INPUT", "message": "音色名称和参考录音逐字稿不能为空"})
        audio, duration = normalize_audio(payload.reference, maximum_seconds=30, minimum_seconds=3)
        voice_id = str(uuid.uuid4())
        path = voice_path(voice_id)
        path.mkdir(mode=0o700)
        metadata = {"id": voice_id, "name": name, "provider": "qwen-local", "model": TTS_LABEL, "language": lang, "referenceDuration": round(duration, 4), "referenceText": transcript, "referenceSha256": hashlib.sha256(audio).hexdigest(), "authorizationConfirmed": True, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "status": "ready", "method": "reference-audio-and-transcript"}
        try:
            (path / "reference.wav").write_bytes(audio)
            (path / "reference.wav").chmod(0o600)
            (path / "voice.json").write_text(json.dumps(metadata, ensure_ascii=False), "utf-8")
            (path / "voice.json").chmod(0o600)
        except Exception:
            shutil.rmtree(path, ignore_errors=True)
            raise
        return public_voice(metadata)

    def generate(self, payload: SpeechInput) -> dict:
        import numpy as np
        import soundfile as sf

        started = time.perf_counter()
        metadata = get_voice(payload.voiceId)
        lang = language(payload.language)
        text = payload.text.strip()
        if not text:
            raise HTTPException(400, {"code": "INVALID_INPUT", "message": "口播文案不能为空"})
        model = self.load_tts()
        path = voice_path(payload.voiceId) / "reference.wav"
        if BACKEND == "mlx":
            import mlx.core as mx
            results = list(model.generate(text=text, ref_audio=str(path), ref_text=metadata["referenceText"], lang_code=lang, max_tokens=2048, verbose=False))
            if not results:
                raise RuntimeError("Empty generated audio")
            sample_rate = results[0].sample_rate
            samples = np.concatenate([np.asarray(result.audio, dtype=np.float32).reshape(-1) for result in results])
            peak_memory = float(mx.get_peak_memory()) / (1024 * 1024)
            # Model caches reference codes in RAM; cap reuse cache without retaining every customer.
            cache = getattr(model, "_icl_cache", None)
            if isinstance(cache, dict) and len(cache) > 8:
                cache.clear()
            mx.clear_cache()
        else:
            import torch
            if payload.voiceId not in self.prompt_cache:
                if len(self.prompt_cache) >= 8:
                    self.prompt_cache.pop(next(iter(self.prompt_cache)))
                self.prompt_cache[payload.voiceId] = model.create_voice_clone_prompt(ref_audio=str(path), ref_text=metadata["referenceText"], x_vector_only_mode=False)
            audio, sample_rate = model.generate_voice_clone(text=text, language=lang.capitalize(), voice_clone_prompt=self.prompt_cache[payload.voiceId], max_new_tokens=2048)
            samples = np.asarray(audio[0], dtype=np.float32).reshape(-1)
            peak_memory = float(torch.cuda.max_memory_allocated()) / (1024 * 1024)
        if not len(samples) or not np.all(np.isfinite(samples)):
            raise RuntimeError("Invalid generated audio")
        duration = len(samples) / sample_rate
        if duration > 180:
            raise RuntimeError("Generated audio exceeds duration limit")
        target = io.BytesIO()
        sf.write(target, samples, sample_rate, format="WAV", subtype="PCM_16")
        data = target.getvalue()
        output_id = str(uuid.uuid4())
        (DATA / "outputs" / f"{output_id}.wav").write_bytes(data)
        (DATA / "outputs" / f"{output_id}.wav").chmod(0o600)
        metrics = {"elapsedSeconds": round(time.perf_counter() - started, 3), "peakMemoryMB": round(peak_memory, 1)}
        result = {"id": output_id, "voiceId": payload.voiceId, "provider": "qwen-local", "model": TTS_LABEL, "mime": "audio/wav", "sampleRate": sample_rate, "duration": round(duration, 4), "metrics": metrics}
        (DATA / "outputs" / f"{output_id}.json").write_text(json.dumps({**result, "text": text}, ensure_ascii=False), "utf-8")
        return {**result, "audio": {"data": base64.b64encode(data).decode("ascii"), "mime": "audio/wav"}}

    def transcribe(self, payload: TranscriptionInput) -> dict:
        import numpy as np
        import soundfile as sf
        if BACKEND not in {"mlx", "cpu"}:
            raise HTTPException(503, {"code": "ASR_NOT_CONFIGURED", "message": "当前声音后端没有配置本地转写模型"})
        if payload.language is not None and payload.language not in {"zh", "en", "ja", "ko", "de", "fr", "ru", "pt", "es", "it"}:
            raise HTTPException(400, {"code": "INVALID_INPUT", "message": "转写语言无效"})
        audio, duration = normalize_audio(payload.audio, maximum_seconds=120, target_sample_rate=16000 if BACKEND == "cpu" else 24000)
        waveform, waveform_rate = sf.read(io.BytesIO(audio), dtype="float32")
        silence_threshold = max(float(np.sqrt(np.mean(waveform ** 2))) * 0.01, 0.0000001)
        if self.asr is None:
            try:
                if BACKEND == "cpu":
                    if not cpu_asr_installed(ASR_MODEL):
                        raise HTTPException(503, {"code": "ASR_NOT_CONFIGURED", "message": "本地 CPU 转写模型文件尚未完整安装"})
                    import ctranslate2
                    from faster_whisper import WhisperModel
                    if "int8" not in ctranslate2.get_supported_compute_types("cpu"):
                        raise RuntimeError("CPU int8 inference is unavailable")
                    self.asr = WhisperModel(ASR_MODEL, device="cpu", compute_type="int8", cpu_threads=self.cpu_threads, num_workers=1, local_files_only=True)
                else:
                    from mlx_audio.stt.utils import load_model
                    self.asr = load_model(ASR_MODEL)
                self.asr_error = None
            except Exception as error:
                self.asr_error = type(error).__name__
                raise
        if BACKEND == "cpu":
            # NumPy input is interpreted as 16 kHz by faster-whisper. Keep the
            # original duration and consume its lazy segments inside this worker.
            source_segments, information = self.asr.transcribe(waveform, language=payload.language, beam_size=1, best_of=1, temperature=0.0, condition_on_previous_text=False, word_timestamps=False, vad_filter=False, log_progress=False)
            detected = information.language
        else:
            with tempfile.NamedTemporaryFile(suffix=".wav", dir=DATA / "tmp") as reference:
                reference.write(audio)
                reference.flush()
                # None disables progress and transcript printing, including when
                # the background launcher's original terminal has closed.
                result = self.asr.generate(reference.name, language=payload.language, return_timestamps=True, word_timestamps=False, verbose=None, temperature=0.0, condition_on_previous_text=False)
            source_segments = result.segments if hasattr(result, "segments") else result.get("segments", [])
            detected = result.language if hasattr(result, "language") else result.get("language", payload.language)
        previous_end = 0.0
        segments = []
        for segment in source_segments:
            value = segment if isinstance(segment, dict) else vars(segment)
            start = max(previous_end, float(value.get("start", 0)))
            end = min(duration, float(value.get("end", 0)))
            text = str(value.get("text", "")).strip()
            window = waveform[int(start * waveform_rate):int(end * waveform_rate)]
            if not len(window) or float(np.sqrt(np.mean(window ** 2))) < silence_threshold:
                continue
            # Whisper can hallucinate a full sentence in a sub-second final
            # silence window. Discard unphysical CJK speaking rates and explicit
            # low-confidence/no-speech segments; do not invent replacement text.
            cjk_count = len(re.findall(r"[\u3400-\u9fff]", text))
            if float(value.get("no_speech_prob", 0)) > 0.8 or float(value.get("avg_logprob", 0)) < -1.0:
                continue
            if end > start and cjk_count >= 6 and cjk_count / (end - start) > 20:
                continue
            if text and end > start:
                segments.append({"start": round(start, 4), "end": round(end, 4), "text": text})
                previous_end = end
        return {"text": ("" if detected == "zh" else " ").join(segment["text"] for segment in segments), "language": detected, "segments": segments, "duration": round(duration, 4), "provider": "whisper-local", "model": ASR_LABEL}


engine = Engine()
SERVICE_TOKEN = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global SERVICE_TOKEN
    for directory in (DATA, DATA / "voices", DATA / "outputs", DATA / "tmp"):
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    token_file = Path(os.environ.get("VOICE_SERVICE_TOKEN_FILE", DATA / "service-token"))
    configured = os.environ.get("VOICE_SERVICE_TOKEN", "").strip()
    if configured:
        SERVICE_TOKEN = configured
    else:
        if not token_file.exists():
            descriptor = os.open(token_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "w") as target:
                target.write(secrets.token_urlsafe(32))
        SERVICE_TOKEN = token_file.read_text("utf-8").strip()
    if not SERVICE_TOKEN or len(SERVICE_TOKEN) < 24:
        raise RuntimeError("VOICE_SERVICE_TOKEN must contain at least 24 characters")
    logger.info("Private voice service ready (%s, one inference worker)", BACKEND)
    yield
    engine.executor.shutdown(wait=False, cancel_futures=True)


app = FastAPI(title="云枢AI声音服务", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def private_request(request: Request, call_next):
    authorization = request.headers.get("authorization", "")
    if not SERVICE_TOKEN or not secrets.compare_digest(authorization, f"Bearer {SERVICE_TOKEN}"):
        return JSONResponse({"error": {"code": "UNAUTHORIZED", "message": "声音服务需要内部授权"}}, status_code=401)
    declared = request.headers.get("content-length")
    if declared and (not declared.isdigit() or int(declared) > MAX_BODY_BYTES):
        return JSONResponse({"error": {"code": "INPUT_TOO_LARGE", "message": "声音请求过大"}}, status_code=413)
    if request.method == "POST":
        # Enforce the bound even for chunked HTTP requests.
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > MAX_BODY_BYTES:
                return JSONResponse({"error": {"code": "INPUT_TOO_LARGE", "message": "声音请求过大"}}, status_code=413)
        request._body = bytes(body)
    return await call_next(request)


@app.exception_handler(HTTPException)
async def expected_error(request: Request, error: HTTPException):
    detail = error.detail if isinstance(error.detail, dict) else {"code": "REQUEST_FAILED", "message": str(error.detail)}
    return JSONResponse({"error": detail}, status_code=error.status_code)


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, error: RequestValidationError):
    # FastAPI defaults echo invalid input, which can contain large private audio.
    return JSONResponse({"error": {"code": "INVALID_INPUT", "message": "声音请求字段或长度无效"}}, status_code=400)


@app.get("/health")
async def health():
    return engine.status()


@app.post("/v1/voices")
async def create_voice(payload: VoiceInput):
    return await engine.run(engine.create_voice, payload)


@app.get("/v1/voices/{voice_id}")
async def read_voice(voice_id: str):
    return public_voice(get_voice(voice_id))


@app.delete("/v1/voices/{voice_id}")
async def delete_voice(voice_id: str):
    def remove():
        get_voice(voice_id)
        shutil.rmtree(voice_path(voice_id))
        engine.prompt_cache.pop(voice_id, None)
        cache = getattr(engine.tts, "_icl_cache", None)
        if isinstance(cache, dict):
            cache.clear()
        return {"deleted": True, "id": voice_id}
    return await engine.run(remove)


@app.post("/v1/speech")
async def speech(payload: SpeechInput):
    return await engine.run(engine.generate, payload)


@app.post("/v1/transcriptions")
async def transcriptions(payload: TranscriptionInput):
    return await engine.run(engine.transcribe, payload)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=os.environ.get("VOICE_HOST", "127.0.0.1"), port=int(os.environ.get("VOICE_PORT", "4191")), workers=1, log_level="info", access_log=False)
