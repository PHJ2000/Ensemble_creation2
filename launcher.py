"""Entrypoint for a self-contained desktop package."""

import argparse
import os
import sys
import threading

from app import run
from cli import main

if __name__ == "__main__":
    if sys.argv[1:2] == ["--assets"]:
        from studio.assets import main as assets_main

        assets_main(sys.argv[2:])
    elif sys.argv[1:2] == ["--hum-cli"]:
        from gugak.__main__ import main as hum_main

        hum_main(sys.argv[2:])
    elif sys.argv[1:2] == ["--studio-cli"]:
        from studio.__main__ import main as studio_main

        studio_main(sys.argv[2:])
    elif sys.argv[1:2] == ["--cli"]:
        main(sys.argv[2:])
    else:
        parser = argparse.ArgumentParser(
            description="소리이음 · 허밍으로 시작하는 국악 연주",
            epilog="세부 도움말은 --hum-cli --help, --studio-cli --help, --assets --help, --cli --help로 확인하세요.",
        )
        parser.add_argument("--no-browser", action="store_true")
        parser.add_argument(
            "--port", type=int, default=0, help="0이면 사용 가능한 포트를 선택합니다."
        )
        screen = parser.add_mutually_exclusive_group()
        screen.add_argument(
            "--record", action="store_true", help="기존 다국어 녹음실을 엽니다."
        )
        screen.add_argument(
            "--studio", action="store_true", help="작곡 스튜디오를 엽니다."
        )
        parser.add_argument("--managed", action="store_true", help=argparse.SUPPRESS)
        args = parser.parse_args()
        if args.managed:
            # The GTK host closes stdin on exit, including abnormal termination.
            def watch_host():
                sys.stdin.buffer.read(1)
                os._exit(0)

            threading.Thread(target=watch_host, daemon=True).start()
        if not 0 <= args.port <= 65535:
            parser.error("포트 범위를 확인하세요.")
        run(args.port, not args.no_browser, args.studio, args.record)
