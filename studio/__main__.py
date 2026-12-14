"""Repeatable, offline command-line composition and export."""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path

from .compose import compose
from .examples import SCORES, example
from .export import FORMATS, NOTATION, archive, export_take, notation
from .interchange import from_hum
from .render import Renderer
from .score import LEADS, STYLES, ScoreError, Song
from .songwriting import sing_along


def save(song, path, kind, force=False):
    if path.exists() and not force:
        raise ScoreError(
            "같은 파일이 있어요. 출력 경로를 바꾸거나 --force를 사용하세요."
        )
    if kind in NOTATION:
        chunks = [notation(song, kind)]
    else:

        def progress(stage, done, count):
            if not done or done == count or stage == "vocal":
                print(f"{stage} {done}/{count}", file=sys.stderr, flush=True)

        take = Renderer().render(song, progress)
        chunks = (
            archive(take, song) if kind == "pack" else [export_take(take, song, kind)]
        )
    with tempfile.TemporaryDirectory(dir=path.parent) as work:
        tmp = Path(work) / "out"
        with tmp.open("wb") as f:
            for chunk in chunks:
                f.write(chunk)
        if force:
            os.replace(tmp, path)
        else:
            os.link(tmp, path)
    print(path)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="소리이음 · 가사 작곡과 로컬 음원 합성"
    )
    arg = parser.add_mutually_exclusive_group(required=True)
    arg.add_argument("--example", choices=tuple(SCORES))
    arg.add_argument("--project", type=Path)
    arg.add_argument("--lyrics", type=Path, help="한글 가사 UTF-8 텍스트")
    arg.add_argument("--instrumental", action="store_true")
    parser.add_argument("-o", "--output", type=Path, required=True)
    parser.add_argument("--format", choices=tuple(FORMATS))
    parser.add_argument(
        "--sing", type=Path, help="--project나 --example 선율에 붙일 한글 가사 TXT"
    )
    parser.add_argument(
        "--keep-instrument",
        action="store_true",
        help="--sing에 국악기 반주를 함께 유지",
    )
    parser.add_argument("--title", default="제목 없는 곡")
    parser.add_argument("--style", choices=STYLES, default="film")
    parser.add_argument("--lead", choices=LEADS)
    parser.add_argument("--key", type=int, default=0, help="C=0, C♯=1, … B=11")
    parser.add_argument("--minor", action="store_true")
    parser.add_argument("--tempo", type=int, default=100)
    parser.add_argument("--meter", type=int, default=4)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.keep_instrument and not args.sing:
            parser.error("--keep-instrument는 --sing과 함께 사용하세요.")
        if args.sing and not (args.project or args.example):
            parser.error("--sing은 --project나 --example과 함께 사용하세요.")
        input_path = args.project or args.lyrics
        if input_path:
            if input_path.resolve() == args.output.resolve():
                raise ScoreError("입력과 출력 경로를 다르게 지정하세요.")
            if input_path.stat().st_size > 2 * 1024 * 1024:
                raise ScoreError("입력 파일은 최대 2MB까지 읽을 수 있어요.")
        if args.project:
            data = json.loads(args.project.read_text(encoding="utf-8-sig"))
            if isinstance(data, dict) and data.get("version") == "sorieum-hum-1":
                song = from_hum({"score": data})
            else:
                song = Song.parse(data)
        elif args.example:
            song = example(args.example)
        else:
            text = args.lyrics.read_text(encoding="utf-8-sig") if args.lyrics else ""
            song = compose(
                {
                    "lyrics": text,
                    "title": args.title,
                    "style": args.style,
                    "tempo": args.tempo,
                    "key": args.key,
                    "minor": args.minor,
                    "meter": args.meter,
                    "seed": args.seed,
                    "lead": args.lead or ("violin" if args.instrumental else "singer"),
                }
            )
        if args.sing:
            if (
                args.sing.resolve() == args.output.resolve()
                or args.sing.stat().st_size > 16384
            ):
                raise ScoreError("가사 입력 경로 또는 파일 크기를 확인해 주세요.")
            song = sing_along(
                song, args.sing.read_text(encoding="utf-8-sig"), args.keep_instrument
            )
        suffix = args.output.suffix.lower().lstrip(".")
        kind = args.format or {
            "musicxml": "xml",
            "json": "project",
            "zip": "pack",
            "midi": "mid",
        }.get(suffix, suffix)
        if kind not in FORMATS:
            raise ScoreError("지원하는 확장자를 사용하거나 --format을 지정하세요.")
        save(song, args.output, kind, args.force)
    except (ValueError, RecursionError, OSError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
