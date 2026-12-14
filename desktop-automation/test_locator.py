import unittest
from PIL import Image, ImageDraw
from locator import ImageEngine


class LocatorTest(unittest.TestCase):
    def test_pattern(self):
        image = Image.new("RGB", (160, 120), "white")
        target = Image.new("RGB", (30, 20), "navy")
        pen = ImageDraw.Draw(target)
        pen.rectangle((3, 4, 17, 17), fill="gold")
        pen.ellipse((19, 4, 26, 11), fill="red")
        image.paste(target, (50, 40))
        for locate in (ImageEngine.match_template, ImageEngine.match_multiscale):
            match = locate(image, target)
            self.assertIsNotNone(match)
            self.assertEqual(match[:2], (65, 50))
        self.assertIsNone(ImageEngine.match_template(target, image))
        self.assertIsNone(ImageEngine.match_edges(target, image))

    def test_flat_color(self):
        image = Image.new("RGB", (50, 50), "gray")
        self.assertIsNone(ImageEngine.match_template(image, image))
        self.assertIsNone(ImageEngine.match_multiscale(image, image))
