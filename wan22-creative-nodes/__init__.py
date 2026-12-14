"""Read a Chinese screenplay directly in a ComfyUI text workflow."""
import json

from .screenplay_parser import parse_screenplay


class Screenplay:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"text": ("STRING", {"multiline": True, "default": ""})}}

    CATEGORY = "storyboard"
    FUNCTION = "parse"
    RETURN_TYPES = ("STRING", "INT")
    RETURN_NAMES = ("storyboard", "shot_count")

    def parse(self, text):
        board = parse_screenplay(text)
        return json.dumps(board, ensure_ascii=False, indent=2), len(board["shots"])


NODE_CLASS_MAPPINGS = {"LocalScreenplayParser": Screenplay}
NODE_DISPLAY_NAME_MAPPINGS = {"LocalScreenplayParser": "中文剧本转分镜"}
