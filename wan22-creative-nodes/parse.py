"""Parse a local text file and print UTF-8 JSON."""
import argparse
import json
from pathlib import Path

from screenplay_parser import parse_screenplay


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    args = parser.parse_args()
    print(json.dumps(parse_screenplay(args.file.read_text(encoding="utf-8-sig")), ensure_ascii=False, indent=2))
