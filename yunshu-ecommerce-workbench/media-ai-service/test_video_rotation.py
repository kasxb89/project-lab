import contextlib
import io
from pathlib import Path
import shutil
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

from worker import process, probe_video


class VideoRotationTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ffmpeg = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
        cls.directory = tempfile.TemporaryDirectory(prefix="yunshu-rotation-")
        cls.root = Path(cls.directory.name)
        pixels = np.zeros((96,160,3),dtype=np.uint8)
        pixels[:48,:80] = [240,20,20]
        pixels[:48,80:] = [20,240,20]
        pixels[48:,:80] = [20,20,240]
        pixels[48:,80:] = [240,240,20]
        Image.fromarray(pixels).save(cls.root/"quadrants.png")
        cls.run_ffmpeg(["-loop","1","-framerate","2","-i",str(cls.root/"quadrants.png"),"-t","1","-c:v","libx264rgb","-crf","0","-preset","ultrafast","-pix_fmt","rgb24",str(cls.root/"base.mp4")])
        cls.sources = {0:cls.root/"base.mp4"}
        for angle in [90,-90,180,-180,270,-270,45]:
            target = cls.root/f"rotation-{angle}.mp4"
            cls.run_ffmpeg(["-display_rotation",str(angle),"-i",str(cls.root/"base.mp4"),"-c","copy",str(target)])
            cls.sources[angle] = target
        cls.limits = {"maxDuration":300,"maxFrames":18000,"maxSourcePixels":2560*1440,"maxOutputPixels":3840*2160}

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    @classmethod
    def run_ffmpeg(cls,args):
        return subprocess.run([cls.ffmpeg,"-nostdin","-hide_banner","-loglevel","error","-n",*args],capture_output=True,check=True,timeout=15)

    def decode(self,path):
        data = self.run_ffmpeg(["-i",str(path),"-frames:v","1","-f","image2pipe","-vcodec","png","pipe:1"]).stdout
        return np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))

    def test_probe_matches_ffmpeg_autorotate_dimensions_and_quadrant_directions(self):
        original = self.decode(self.sources[0])
        for angle in [0,90,-90,180,-180,270,-270]:
            with self.subTest(angle=angle):
                decoded = self.decode(self.sources[angle])
                expected = np.rot90(original,k=round(angle/90))
                self.assertTrue(np.array_equal(decoded,expected))
                probed = probe_video(self.ffmpeg,str(self.sources[angle]),self.limits)
                self.assertEqual((probed["width"],probed["height"]),(decoded.shape[1],decoded.shape[0]))

    def test_non_orthogonal_rotation_is_rejected(self):
        with self.assertRaisesRegex(ValueError,"INVALID_SOURCE"):
            probe_video(self.ffmpeg,str(self.sources[45]),self.limits)

    def test_legacy_rotation_labels_and_stream_scope(self):
        header = "Duration: 00:00:01.00\n  Stream #0:0: Video: h264, 160x96, 2 fps\n"
        for metadata in ["displaymatrix: rotation of -90.00 degrees","Display Matrix: rotation of 270.00 degrees","rotate : -90"]:
            with self.subTest(metadata=metadata),patch("worker.subprocess.run",return_value=SimpleNamespace(stderr=header+"    "+metadata)):
                result = probe_video(self.ffmpeg,"mock.mp4",self.limits)
                self.assertEqual((result["width"],result["height"]),(96,160))
        second_stream = "  Stream #0:1: Video: h264, 40x24, 2 fps\n    Display Matrix: rotation of 45.00 degrees\n"
        with patch("worker.subprocess.run",return_value=SimpleNamespace(stderr=header+second_stream)):
            result = probe_video(self.ffmpeg,"mock.mp4",self.limits)
            self.assertEqual((result["width"],result["height"]),(160,96))
        for angle in ["nan","inf","45.00"]:
            with self.subTest(angle=angle),patch("worker.subprocess.run",return_value=SimpleNamespace(stderr=header+f"    displaymatrix: rotation of {angle} degrees")):
                with self.assertRaisesRegex(ValueError,"INVALID_SOURCE"):
                    probe_video(self.ffmpeg,"mock.mp4",self.limits)

    def test_fake_model_pipeline_uses_display_space_for_mask_and_output(self):
        class FakeOnnx:
            def run(self,_outputs,inputs):
                return [np.full(inputs["image"].shape,173,dtype=np.float32)]
        destination = self.root/"fake-erase-portrait.mp4"
        job = {"operation":"erase","inputPath":str(self.sources[90]),"outputPath":str(destination),"modelDir":"unused-fake-model",
               "mediaType":"video","ffmpegPath":self.ffmpeg,"threads":2,"limits":self.limits,
               "settings":{"audio":False,"fps":"original","regions":[{"unit":"normalized","x":.05,"y":.05,"width":.4,"height":.4}]}}
        with patch("worker.session",return_value=FakeOnnx()),contextlib.redirect_stdout(io.StringIO()):
            result = process(job)
        output = self.decode(destination)
        self.assertEqual((result["width"],result["height"]),(96,160))
        self.assertEqual(output.shape,(160,96,3))
        self.assertTrue(np.all(np.abs(output[40,24].astype(int)-173)<8))
        # The lower-right displayed quadrant is blue after a 90 degree CCW turn.
        outside = output[120,72]
        self.assertGreater(int(outside[2]),180)
        self.assertLess(int(outside[0]),70)
        self.assertLess(int(outside[1]),70)


if __name__ == "__main__":
    unittest.main()
