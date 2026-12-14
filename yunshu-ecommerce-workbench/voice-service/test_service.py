"""Audio boundaries and controlled CPU adapter contracts, not real CPU ASR."""
import base64
import io
import json
from pathlib import Path
import tempfile
import unittest
import sys
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import soundfile as sf
from fastapi import HTTPException
import service


def audio_input(waveform):
    target = io.BytesIO()
    sf.write(target, waveform, 24000, format="WAV", subtype="PCM_16")
    return service.AudioInput(data=base64.b64encode(target.getvalue()).decode("ascii"), mime="audio/wav", name="test.wav")


class AudioBoundaries(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="reframe-voice-test-")
        self.original_data = service.DATA
        self.original_backend = service.BACKEND
        service.BACKEND = "mlx"
        service.DATA = Path(self.directory.name)
        (service.DATA / "tmp").mkdir()
        (service.DATA / "voices").mkdir()

    def tearDown(self):
        service.DATA = self.original_data
        service.BACKEND = self.original_backend
        self.directory.cleanup()

    def test_actual_duration_not_claimed_duration_controls_clone_limit(self):
        waveform = np.sin(np.arange(48000) * 0.08).astype(np.float32) * 0.2
        with self.assertRaises(HTTPException) as raised:
            service.normalize_audio(audio_input(waveform), maximum_seconds=30, minimum_seconds=3)
        self.assertEqual(raised.exception.detail["code"], "INVALID_DURATION")

    def test_health_requires_all_indexed_weights_not_only_the_downloaded_index(self):
        folder = service.DATA / "model"
        folder.mkdir()
        (folder / "config.json").write_text("{}")
        (folder / "model.safetensors.index.json").write_text(json.dumps({"weight_map": {"a": "part-1.safetensors", "b": "part-2.safetensors"}}))
        original = service.TTS_MODEL
        service.TTS_MODEL = str(folder)
        try:
            engine = service.Engine()
            self.assertFalse(engine.status()["tts"]["installed"])
            (folder / "part-1.safetensors").write_bytes(b"fixture")
            (folder / "part-2.safetensors.part").write_bytes(b"incomplete download")
            self.assertFalse(engine.status()["tts"]["installed"])
            (folder / "part-2.safetensors").write_bytes(b"fixture")
            self.assertTrue(engine.status()["tts"]["installed"])
            (folder / "config.json").write_text(json.dumps({"model_type": "qwen3_tts"}))
            self.assertFalse(engine.status()["tts"]["installed"])
            with patch.object(service, "BACKEND", "mlx"), self.assertRaises(HTTPException) as raised:
                engine.load_tts()
            self.assertEqual(raised.exception.detail["code"], "MODEL_NOT_INSTALLED")
            tokenizer = folder / "speech_tokenizer"
            tokenizer.mkdir()
            (tokenizer / "config.json").write_text("{}")
            (tokenizer / "model.safetensors.part").write_bytes(b"incomplete download")
            self.assertFalse(engine.status()["tts"]["installed"])
            (tokenizer / "model.safetensors").write_bytes(b"fixture")
            self.assertTrue(engine.status()["tts"]["installed"])
            self.assertIsNone(engine.tts)
        finally:
            service.TTS_MODEL = original

    def test_silent_reference_does_not_create_a_voice(self):
        payload = service.VoiceInput(name="silent", reference=audio_input(np.zeros(96000)), referenceText="不存在的声音", authorizationConfirmed=True)
        with self.assertRaises(HTTPException) as raised:
            service.Engine().create_voice(payload)
        self.assertEqual(raised.exception.detail["code"], "SILENT_AUDIO")
        self.assertEqual(list((service.DATA / "voices").iterdir()), [])

    def test_normalized_waveform_and_public_voice_keep_private_prompt_hidden(self):
        waveform = np.sin(np.arange(96000) * 0.08).astype(np.float32) * 0.2
        payload = service.VoiceInput(name="test", reference=audio_input(waveform), referenceText="参考录音文字", authorizationConfirmed=True)
        voice = service.Engine().create_voice(payload)
        self.assertAlmostEqual(voice["referenceDuration"], 4)
        self.assertNotIn("referenceText", voice)
        self.assertNotIn("referenceSha256", voice)
        self.assertEqual(service.get_voice(voice["id"])["referenceText"], "参考录音文字")
        samples, rate = sf.read(str(service.voice_path(voice["id"]) / "reference.wav"))
        self.assertEqual(rate, 24000)
        self.assertEqual(len(samples), 96000)

    def test_whisper_tail_hallucination_is_rejected_when_waveform_is_silent(self):
        waveform = np.sin(np.arange(96000) * 0.08).astype(np.float32) * 0.2
        waveform[84000:] = 0
        engine = service.Engine()
        engine.asr = SimpleNamespace(generate=lambda *_args, **_kwargs: SimpleNamespace(language="zh", segments=[
            {"start": 0, "end": 3.5, "text": "这是实际录音的正文"},
            {"start": 3.5, "end": 4, "text": "订阅我的频道"},
        ]))
        result = engine.transcribe(service.TranscriptionInput(audio=audio_input(waveform), language="zh"))
        self.assertEqual(result["text"], "这是实际录音的正文")
        self.assertEqual(result["segments"], [{"start": 0, "end": 3.5, "text": "这是实际录音的正文"}])

    def test_whisper_transcription_does_not_write_to_detached_stderr(self):
        import tqdm

        class DetachedStderr(io.StringIO):
            writes = 0

            def write(self, text):
                self.writes += 1
                raise BrokenPipeError("fixture terminal disconnected")

        def generate(_audio, *, verbose=None, **_kwargs):
            # This is the installed Whisper API contract: False displays a
            # progress bar; None disables both progress and transcription text.
            with tqdm.tqdm(total=1, disable=verbose is not False, file=sys.stderr) as progress:
                progress.update(1)
            return SimpleNamespace(language="en", segments=[{"start": 0, "end": 2, "text": "Local fixture"}])

        waveform = np.sin(np.arange(48000) * 0.08).astype(np.float32) * 0.2
        engine = service.Engine()
        engine.asr = SimpleNamespace(generate=generate)
        terminal = DetachedStderr()
        with patch.object(service, "BACKEND", "mlx"), patch.object(sys, "stderr", terminal):
            result = engine.transcribe(service.TranscriptionInput(audio=audio_input(waveform), language="en"))
        self.assertEqual(result["text"], "Local fixture")
        self.assertEqual(len(result["segments"]), 1)
        self.assertEqual(terminal.writes, 0)

    def test_cpu_health_requires_ct2_files_and_never_advertises_tts(self):
        folder = service.DATA / "cpu-model"
        folder.mkdir()
        (folder / "config.json").write_text("{}")
        (folder / "weights.npz").write_bytes(b"mlx-format-is-not-ct2")
        with patch.object(service, "BACKEND", "cpu"), patch.object(service, "ASR_MODEL", str(folder)):
            engine = service.Engine()
            self.assertTrue(engine.status()["asr"]["supported"])
            self.assertFalse(engine.status()["asr"]["installed"])
            (folder / "model.bin.part").write_bytes(b"incomplete")
            for name in ("tokenizer.json", "vocabulary.txt"):
                (folder / name).write_bytes(b"synthetic")
            self.assertFalse(engine.status()["asr"]["installed"])
            (folder / "model.bin.part").rename(folder / "model.bin")
            self.assertTrue(engine.status()["asr"]["installed"])
            self.assertFalse(engine.status()["tts"]["installed"])
            self.assertFalse(engine.status()["tts"]["supported"])
            with self.assertRaises(HTTPException) as raised:
                engine.load_tts()
            self.assertEqual(raised.exception.detail["code"], "TTS_NOT_CONFIGURED")
            (folder / "model.bin").write_bytes(b"")
            self.assertFalse(engine.status()["asr"]["installed"])
            (folder / "config.json").write_text("not-json")
            self.assertFalse(engine.status()["asr"]["installed"])
            self.assertFalse(service.cpu_asr_installed("Systran/faster-whisper-small"))

    def test_cpu_transcription_resamples_to_16khz_consumes_generator_and_keeps_source_duration(self):
        waveform = np.sin(np.arange(96000) * 0.08).astype(np.float32) * 0.2
        waveform[84000:] = 0
        consumed = []

        def transcribe(samples, **settings):
            self.assertEqual(samples.dtype, np.float32)
            self.assertEqual(samples.shape, (64000,))
            self.assertEqual(settings["language"], "zh")
            self.assertEqual(settings["beam_size"], 1)
            self.assertEqual(settings["temperature"], 0.0)
            for option in ("log_progress", "vad_filter", "word_timestamps", "condition_on_previous_text"):
                self.assertFalse(settings[option])
            self.assertNotIn("verbose", settings)
            self.assertNotIn("return_timestamps", settings)

            def segments():
                for segment in [
                    SimpleNamespace(start=0, end=2, text="这是合成接口测试"),
                    SimpleNamespace(start=2, end=2.1, text="过快的异常中文文字"),
                    SimpleNamespace(start=2.1, end=2.6, text="无对白", no_speech_prob=.9),
                    SimpleNamespace(start=2.6, end=3.5, text="低置信度", avg_logprob=-2),
                    SimpleNamespace(start=3.5, end=4, text="静音尾部不应出现"),
                ]:
                    consumed.append(segment)
                    yield segment
            return segments(), SimpleNamespace(language="zh", duration=99, duration_after_vad=.1)

        with patch.object(service, "BACKEND", "cpu"):
            engine = service.Engine()
            engine.asr = SimpleNamespace(transcribe=transcribe)
            result = engine.transcribe(service.TranscriptionInput(audio=audio_input(waveform), language="zh"))
        self.assertEqual(len(consumed), 5)
        self.assertEqual(result["duration"], 4)
        self.assertEqual(result["provider"], "whisper-local")
        self.assertEqual(result["model"], service.ASR_LABEL)
        self.assertEqual(result["text"], "这是合成接口测试")
        self.assertEqual(result["segments"], [{"start": 0, "end": 2, "text": "这是合成接口测试"}])

    def test_cpu_loader_is_offline_int8_one_worker_and_does_not_fall_back_to_float32(self):
        folder = service.DATA / "cpu-model"
        folder.mkdir()
        for name in ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt"):
            (folder / name).write_text("{}")
        calls = []

        def model(path, **settings):
            calls.append((path, settings))
            return SimpleNamespace(transcribe=lambda samples, **options: (iter([SimpleNamespace(start=0, end=2, text="Synthetic fixture")]), SimpleNamespace(language="en")))

        modules = {"faster_whisper": SimpleNamespace(WhisperModel=model), "ctranslate2": SimpleNamespace(get_supported_compute_types=lambda device: {"int8", "float32"})}
        waveform = np.sin(np.arange(48000) * 0.08).astype(np.float32) * 0.2
        payload = service.TranscriptionInput(audio=audio_input(waveform), language=None)
        with patch.object(service, "BACKEND", "cpu"), patch.object(service, "ASR_MODEL", str(folder)), patch.dict(sys.modules, modules), patch.dict(service.os.environ, {"VOICE_ASR_CPU_THREADS": "2"}):
            engine = service.Engine()
            self.assertEqual(engine.transcribe(payload)["language"], "en")
            engine.transcribe(payload)
            self.assertEqual(calls, [(str(folder), {"device": "cpu", "compute_type": "int8", "cpu_threads": 2, "num_workers": 1, "local_files_only": True})])
            modules["ctranslate2"].get_supported_compute_types = lambda device: {"float32"}
            engine = service.Engine()
            with self.assertRaisesRegex(RuntimeError, "CPU int8"):
                engine.transcribe(payload)
            self.assertEqual(len(calls), 1)
            self.assertIsNone(engine.asr)
            self.assertEqual(engine.asr_error, "RuntimeError")
            with patch.object(service, "ASR_MODEL", str(folder / "missing")), self.assertRaises(HTTPException) as raised:
                engine.transcribe(payload)
            self.assertEqual(raised.exception.detail["code"], "ASR_NOT_CONFIGURED")

    def test_cpu_thread_configuration_is_bounded_without_echoing_invalid_values(self):
        for value in ("1", "2", "8"):
            with patch.dict(service.os.environ, {"VOICE_ASR_CPU_THREADS": value}):
                self.assertEqual(service.cpu_asr_threads(), int(value))
        for value in ("0", "9", "2.5", "-1", "private-invalid-value"):
            with patch.dict(service.os.environ, {"VOICE_ASR_CPU_THREADS": value}), self.assertRaises(RuntimeError) as raised:
                service.cpu_asr_threads()
            self.assertNotIn("private-invalid-value", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
