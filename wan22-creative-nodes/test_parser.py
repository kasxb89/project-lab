import unittest
from pathlib import Path

from screenplay_parser import parse_screenplay


class StoryboardTest(unittest.TestCase):
    def test_example(self):
        board = parse_screenplay(Path(__file__).with_name("example.txt").read_text(encoding="utf-8"))
        self.assertEqual(len(board["shots"]), 2)
        self.assertEqual(board["episodes"][0]["duration_seconds"], 8)
        self.assertIn("小满", board["shots"][1]["characters"])
        for shot in board["shots"]:
            self.assertEqual(shot["frames"] % 4, 1)

    def test_blank(self):
        self.assertEqual(parse_screenplay("")["shots"], [])
