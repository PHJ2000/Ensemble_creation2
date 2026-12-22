"""Batch-friendly WAV to ensemble converter."""

from __future__ import annotations

import argparse
from pathlib import Path

from atomic_output import write_output
from demo import example
from g_midi import STYLES, VOICES, Practice, Project, arrange, bundle, render
from process_audio import AudioError, analyze, read_audio


def main(args=None):
    parser = argparse.ArgumentParser(
        description="소리이음 · PCM16 WAV에서 반주, 악기별 WAV, MIDI, CSV 생성"
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--wav", type=Path)
    source.add_argument("--demo", choices=["melody", "rhythm"])
    parser.add_argument("--output", required=True, type=Path, help="새 ZIP 파일 경로")
    parser.add_argument("--mode", choices=["auto", "rhythm", "melody"], default="auto")
    parser.add_argument("--style", choices=STYLES, default="folk")
    parser.add_argument("--bpm", type=int)
    parser.add_argument(
        "--count-in",
        choices=(4, 8),
        type=int,
        default=4,
        help="연습 반주를 시작하기 전 박자 수",
    )
    parser.add_argument(
        "--click", action="store_true", help="반주 중에도 박자 소리 유지"
    )
    parser.add_argument("--strength", type=int, default=45, help="잡음 감소 0~100")
    parser.add_argument("--snap", type=int, default=60, help="박자 보정 0~100")
    parser.add_argument(
        "--parts",
        choices=tuple(VOICES),
        nargs="+",
        default=["source", "guitar", "cello", "drum"],
    )
    opts = parser.parse_args(args)
    if opts.output.suffix.lower() != ".zip":
        parser.error("출력 경로에 .zip을 붙이세요.")
    if not 0 <= opts.strength <= 100 or not 0 <= opts.snap <= 100:
        parser.error("범위는 0~100입니다.")
    if opts.bpm is not None and not 50 <= opts.bpm <= 200:
        parser.error("범위는 50~200 BPM입니다.")
    try:
        if opts.demo:
            x = example(opts.demo)
        else:
            if not opts.wav.is_file() or opts.wav.stat().st_size > 12 * 1024 * 1024:
                raise AudioError("size")
            x = read_audio(opts.wav.read_bytes())
        result = analyze(x, opts.mode, opts.strength)
        data = result.data()
        data.update(
            bpm=opts.bpm or result.bpm,
            style=opts.style,
            snap=opts.snap,
            strength=opts.strength,
            levels={name: 75 if name in opts.parts else 0 for name in VOICES},
        )
        project = Project.parse(data, x)
        tracks = arrange(project)
        output, parts = render(project, tracks, x, True)
        data = bundle(
            project, tracks, output, parts, Practice(opts.count_in, opts.click)
        )
        write_output(opts.output, (data,))
        print(
            f"{project.mode} · {len(result.notes)}개 · {project.bpm} BPM · {opts.output}"
        )
    except FileExistsError:
        parser.error("같은 이름의 파일이 있어요. 새 이름을 지정하세요.")
    except (OSError, AudioError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
