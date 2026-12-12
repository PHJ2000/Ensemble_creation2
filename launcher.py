"""Entrypoint for a self-contained desktop package."""

import argparse
import sys

from app import run
from cli import main

if __name__ == "__main__":
    if sys.argv[1:2] == ["--cli"]:
        main(sys.argv[2:])
    else:
        parser = argparse.ArgumentParser(description="소리이음 · 개인용 편곡 스튜디오")
        parser.add_argument("--no-browser", action="store_true")
        parser.add_argument(
            "--port", type=int, default=0, help="0이면 사용 가능한 포트를 선택합니다."
        )
        args = parser.parse_args()
        if not 0 <= args.port <= 65535:
            parser.error("포트 범위를 확인하세요.")
        run(args.port, not args.no_browser)
