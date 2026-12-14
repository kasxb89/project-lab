import unittest
import weakref

import numpy as np
from PIL import Image

from worker import LastFrameInpaintCache, inpaint, mask_regions, video_budget


class FakeModel:
    def __init__(self):
        self.calls = 0

    def run(self, pixels, mask):
        self.calls += 1
        result = pixels.copy()
        result[mask > 0] = [17, 91, 143]
        return Image.fromarray(result)


class FrameCacheTest(unittest.TestCase):
    def setUp(self):
        self.model = FakeModel()
        self.cache = LastFrameInpaintCache(self.model.run)
        self.pixels = np.full((6, 8, 3), 220, dtype=np.uint8)
        self.mask = np.zeros((6, 8), dtype=np.uint8)
        self.mask[1:3, 2:4] = 255
        self.settings = {"regions": [{"x": 2, "y": 1, "width": 2, "height": 2}], "mode": "ai"}

    def test_identical_frames_infer_once_but_keep_every_output(self):
        outputs = [self.cache.process(self.pixels.copy(), self.mask.copy(), self.settings.copy()) for _ in range(4)]
        self.assertEqual(self.model.calls, 1)
        self.assertEqual(self.cache.inferred_frames, 1)
        self.assertEqual(self.cache.reused_frames, 3)
        self.assertEqual(len(outputs), 4)
        self.assertTrue(all(np.array_equal(np.asarray(outputs[0]), np.asarray(image)) for image in outputs[1:]))

    def test_single_changed_pixel_runs_model_and_only_last_frame_is_cached(self):
        self.cache.process(self.pixels, self.mask, self.settings)
        changed = self.pixels.copy()
        changed[5, 7, 2] -= 1
        output = self.cache.process(changed, self.mask, self.settings)
        self.assertEqual(self.model.calls, 2)
        self.assertEqual(np.asarray(output)[5, 7, 2], changed[5, 7, 2])
        self.cache.process(self.pixels, self.mask, self.settings)
        self.assertEqual(self.model.calls, 3)
        self.assertEqual(self.cache.reused_frames, 0)

    def test_mask_or_settings_change_never_reuses_previous_result(self):
        self.cache.process(self.pixels, self.mask, self.settings)
        other_mask = np.zeros_like(self.mask)
        other_mask[3:5, 5:7] = 255
        output = np.asarray(self.cache.process(self.pixels, other_mask, self.settings))
        self.assertEqual(self.model.calls, 2)
        self.assertTrue(np.array_equal(output[1, 2], self.pixels[1, 2]))
        self.assertTrue(np.array_equal(output[3, 5], [17, 91, 143]))
        self.settings["mode"] = "changed"
        self.cache.process(self.pixels, other_mask, self.settings)
        self.assertEqual(self.model.calls, 3)

    def test_snapshots_are_not_aliased_to_mutable_inputs_or_output(self):
        output = self.cache.process(self.pixels, self.mask, self.settings)
        output.putpixel((7, 5), (0, 0, 0))
        same = self.cache.process(self.pixels, self.mask, self.settings)
        self.assertEqual(same.getpixel((7, 5)), (220, 220, 220))
        self.assertEqual(self.model.calls, 1)
        self.pixels[0, 0, 0] = 219
        self.cache.process(self.pixels, self.mask, self.settings)
        self.assertEqual(self.model.calls, 2)
        self.mask[5, 7] = 255
        self.cache.process(self.pixels, self.mask, self.settings)
        self.assertEqual(self.model.calls, 3)
        self.settings["regions"][0]["x"] = 1
        self.cache.process(self.pixels, self.mask, self.settings)
        self.assertEqual(self.model.calls, 4)

    def test_caches_are_local_to_each_job(self):
        self.cache.process(self.pixels, self.mask, self.settings)
        another = LastFrameInpaintCache(self.model.run)
        another.process(self.pixels, self.mask, self.settings)
        self.assertEqual(self.model.calls, 2)
        self.assertEqual(self.cache.inferred_frames, 1)
        self.assertEqual(another.inferred_frames, 1)

    def test_real_inpaint_composite_keeps_unmasked_rgb_exact_before_encoding(self):
        class FakeOnnx:
            calls = 0
            def run(self, _outputs, inputs):
                self.calls += 1
                self_shape = inputs["image"].shape
                assert self_shape == (1,3,512,512)
                return [np.full(self_shape,173,dtype=np.float32)]
        model = FakeOnnx()
        cache = LastFrameInpaintCache(lambda pixels, mask: inpaint(pixels, model, mask))
        output = np.asarray(cache.process(self.pixels,self.mask,self.settings))
        self.assertTrue(np.array_equal(output[self.mask == 0],self.pixels[self.mask == 0]))
        self.assertTrue(np.all(output[self.mask > 0] == 173))
        cache.process(self.pixels,self.mask,self.settings)
        self.assertEqual(model.calls,1)


class EraseBudgetTest(unittest.TestCase):
    def setUp(self):
        self.limits = {"maxDuration": 300, "maxFrames": 18000,
                       "maxSourcePixels": 2560*1440, "maxOutputPixels": 3840*2160,
                       "maxTotalSourcePixels": 1920*1080*18000}
        self.source = {"width": 2560, "height": 1440, "duration": 30, "fps": 30}

    def test_2k_erase_fits_but_quality_keeps_original_pixel_cap(self):
        self.assertEqual(video_budget(self.source, {}, self.limits)[:2], (30, 900))
        with self.assertRaisesRegex(ValueError, "SOURCE_TOO_LARGE"):
            video_budget(self.source, {}, {**self.limits, "maxSourcePixels": 1920*1080})

    def test_4k_or_excessive_total_frame_pixels_are_rejected_before_inference(self):
        with self.assertRaisesRegex(ValueError, "SOURCE_TOO_LARGE"):
            video_budget({**self.source, "width": 3840, "height": 2160}, {}, self.limits)
        with self.assertRaisesRegex(ValueError, "TOO_MANY_FRAMES"):
            video_budget({**self.source, "duration": 300, "fps": 60}, {}, self.limits)
        with self.assertRaisesRegex(ValueError, "SOURCE_TOO_LONG"):
            video_budget({**self.source, "duration": 301}, {}, self.limits)
        self.assertEqual(video_budget({"width": 1920, "height": 1080, "duration": 300, "fps": 60}, {}, self.limits)[1], 18000)

    def test_2k_cache_keeps_only_one_source_mask_and_result(self):
        pixels = np.full((1440,2560,3), 90, dtype=np.uint8)
        mask = mask_regions(2560,1440,[{"unit":"normalized","x":.1,"y":.1,"width":.2,"height":.1}])
        model = FakeModel()
        cache = LastFrameInpaintCache(model.run)
        cache.process(pixels, mask, {})
        self.assertEqual(cache.previous_pixels.nbytes, 2560*1440*3)
        self.assertEqual(cache.previous_mask.nbytes, 2560*1440)
        self.assertEqual(cache.previous_result.size, (2560,1440))
        previous = weakref.ref(cache.previous_pixels)
        pixels[0,0,0] += 1
        cache.process(pixels, mask, {})
        self.assertIsNone(previous())
        self.assertEqual(model.calls, 2)


if __name__ == "__main__":
    unittest.main()
