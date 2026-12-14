#!/usr/bin/env python3
"""Offline CPU ONNX super-resolution and masked image/video inpainting.

One bounded job per process. Video frames flow through pipes and never accumulate
on disk. FFmpeg only decodes/encodes/muxes; neural pixels come from ONNX models.
"""
import argparse
from copy import deepcopy
import hashlib
import json
import math
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps, ImageFilter, ImageEnhance

MODELS = {
    "quality": ("realesr-general-x4v3.onnx", "a946f7a9397021b9b6b7e71df3d2821b04cc09ff244423b7ca79cb191ce4a00e", "Real-ESRGAN General x4v3", "BSD-3-Clause"),
    "erase": ("lama-fp32.onnx", "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6", "LaMa FP32", "Apache-2.0"),
}
CHILDREN = []
QUALITY_PROFILES = {
    "AIGC": {"denoiseBlend": 0.12, "sharpenPercent": 45, "contrast": 1.0, "saturation": 1.0},
    "短剧": {"denoiseBlend": 0.18, "sharpenPercent": 55, "contrast": 1.03, "saturation": 1.02},
    "UGC": {"denoiseBlend": 0.30, "sharpenPercent": 70, "contrast": 1.0, "saturation": 1.0},
    "老电影": {"denoiseBlend": 0.48, "sharpenPercent": 40, "contrast": 1.05, "saturation": 0.97},
}


def emit(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


def stop(_signum=None, _frame=None):
    for process in CHILDREN:
        if process.poll() is None:
            process.terminate()
    raise KeyboardInterrupt()


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)


def verified_model(model_dir, operation):
    name, expected, _, _ = MODELS[operation]
    path = Path(model_dir) / name
    if not path.is_file() or path.is_symlink():
        raise ValueError("MODEL_NOT_READY")
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        raise ValueError("MODEL_INTEGRITY_FAILED")
    return str(path)


def session(model_dir, operation, threads):
    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    if operation == "erase":
        # LaMa's dynamic batch is always one for this frame-by-frame worker.
        options.add_free_dimension_override_by_name("batch", 1)
    return ort.InferenceSession(verified_model(model_dir, operation), sess_options=options, providers=["CPUExecutionProvider"])


class TimedModel:
    def __init__(self, model):
        self.model = model
        self.inference_seconds = 0.0

    def __getattr__(self, name):
        return getattr(self.model, name)

    def run(self, *args, **kwargs):
        started = time.monotonic()
        try:
            return self.model.run(*args, **kwargs)
        finally:
            self.inference_seconds += time.monotonic() - started


class LastFrameInpaintCache:
    """Reuse only an exactly equal previous frame with the same mask/settings."""
    def __init__(self, render):
        self.render = render
        self.previous_pixels = None
        self.previous_mask = None
        self.previous_settings = None
        self.previous_result = None
        self.inferred_frames = 0
        self.reused_frames = 0

    def process(self, pixels, mask, settings):
        if (self.previous_pixels is not None and pixels.dtype == self.previous_pixels.dtype
                and mask.dtype == self.previous_mask.dtype and settings == self.previous_settings
                and np.array_equal(pixels, self.previous_pixels) and np.array_equal(mask, self.previous_mask)):
            self.reused_frames += 1
            return self.previous_result.copy()
        result = self.render(pixels, mask)
        self.previous_pixels = pixels.copy()
        self.previous_mask = mask.copy()
        self.previous_settings = deepcopy(settings)
        self.previous_result = result.copy()
        self.inferred_frames += 1
        return result


def superresolve(pixels, model, tile=128, padding=32):
    height, width = pixels.shape[:2]
    output = np.empty((height * 4, width * 4, 3), dtype=np.uint8)
    for y in range(0, height, tile):
        for x in range(0, width, tile):
            right, bottom = min(width, x + tile), min(height, y + tile)
            left, top = max(0, x - padding), max(0, y - padding)
            crop = pixels[top:min(height, bottom + padding), left:min(width, right + padding)]
            tensor = np.ascontiguousarray(crop.transpose(2, 0, 1)[None].astype(np.float32) / 255.0)
            result = model.run(None, {model.get_inputs()[0].name: tensor})[0]
            if result.shape != (1, 3, crop.shape[0] * 4, crop.shape[1] * 4) or not np.isfinite(result).all():
                raise ValueError("INVALID_MODEL_OUTPUT")
            patch = result[0].transpose(1, 2, 0)
            offset_y, offset_x = (y - top) * 4, (x - left) * 4
            patch = patch[offset_y:offset_y + (bottom - y) * 4, offset_x:offset_x + (right - x) * 4]
            output[y * 4:bottom * 4, x * 4:right * 4] = np.clip(np.rint(patch * 255.0), 0, 255).astype(np.uint8)
    return Image.fromarray(output)


def mask_regions(width, height, regions):
    mask = np.zeros((height, width), dtype=np.uint8)
    if not isinstance(regions, list) or not 1 <= len(regions) <= 10:
        raise ValueError("INVALID_REGIONS")
    for region in regions:
        normalized = region.get("unit", "normalized") == "normalized"
        x = round(region["x"] * width) if normalized else round(region["x"])
        y = round(region["y"] * height) if normalized else round(region["y"])
        w = round(region["width"] * width) if normalized else round(region["width"])
        h = round(region["height"] * height) if normalized else round(region["height"])
        if x < 0 or y < 0 or w < 4 or h < 4 or x + w > width or y + h > height:
            raise ValueError("INVALID_REGIONS")
        mask[y:y + h, x:x + w] = 255
    if np.count_nonzero(mask) > width * height * 0.6:
        raise ValueError("MASK_TOO_LARGE")
    return mask


def inpaint(pixels, model, mask):
    height, width = pixels.shape[:2]
    # The public model has fixed 512x512 input. Resize a square padded canvas,
    # then composite only masked source pixels so outside content is retained.
    side = max(width, height)
    pad_right, pad_bottom = side - width, side - height
    canvas = np.pad(pixels, ((0, pad_bottom), (0, pad_right), (0, 0)), mode="edge")
    # Mask a small extra inference margin: image resampling otherwise carries
    # overlay edge pixels outside a tight rectangle into the neural context.
    # The final composite still changes only the original selected pixels.
    padded_mask = np.asarray(Image.fromarray(mask).filter(ImageFilter.MaxFilter(5)))
    canvas_mask = np.pad(padded_mask, ((0, pad_bottom), (0, pad_right)), mode="constant")
    resized = np.asarray(Image.fromarray(canvas).resize((512, 512), Image.Resampling.LANCZOS))
    resized_mask = np.asarray(Image.fromarray(canvas_mask).resize((512, 512), Image.Resampling.NEAREST).filter(ImageFilter.MaxFilter(3)))
    image_tensor = np.ascontiguousarray(resized.transpose(2, 0, 1)[None].astype(np.float32) / 255.0)
    mask_tensor = np.ascontiguousarray((resized_mask > 0)[None, None].astype(np.float32))
    result = model.run(None, {"image": image_tensor, "mask": mask_tensor})[0]
    if result.shape != (1, 3, 512, 512) or not np.isfinite(result).all():
        raise ValueError("INVALID_MODEL_OUTPUT")
    # Carve's exported model returns RGB values in the 0..255 domain.
    restored = np.clip(np.rint(result[0].transpose(1, 2, 0)), 0, 255).astype(np.uint8)
    restored = np.asarray(Image.fromarray(restored).resize((side, side), Image.Resampling.LANCZOS))[:height, :width]
    return Image.fromarray(np.where((mask > 0)[..., None], restored, pixels))


def probe_video(ffmpeg, source, limits):
    probe = subprocess.run([ffmpeg, "-nostdin", "-hide_banner", "-i", source], capture_output=True, text=True, timeout=20)
    text = probe.stderr
    video_lines = [line for line in text.splitlines() if re.search(r"Stream #[^\n]*Video:", line)]
    if not video_lines:
        raise ValueError("INVALID_SOURCE")
    size = re.search(r"(?<!\d)(\d{2,5})x(\d{2,5})(?!\d)", video_lines[0])
    frame_rate = re.search(r"(\d+(?:\.\d+)?) fps", video_lines[0])
    duration = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", text)
    if not size or not frame_rate:
        raise ValueError("INVALID_SOURCE")
    # The decoder autorotates by default, so reshape and masks use display size.
    video_details = re.split(r"\n\s*Stream #", text[text.index(video_lines[0]):], maxsplit=1)[0]
    rotation = re.search(r"display\s*matrix:\s*rotation of\s*(\S+)\s+degrees", video_details, re.IGNORECASE)
    if rotation is None and re.search(r"display\s*matrix:", video_details, re.IGNORECASE):
        raise ValueError("INVALID_SOURCE")
    rotation = rotation or re.search(r"^\s*rotate\s*:\s*(\S+)", video_details, re.IGNORECASE | re.MULTILINE)
    width, height = int(size[1]), int(size[2])
    if rotation:
        try:
            angle = float(rotation[1])
        except ValueError:
            raise ValueError("INVALID_SOURCE") from None
        if not math.isfinite(angle) or abs(angle - round(angle / 90) * 90) > .01:
            raise ValueError("INVALID_SOURCE")
        if round(angle / 90) % 2:
            width, height = height, width
    seconds = sum(float(value) * multiplier for value, multiplier in zip(duration.groups(), (3600, 60, 1))) if duration else None
    if seconds is None:
        decoded = subprocess.run([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-i", source, "-t", str(limits["maxDuration"] + 1), "-progress", "pipe:1", "-nostats", "-f", "null", "-"], capture_output=True, text=True, timeout=60)
        values = re.findall(r"out_time_us=(\d+)", decoded.stdout)
        seconds = max([int(value) / 1000000 for value in values], default=0)
    return {"width": width, "height": height, "fps": float(frame_rate[1]), "duration": seconds, "audio": bool(re.search(r"Stream #[^\n]*Audio:", text))}


def dimensions(settings, source, image=False):
    ratio = {"9:16": 9 / 16, "16:9": 16 / 9, "1:1": 1, "3:4": 3 / 4, "4:3": 4 / 3, "21:9": 21 / 9}.get(settings.get("ratio"), source["width"] / source["height"])
    resolution = settings.get("resolution", "original")
    side = {"480p": 480, "720p": 720, "768P": 768, "1080p": 1080, "2K": 1440, "4K": 2160}.get(resolution, min(source["width"], source["height"]))
    width, height = (side * ratio, side) if ratio >= 1 else (side, side / ratio)
    if image:
        return max(1, round(width)), max(1, round(height))
    return max(2, round(width / 2) * 2), max(2, round(height / 2) * 2)


def quality_profile(settings):
    category = settings.get("category", "AIGC")
    if category not in QUALITY_PROFILES:
        raise ValueError("INVALID_INPUT")
    return {"category": category, **QUALITY_PROFILES[category], "denoise": settings.get("denoise", True), "sharpen": settings.get("sharpen", True)}


def enhance_image(pixels, model, size, settings):
    profile = quality_profile(settings)
    original = Image.fromarray(pixels)
    if profile["denoise"]:
        smoothed = original.filter(ImageFilter.MedianFilter(3))
        original = Image.blend(original, smoothed, profile["denoiseBlend"])
    # Every version of this function still invokes the genuine neural model;
    # scene presets only choose pre/post processing around that inference.
    result = superresolve(np.asarray(original), model)
    if result.size != size:
        result = ImageOps.contain(result, size, Image.Resampling.LANCZOS)
        result = ImageOps.pad(result, size, color=(0, 0, 0))
    if profile["contrast"] != 1:
        result = ImageEnhance.Contrast(result).enhance(profile["contrast"])
    if profile["saturation"] != 1:
        result = ImageEnhance.Color(result).enhance(profile["saturation"])
    if profile["sharpen"]:
        result = result.filter(ImageFilter.UnsharpMask(radius=0.8, percent=profile["sharpenPercent"], threshold=3))
    return result


def read_frame(stream, count):
    chunks = bytearray()
    while len(chunks) < count:
        chunk = stream.read(count - len(chunks))
        if not chunk:
            if chunks:
                raise ValueError("TRUNCATED_FRAME")
            return None
        chunks.extend(chunk)
    return bytes(chunks)


def video_budget(source_info, settings, limits):
    if not 0 < source_info["duration"] <= limits["maxDuration"] or not 0 < source_info["fps"] <= 120:
        raise ValueError("SOURCE_TOO_LONG")
    pixels = source_info["width"] * source_info["height"]
    if pixels > limits["maxSourcePixels"]:
        raise ValueError("SOURCE_TOO_LARGE")
    fps = source_info["fps"] if settings.get("fps", "original") == "original" else float(settings["fps"])
    expected = math.ceil(source_info["duration"] * fps)
    total_limit = limits.get("maxTotalSourcePixels", limits["maxSourcePixels"] * limits["maxFrames"])
    if expected > limits["maxFrames"] or pixels * expected > total_limit:
        raise ValueError("TOO_MANY_FRAMES")
    return fps, expected, total_limit


def process(job):
    start = time.monotonic()
    operation = job["operation"]
    if operation not in MODELS:
        raise ValueError("INVALID_OPERATION")
    source, destination = job["inputPath"], job["outputPath"]
    if not Path(source).is_file() or Path(source).is_symlink() or Path(source).stat().st_size > 200 * 1024 * 1024 or Path(destination).exists():
        raise ValueError("INVALID_SOURCE")
    settings, limits = job["settings"], job["limits"]
    threads = job.get("threads", 2)
    if not isinstance(threads, int) or not 1 <= threads <= 4:
        raise ValueError("INVALID_INPUT")
    emit({"type": "progress", "progress": 5, "message": "加载并校验本地 ONNX 模型"})
    model = TimedModel(session(job["modelDir"], operation, threads))
    model_load_seconds = time.monotonic() - start
    emit({"type": "progress", "progress": 8, "message": "本地模型加载完成，开始处理画面"})
    def timing():
        total = time.monotonic() - start
        return {"elapsedSeconds": total, "modelLoadSeconds": model_load_seconds,
                "inferenceSeconds": model.inference_seconds, "processingSeconds": total - model_load_seconds}
    if job["mediaType"] == "image":
        original_file = Image.open(source)
        if original_file.width * original_file.height > limits["maxSourcePixels"]:
            raise ValueError("SOURCE_TOO_LARGE")
        original = ImageOps.exif_transpose(original_file)
        alpha = original.getchannel("A") if original.mode == "RGBA" else None
        original = original.convert("RGB")
        width, height = original.size
        if width * height > limits["maxSourcePixels"]:
            raise ValueError("SOURCE_TOO_LARGE")
        pixels = np.asarray(original)
        size = dimensions(settings, {"width": width, "height": height}, image=True) if operation == "quality" else original.size
        if size[0] * size[1] > limits["maxOutputPixels"]:
            raise ValueError("OUTPUT_TOO_LARGE")
        result = enhance_image(pixels, model, size, settings) if operation == "quality" else inpaint(pixels, model, mask_regions(width, height, settings["regions"]))
        if alpha is not None:
            if result.size != alpha.size:
                alpha = ImageOps.contain(alpha, result.size, Image.Resampling.LANCZOS)
                alpha = ImageOps.pad(alpha, result.size, color=0)
            result.putalpha(alpha)
        result.save(destination, "PNG")
        return {"width": result.width, "height": result.height, "frames": 1, "duration": None, "audio": False, **timing(), "model": MODELS[operation][2], "license": MODELS[operation][3], "method": "onnx-cpu", "modelSha256": MODELS[operation][1], **({"qualityProfile": quality_profile(settings)} if operation == "quality" else {})}
    if job["mediaType"] != "video":
        raise ValueError("INVALID_SOURCE")
    source_info = probe_video(job["ffmpegPath"], source, limits)
    fps, expected, total_pixel_limit = video_budget(source_info, settings, limits)
    size = dimensions(settings, source_info) if operation == "quality" else (source_info["width"], source_info["height"])
    size = (size[0] + size[0] % 2, size[1] + size[1] % 2)
    if size[0] * size[1] > limits["maxOutputPixels"]:
        raise ValueError("OUTPUT_TOO_LARGE")
    mask = mask_regions(source_info["width"], source_info["height"], settings["regions"]) if operation == "erase" else None
    frame_cache = LastFrameInpaintCache(lambda pixels, selected_mask: inpaint(pixels, model, selected_mask)) if operation == "erase" else None
    decoder = subprocess.Popen([job["ffmpegPath"], "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "2", "-i", source, "-vf", f"fps={fps}", "-an", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    CHILDREN.append(decoder)
    encoder_command = [job["ffmpegPath"], "-nostdin", "-hide_banner", "-loglevel", "error", "-n", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{size[0]}x{size[1]}", "-r", str(fps), "-i", "pipe:0", "-i", source, "-map", "0:v:0"]
    keep_audio = settings.get("audio", True) and source_info["audio"]
    encoder_command += ["-map", "1:a:0", "-c:a", "aac", "-b:a", "192k", "-af", "apad"] if keep_audio else ["-an"]
    encoder_command += ["-c:v", "libx264", "-threads", "2", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p", "-t", str(source_info["duration"]), "-movflags", "+faststart", destination]
    encoder = subprocess.Popen(encoder_command, stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
    CHILDREN.append(encoder)
    frames = 0
    frame_bytes = source_info["width"] * source_info["height"] * 3
    last_progress = -1
    try:
        while True:
            frame = read_frame(decoder.stdout, frame_bytes)
            if frame is None:
                break
            frames += 1
            if frames > limits["maxFrames"] or frames * source_info["width"] * source_info["height"] > total_pixel_limit:
                raise ValueError("TOO_MANY_FRAMES")
            pixels = np.frombuffer(frame, dtype=np.uint8).reshape((source_info["height"], source_info["width"], 3))
            result = enhance_image(pixels, model, size, settings) if operation == "quality" else frame_cache.process(pixels, mask, settings)
            if result.size != size:
                result = ImageOps.pad(result, size, color=(0, 0, 0))
            encoder.stdin.write(result.tobytes())
            progress = min(95, round(10 + frames / max(1, expected) * 85))
            if progress != last_progress:
                emit({"type": "progress", "progress": progress, "message": f"本地 AI {'超分' if operation == 'quality' else '区域补绘'} {frames}/{expected} 帧"})
                last_progress = progress
        encoder.stdin.close()
        if decoder.wait(timeout=20) != 0 or encoder.wait(timeout=60) != 0 or not frames:
            raise ValueError("ENCODING_FAILED")
    finally:
        for process_handle in (decoder, encoder):
            if process_handle.poll() is None:
                process_handle.terminate()
            if process_handle is decoder and decoder.stdout:
                decoder.stdout.close()
            if process_handle is encoder and encoder.stdin and not encoder.stdin.closed:
                encoder.stdin.close()
            try:
                process_handle.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process_handle.kill()
    actual = probe_video(job["ffmpegPath"], destination, limits)
    if abs(actual["duration"] - source_info["duration"]) > max(0.15, 1 / fps + 0.03) or (actual["width"], actual["height"]) != size or actual["audio"] != keep_audio:
        raise ValueError("INVALID_ENCODED_OUTPUT")
    return {**actual, "frames": frames, "sourceDuration": source_info["duration"], **timing(), "model": MODELS[operation][2], "license": MODELS[operation][3], "method": "onnx-cpu", "modelSha256": MODELS[operation][1],
            **({"inferredFrames": frame_cache.inferred_frames, "reusedFrames": frame_cache.reused_frames} if frame_cache else {}),
            **({"qualityProfile": quality_profile(settings)} if operation == "quality" else {})}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--health", action="store_true")
    parser.add_argument("--model-dir")
    args = parser.parse_args()
    if args.health:
        models = {key: {"ready": bool(verified_model(args.model_dir, key)), "name": MODELS[key][2], "license": MODELS[key][3]} for key in MODELS}
        emit({"status": "ok", "provider": "onnx-cpu", "runtime": ort.__version__, "models": models})
        return
    payload = sys.stdin.read(32769)
    if len(payload) > 32768:
        raise ValueError("INVALID_INPUT")
    job = json.loads(payload)
    result = process(job)
    emit({"type": "result", "result": result})


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        emit({"type": "error", "code": "CANCELLED", "message": "本地 AI 媒体任务已停止"})
        sys.exit(130)
    except Exception as caught:
        known = {"MODEL_NOT_READY", "MODEL_INTEGRITY_FAILED", "INVALID_MODEL_OUTPUT", "INVALID_REGIONS", "MASK_TOO_LARGE", "INVALID_SOURCE", "TRUNCATED_FRAME", "INVALID_OPERATION", "INVALID_INPUT", "SOURCE_TOO_LARGE", "OUTPUT_TOO_LARGE", "SOURCE_TOO_LONG", "TOO_MANY_FRAMES", "ENCODING_FAILED", "INVALID_ENCODED_OUTPUT"}
        code = str(caught) if isinstance(caught, ValueError) and str(caught) in known else "INFERENCE_FAILED"
        emit({"type": "error", "code": code, "message": "本地 AI 媒体处理失败，未返回替代或模拟结果"})
        sys.exit(1)
