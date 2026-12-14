#!/usr/bin/env python3
"""Private, offline pose/depth/face inference. RGB frames stream through pipes."""
import hashlib
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
os.environ.setdefault("MPLBACKEND", "Agg")
import cv2
import numpy as np
from PIL import Image, ImageOps
from worker import probe_video, read_frame

MODELS = {
    "pose": ("pose_landmarker_lite.task", "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a", "MediaPipe Pose Landmarker Lite", "mediapipe-local"),
    "depth": ("depth-anything-v2-small.onnx", "afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c", "Depth Anything V2 Small", "onnx-local"),
    "face-privacy": ("blaze_face_short_range.tflite", "b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f", "MediaPipe BlazeFace Short Range", "mediapipe-local"),
}
EDGES = [(0,1),(1,2),(2,3),(3,7),(0,4),(4,5),(5,6),(6,8),(9,10),(11,12),(11,13),(13,15),(15,17),(15,19),(15,21),(17,19),(12,14),(14,16),(16,18),(16,20),(16,22),(18,20),(11,23),(12,24),(23,24),(23,25),(24,26),(25,27),(26,28),(27,29),(28,30),(29,31),(30,32),(27,31),(28,32)]
CHILDREN = []

def emit(value):
    print(json.dumps(value, ensure_ascii=False, allow_nan=False), flush=True)

def stop(_signal=None, _frame=None):
    for child in CHILDREN:
        if child.poll() is None:
            child.terminate()
    raise KeyboardInterrupt()

signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)

def verified(model_dir, operation):
    name, expected, _, _ = MODELS[operation]
    path = Path(model_dir) / name
    if not path.is_file() or path.is_symlink():
        raise ValueError("MODEL_NOT_READY")
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != expected:
        raise ValueError("MODEL_INTEGRITY_FAILED")
    return str(path)

def fixed_regions(width, height, regions):
    boxes = []
    for value in regions:
        normalized = value.get("unit", "normalized") == "normalized"
        x, y = round(value["x"] * (width if normalized else 1)), round(value["y"] * (height if normalized else 1))
        w, h = round(value["width"] * (width if normalized else 1)), round(value["height"] * (height if normalized else 1))
        if x < 0 or y < 0 or w < 4 or h < 4 or x + w > width or y + h > height:
            raise ValueError("INVALID_REGIONS")
        boxes.append((x, y, w, h))
    return boxes

class Vision:
    def __init__(self, operation, model_path, settings, media_type, threads):
        self.operation, self.settings, self.media_type = operation, settings, media_type
        self.detected_frames, self.detections, self.tracked_frames = 0, 0, 0
        self.sample, self.previous_gray, self.tracks = [], None, []
        self.depth_min, self.depth_max, self.depth_mean = None, None, None
        cv2.setNumThreads(threads)
        if operation == "depth":
            import onnxruntime as ort
            options = ort.SessionOptions()
            options.intra_op_num_threads, options.inter_op_num_threads = threads, 1
            self.model = ort.InferenceSession(model_path, sess_options=options, providers=["CPUExecutionProvider"])
        else:
            import mediapipe as mp
            self.mp = mp
            mode = mp.tasks.vision.RunningMode.VIDEO if media_type == "video" else mp.tasks.vision.RunningMode.IMAGE
            base = mp.tasks.BaseOptions(model_asset_path=model_path, delegate=mp.tasks.BaseOptions.Delegate.CPU)
            if operation == "pose":
                self.model = mp.tasks.vision.PoseLandmarker.create_from_options(mp.tasks.vision.PoseLandmarkerOptions(base_options=base, running_mode=mode, num_poses=4, min_pose_detection_confidence=0.3, min_pose_presence_confidence=0.3, min_tracking_confidence=0.3))
            else:
                self.model = mp.tasks.vision.FaceDetector.create_from_options(mp.tasks.vision.FaceDetectorOptions(base_options=base, running_mode=mode, min_detection_confidence=0.4))

    def process(self, pixels, timestamp, fps):
        if self.operation == "depth":
            return self.depth(pixels)
        image = self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=np.ascontiguousarray(pixels))
        result = self.model.detect_for_video(image, timestamp) if self.media_type == "video" else self.model.detect(image)
        if self.operation == "pose":
            return self.pose(pixels, result, timestamp)
        return self.privacy(pixels, result, fps)

    def pose(self, pixels, result, timestamp):
        height, width = pixels.shape[:2]
        canvas = np.zeros_like(pixels)
        poses = result.pose_landmarks
        if poses:
            self.detected_frames += 1
            self.detections += len(poses)
            if len(self.sample) < 3:
                self.sample.append({"timestampMs": timestamp, "poses": [[{"x":round(point.x,5),"y":round(point.y,5),"z":round(point.z,5),"visibility":round(point.visibility or 0,5)} for point in pose] for pose in poses]})
        for pose in poses:
            if len(pose) != 33:
                raise ValueError("INVALID_MODEL_OUTPUT")
            visible = lambda index: (pose[index].visibility or 0) >= 0.2 and (pose[index].presence or 0) >= 0.2
            coordinates = [(round(point.x * width), round(point.y * height)) for point in pose]
            for left, right in EDGES:
                if visible(left) and visible(right):
                    cv2.line(canvas, coordinates[left], coordinates[right], (90, 215, 170), max(2,round(min(width,height)/160)), cv2.LINE_AA)
            for index, (x,y) in enumerate(coordinates):
                if visible(index) and 0 <= x < width and 0 <= y < height:
                    cv2.circle(canvas,(x,y),max(2,round(min(width,height)/120)),(250,170,90),-1,cv2.LINE_AA)
        return canvas

    def depth(self, pixels):
        height, width = pixels.shape[:2]
        # Dynamic ONNX dimensions must be multiples of the ViT patch size (14).
        # Use a bounded real inference size rather than letting panoramic input
        # create an unbounded attention matrix.
        factor = min(252 / min(width,height), 518 / max(width,height))
        target = (max(14,round(width*factor/14)*14), max(14,round(height*factor/14)*14))
        resized = np.asarray(Image.fromarray(pixels).resize(target,Image.Resampling.BICUBIC)).astype(np.float32)/255.0
        normalized = (resized-np.array([.485,.456,.406],np.float32))/np.array([.229,.224,.225],np.float32)
        tensor = np.ascontiguousarray(normalized.transpose(2,0,1)[None])
        depth = self.model.run(None,{self.model.get_inputs()[0].name:tensor})[0]
        if depth.ndim != 3 or depth.shape[0] != 1 or not np.isfinite(depth).all():
            raise ValueError("INVALID_MODEL_OUTPUT")
        depth = cv2.resize(depth[0],(width,height),interpolation=cv2.INTER_CUBIC)
        lower,upper = np.percentile(depth,[1,99])
        scale = max(float(upper-lower),1e-7)
        normalized = np.clip((depth-lower)/scale*255,0,255).astype(np.uint8)
        self.depth_min,self.depth_max,self.depth_mean = float(depth.min()),float(depth.max()),float(depth.mean())
        self.detected_frames += 1
        return cv2.cvtColor(normalized,cv2.COLOR_GRAY2RGB)

    def privacy(self, pixels, result, fps):
        height,width = pixels.shape[:2]
        gray = cv2.cvtColor(pixels,cv2.COLOR_RGB2GRAY)
        fresh = []
        for detection in result.detections:
            box = detection.bounding_box
            margin_x, margin_y = round(box.width*.18),round(box.height*.20)
            x,y = max(0,box.origin_x-margin_x),max(0,box.origin_y-margin_y)
            right,bottom = min(width,box.origin_x+box.width+margin_x),min(height,box.origin_y+box.height+margin_y)
            if right-x >= 4 and bottom-y >= 4:
                fresh.append({"box":(x,y,right-x,bottom-y),"missed":0})
        boxes = [track["box"] for track in fresh]
        if fresh:
            self.detected_frames += 1
            self.detections += len(fresh)
            self.tracks = fresh
        elif self.previous_gray is not None and self.tracks:
            retained = []
            for track in self.tracks:
                if track["missed"] >= min(12,max(2,round(fps*.3))):
                    continue
                x,y,w,h = track["box"]
                mask = np.zeros_like(gray);mask[y:y+h,x:x+w] = 255
                points = cv2.goodFeaturesToTrack(self.previous_gray,maxCorners=30,qualityLevel=.02,minDistance=3,mask=mask)
                shift = (0,0)
                if points is not None:
                    moved,status,_ = cv2.calcOpticalFlowPyrLK(self.previous_gray,gray,points,None)
                    if moved is not None and status is not None and np.any(status):
                        displacement = (moved-points).reshape(-1,2)[status.reshape(-1)>0]
                        if len(displacement):
                            shift = np.median(displacement,axis=0)
                new_x,new_y = max(0,min(width-w,round(x+float(shift[0])))),max(0,min(height-h,round(y+float(shift[1]))))
                retained.append({"box":(new_x,new_y,w,h),"missed":track["missed"]+1})
            self.tracks = retained
            boxes = [track["box"] for track in retained]
            if retained:
                self.tracked_frames += 1
        else:
            self.tracks = []
        self.previous_gray = gray
        boxes += fixed_regions(width,height,self.settings.get("regions",[]))
        output = pixels.copy()
        for x,y,w,h in boxes:
            patch = output[y:y+h,x:x+w]
            # Pixelate first, then blur. This destroys identifying high-frequency
            # detail more consistently than a small blur radius on large faces.
            small = cv2.resize(patch,(max(1,w//18),max(1,h//18)),interpolation=cv2.INTER_AREA)
            mosaic = cv2.resize(small,(w,h),interpolation=cv2.INTER_NEAREST)
            output[y:y+h,x:x+w] = cv2.GaussianBlur(mosaic,(0,0),sigmaX=max(3,min(w,h)/12))
        return output

    def metadata(self):
        result = {"detectedFrames":self.detected_frames,"detections":self.detections}
        if self.operation == "pose":
            result.update({"landmarksPerPose":33,"landmarkSample":self.sample})
        elif self.operation == "depth":
            result.update({"depthMinimum":self.depth_min,"depthMaximum":self.depth_max,"depthMean":self.depth_mean,"depthUnits":"relative","inferenceShortSide":252,"temporalConsistency":False})
        else:
            result.update({"trackedFrames":self.tracked_frames,"tracking":"per-frame-detection-and-short-gap-optical-flow","fixedRegions":len(self.settings.get("regions",[]))})
        return result

    def close(self):
        if hasattr(self.model,"close"):
            self.model.close()

def process(job):
    operation = job["operation"]
    if operation not in MODELS:
        raise ValueError("INVALID_INPUT")
    source,destination = job["inputPath"],job["outputPath"]
    if not Path(source).is_file() or Path(source).is_symlink() or Path(source).stat().st_size > job["limits"]["maxBytes"] or Path(destination).exists():
        raise ValueError("INVALID_SOURCE")
    settings,limits = job["settings"],job["limits"]
    source_info, original, alpha = None, None, None
    if job["mediaType"] == "video":
        source_info = probe_video(job["ffmpegPath"],source,limits)
        if not 0 < source_info["duration"] <= limits["maxDuration"] or not 0 < source_info["fps"] <= 120:
            raise ValueError("SOURCE_TOO_LONG")
        if source_info["width"]*source_info["height"] > limits["maxSourcePixels"]:
            raise ValueError("SOURCE_TOO_LARGE")
        if math.ceil(source_info["duration"]*source_info["fps"]) > limits["maxFrames"]:
            raise ValueError("TOO_MANY_FRAMES")
        if source_info["width"] % 2 or source_info["height"] % 2:
            raise ValueError("INVALID_SOURCE")
        if operation == "face-privacy":
            fixed_regions(source_info["width"],source_info["height"],settings.get("regions",[]))
    elif job["mediaType"] == "image":
        original_file = Image.open(source)
        if original_file.width*original_file.height > limits["maxSourcePixels"]:
            raise ValueError("SOURCE_TOO_LARGE")
        original = ImageOps.exif_transpose(original_file)
        alpha = original.getchannel("A") if original.mode == "RGBA" else None
        original = original.convert("RGB")
        if operation == "face-privacy":
            fixed_regions(original.width,original.height,settings.get("regions",[]))
    else:
        raise ValueError("INVALID_SOURCE")
    emit({"type":"progress","progress":5,"message":"加载并校验本地视觉模型"})
    model_path = verified(job["modelDir"],operation)
    engine = Vision(operation,model_path,settings,job["mediaType"],job.get("threads",2))
    started = time.monotonic()
    try:
        if job["mediaType"] == "image":
            pixels = engine.process(np.asarray(original),0,1)
            if not engine.detected_frames and not settings.get("regions"):
                raise ValueError("NO_DETECTIONS")
            output = Image.fromarray(pixels)
            if alpha is not None and operation == "face-privacy":
                output.putalpha(alpha)
            output.save(destination,"PNG")
            actual = {"width":original.width,"height":original.height,"frames":1,"duration":None,"audio":False}
        elif job["mediaType"] == "video":
            source_info = probe_video(job["ffmpegPath"],source,limits)
            if not 0 < source_info["duration"] <= limits["maxDuration"] or not 0 < source_info["fps"] <= 120:
                raise ValueError("SOURCE_TOO_LONG")
            if source_info["width"]*source_info["height"] > limits["maxSourcePixels"]:
                raise ValueError("SOURCE_TOO_LARGE")
            fps = source_info["fps"]
            expected = math.ceil(source_info["duration"]*fps)
            if expected > limits["maxFrames"]:
                raise ValueError("TOO_MANY_FRAMES")
            width,height = source_info["width"],source_info["height"]
            if width % 2 or height % 2:
                raise ValueError("INVALID_SOURCE")
            decoder = subprocess.Popen([job["ffmpegPath"],"-nostdin","-hide_banner","-loglevel","error","-threads","2","-i",source,"-vf",f"fps={fps}","-an","-f","rawvideo","-pix_fmt","rgb24","pipe:1"],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
            CHILDREN.append(decoder)
            keep_audio = settings.get("audio",True) and source_info["audio"]
            command = [job["ffmpegPath"],"-nostdin","-hide_banner","-loglevel","error","-n","-f","rawvideo","-pix_fmt","rgb24","-s",f"{width}x{height}","-r",str(fps),"-i","pipe:0","-i",source,"-map","0:v:0"]
            command += ["-map","1:a:0","-c:a","aac","-b:a","192k","-af","apad"] if keep_audio else ["-an"]
            command += ["-c:v","libx264","-threads","2","-preset","fast","-crf","18","-pix_fmt","yuv420p","-t",str(source_info["duration"]),"-movflags","+faststart",destination]
            encoder = subprocess.Popen(command,stdin=subprocess.PIPE,stderr=subprocess.DEVNULL);CHILDREN.append(encoder)
            frames,last_progress = 0,-1
            try:
                while True:
                    data = read_frame(decoder.stdout,width*height*3)
                    if data is None:
                        break
                    frames += 1
                    if frames > limits["maxFrames"]:
                        raise ValueError("TOO_MANY_FRAMES")
                    timestamp = round((frames-1)/fps*1000)
                    pixels = np.frombuffer(data,np.uint8).reshape(height,width,3)
                    output = engine.process(pixels,timestamp,fps)
                    encoder.stdin.write(output.tobytes())
                    progress = min(95,round(10+frames/max(1,expected)*85))
                    if progress != last_progress:
                        emit({"type":"progress","progress":progress,"message":f"本地视觉模型处理 {frames}/{expected} 帧"});last_progress=progress
                encoder.stdin.close()
                if decoder.wait(timeout=20) != 0 or encoder.wait(timeout=60) != 0 or not frames:
                    raise ValueError("ENCODING_FAILED")
            finally:
                for child in (decoder,encoder):
                    if child.poll() is None:
                        child.terminate()
                    if child is decoder and decoder.stdout:
                        decoder.stdout.close()
                    if child is encoder and encoder.stdin and not encoder.stdin.closed:
                        encoder.stdin.close()
                    try:
                        child.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        child.kill()
            if not engine.detected_frames and not settings.get("regions"):
                raise ValueError("NO_DETECTIONS")
            actual = probe_video(job["ffmpegPath"],destination,limits)
            if abs(actual["duration"]-source_info["duration"]) > max(.15,1/fps+.03) or actual["width"] != width or actual["height"] != height or actual["audio"] != keep_audio:
                raise ValueError("INVALID_ENCODED_OUTPUT")
            actual.update({"frames":frames,"sourceDuration":source_info["duration"]})
        else:
            raise ValueError("INVALID_SOURCE")
        return {**actual,**engine.metadata(),"elapsedSeconds":time.monotonic()-started,"model":MODELS[operation][2],"modelSha256":MODELS[operation][1],"license":"Apache-2.0","method":MODELS[operation][3]}
    finally:
        engine.close()

def main():
    payload = sys.stdin.read(32769)
    if len(payload) > 32768:
        raise ValueError("INVALID_INPUT")
    emit({"type":"result","result":process(json.loads(payload))})

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        emit({"type":"error","code":"CANCELLED"});sys.exit(130)
    except Exception as error:
        known = {"MODEL_NOT_READY","MODEL_INTEGRITY_FAILED","INVALID_INPUT","INVALID_SOURCE","SOURCE_TOO_LONG","SOURCE_TOO_LARGE","TOO_MANY_FRAMES","NO_DETECTIONS","INVALID_REGIONS","INVALID_MODEL_OUTPUT","ENCODING_FAILED","INVALID_ENCODED_OUTPUT"}
        code = str(error) if isinstance(error,ValueError) and str(error) in known else "INFERENCE_FAILED"
        emit({"type":"error","code":code});sys.exit(1)
