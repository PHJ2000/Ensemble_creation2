"""Use the same offline hum-to-instrument engine without a display."""

from __future__ import annotations

import argparse
import base64
import json
from dataclasses import replace
from pathlib import Path

import soundfile as sf
import soxr

from atomic_output import write_output
from process_audio import RATE, AudioError, read_audio

from .catalog import INDEX, RANGES
from .example import TUNES, example
from .export import FORMATS, archive, audio, midi, project
from .listen import transcribe
from .play import perform
from .sampler import source
from .score import RHYTHMS, Score, ScoreError
from .song import MAX_PARTS, Song
from .song import VERSION as SONG_VERSION


def read_file(path, offset=None, seconds=None):
    """Only decode the selected excerpt. Never silently truncate a whole file."""
    with sf.SoundFile(path) as f:
        if not 8000 <= f.samplerate <= 192000 or f.channels > 8:
            raise ScoreError("8~192 kHz, 8채널 이하 파일을 사용하세요.")
        if offset is None and seconds is None and len(f) > 30 * f.samplerate:
            raise ScoreError(
                "30초보다 긴 녹음이에요. --start와 --seconds로 구간을 지정하세요."
            )
        start = 0 if offset is None else offset
        span = 30 if seconds is None else seconds
        if not 0 <= start < len(f) / f.samplerate or not 0.3 <= span <= 30:
            raise ScoreError("시작 초와 길이(0.3~30초)를 확인해 주세요.")
        f.seek(round(f.samplerate * start))
        x = f.read(round(span * f.samplerate), dtype="float32", always_2d=True).mean(
            axis=1
        )
        if len(x) < f.samplerate * 0.3:
            raise AudioError("length")
        return soxr.resample(x, f.samplerate, RATE)


def write(path, chunks, force):
    if path.exists() and not force:
        raise ScoreError("같은 이름이 있어요. 경로를 바꾸거나 --force를 사용하세요.")
    write_output(path, chunks, force=force)


def load_json(path):
    if path.stat().st_size > 2 * 1024 * 1024:
        raise ScoreError("프로젝트 파일 크기는 2 MiB까지 지원합니다.")
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save_song(args, kind):
    if args.with_hum or any(
        getattr(args, key) is not None
        for key in (
            "instrument",
            "register",
            "rhythm",
            "bpm",
            "ensemble",
            "expression",
            "snap",
            "follow",
        )
    ):
        raise ScoreError(
            "전체 곡에는 각 구절의 연주 설정만 씁니다. 원음과 일괄 연주 옵션은 빼 주세요."
        )
    paths = args.join or [args.song]
    if len(paths) > MAX_PARTS:
        raise ScoreError(f"한 번에 {MAX_PARTS}개까지 이을 수 있어요.")
    if any(
        p.resolve() == args.output.resolve()
        or (args.output.exists() and p.samefile(args.output))
        for p in paths
    ):
        raise ScoreError("입력과 출력 경로를 다르게 지정하세요.")
    if args.song:
        data = Song.parse(load_json(args.song)).data()
    else:
        data = {
            "version": SONG_VERSION,
            "sections": [
                {"score": Score.parse(load_json(p)).data(), "gap": args.gap or 0}
                for p in paths
            ],
        }
    if args.title:
        data["title"] = args.title
    song = Song.parse(data)
    write(args.output, [song.export(kind)], args.force)
    print(
        f"{song.title} · {len(song.sections)}구절 · {song.duration / 1000:.2f}초 · {args.output}"
    )


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="소리이음 · 허밍을 국악기로 연주합니다."
    )
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--example", choices=tuple(TUNES))
    mode.add_argument("--audio", type=Path, help="허밍 녹음 WAV, FLAC, MP3 등")
    mode.add_argument("--project", type=Path, help="편집한 .hum.json 프로젝트")
    mode.add_argument(
        "--join", type=Path, nargs="+", help="순서대로 이을 .hum.json 파일들"
    )
    mode.add_argument("--song", type=Path, help="여러 구절을 이은 .song.json 프로젝트")
    parser.add_argument("--gap", type=int, help="--join 구절 사이 쉼 (0~4000 ms)")
    mode.add_argument("--check", action="store_true", help="내장 국악기 파일 검사")
    parser.add_argument(
        "-o", "--output", type=Path, help="WAV, MP3, FLAC, MID, ZIP, JSON"
    )
    parser.add_argument("--instrument", choices=tuple(RANGES))
    parser.add_argument("--register", choices=["auto", "same", "up", "down"])
    parser.add_argument("--ensemble", choices=["solo", "pair", "group"])
    parser.add_argument("--rhythm", choices=tuple(RHYTHMS))
    parser.add_argument(
        "--follow",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="장단이 허밍 속도 변화를 따라가게 조절",
    )
    parser.add_argument(
        "--room", action="store_true", help="잔향에 끊기는 음을 줄여 허밍 분석"
    )
    parser.add_argument("--start", type=float)
    parser.add_argument("--seconds", type=float)
    parser.add_argument(
        "--with-hum", action="store_true", help="오디오 믹스에만 허밍 원음을 포함"
    )
    parser.add_argument("--bpm", type=int)
    parser.add_argument("--expression", type=int)
    parser.add_argument("--snap", type=int)
    parser.add_argument("--title")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args(argv)
    if args.gap is not None and not args.join:
        parser.error("--gap은 --join과 함께 사용하세요.")
    if args.room and not (args.audio or args.example):
        parser.error("--room은 --audio 또는 --example과 함께 사용하세요.")
    try:
        if args.check:
            for key in INDEX:
                source(key)
            print(
                f"국악기 {len(INDEX)}종 검사 통과 · {sum(len(v['slices']) for v in INDEX.values())}개 음원 조각"
            )
            return
        if not args.output:
            parser.error("-o 출력 경로를 지정하세요.")
        if not args.audio and (args.start is not None or args.seconds is not None):
            parser.error("--start와 --seconds는 --audio와 함께 사용하세요.")
        if (args.audio or args.project) and (
            args.audio or args.project
        ).resolve() == args.output.resolve():
            parser.error("입력과 출력 경로를 다르게 지정하세요.")
        kind = args.output.suffix.lower().lstrip(".")
        kind = {"json": "project", "zip": "pack", "midi": "mid"}.get(kind, kind)
        if kind not in FORMATS:
            parser.error("지원하는 확장자를 지정하세요.")
        if args.join or args.song:
            return save_song(args, kind)
        if kind in ("mid", "project") and args.with_hum:
            parser.error("오디오 파일과 ZIP에서 --with-hum을 사용할 수 있어요.")
        if args.project:
            data = load_json(args.project)
            score = Score.parse(data)
            x = None
            if args.with_hum:
                if not isinstance(data.get("audio"), str):
                    raise ScoreError("프로젝트에 원음이 없어요.")
                x = read_audio(base64.b64decode(data["audio"], validate=True))
        else:
            if args.example:
                x = example(args.example)
                title = TUNES[args.example][0]
            else:
                x = read_file(args.audio, args.start, args.seconds)
                title = "나의 허밍"
            take = transcribe(x, room=args.room)
            score = Score(take.duration, take.notes, take.bpm, title)
        changes = {
            key: getattr(args, key)
            for key in (
                "title",
                "instrument",
                "register",
                "rhythm",
                "bpm",
                "ensemble",
                "expression",
                "snap",
                "follow",
            )
            if getattr(args, key) is not None
        }
        score = Score.parse(replace(score, **changes).data())
        hum = x if args.with_hum else None
        if kind == "mid":
            chunks = [midi(score)]
        elif kind == "project":
            chunks = [project(score)]
        else:
            performance = perform(score)
            chunks = (
                archive(performance, hum)
                if kind == "pack"
                else [audio(performance.mix(hum), score, performance.events, kind)]
            )
        write(args.output, chunks, args.force)
        print(
            f"{score.title} · {len(score.notes)}음 · {INDEX[score.instrument]['name']} · {score.bpm} BPM · {args.output}"
        )
    except AudioError as exc:
        message = {
            "silent": "녹음 소리가 작아요.",
            "noNotes": "음높이를 찾지 못했어요.",
            "length": "0.3초 이상 녹음해 주세요.",
        }.get(str(exc), "녹음 파일을 확인해 주세요.")
        parser.exit(1, message + "\n")
    except (OSError, ValueError, RecursionError, sf.LibsndfileError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
