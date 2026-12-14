"""Aligned offline tracking exports with recording attribution."""

from __future__ import annotations

import io
import json
import struct
import zipfile
from collections import defaultdict

import mido
import numpy as np
import soundfile as sf

from studio.export import Buffer, id3
from studio.interchange import CODEC
from studio.score import SR

from .arrange import arrange
from .catalog import INDEX, PROGRAM, attribution
from .score import DRUMS, RHYTHMS

FORMATS = {
    "wav": ("wav", "audio/wav"),
    "flac": ("flac", "audio/flac"),
    "mp3": ("mp3", "audio/mpeg"),
    "mid": ("mid", "audio/midi"),
    "pack": ("zip", "application/zip"),
    "project": ("hum.json", "application/json"),
}


def audio(stereo, score, events, kind="wav"):
    title = score.title
    source = attribution(events, True)
    out = io.BytesIO()
    params = {"format": kind.upper(), "samplerate": SR, "channels": 2}
    if kind == "mp3":
        params.update(subtype="MPEG_LAYER_III", compression_level=0.11)
    else:
        params.update(subtype="PCM_24")
    with sf.SoundFile(out, mode="w", **params) as writer:
        if kind != "mp3":
            writer.title = title
            writer.artist = "소리이음"
            writer.comment = source
        writer.write(stereo)
    return (id3(title, "소리이음", source) if kind == "mp3" else b"") + out.getvalue()


def preview(take):
    """One short header followed by planar little-endian PCM for live mixing."""
    n = len(take.stems["lead"])
    info = {
        "frames": n,
        "rate": SR,
        "buses": list(take.stems),
        "shift": take.score.shift(),
        "credit": attribution(take.events, True),
        "notes": [
            [e.start, e.duration, e.pitch] for e in take.events if e.bus == "lead"
        ],
        "accents": [e.start for e in take.events if e.patch == "janggu"],
    }
    raw = json.dumps(info, ensure_ascii=False, separators=(",", ":")).encode()
    raw += b" " * (len(raw) % 2)
    yield struct.pack("<I", len(raw)) + raw
    for data in take.stems.values():
        for side in data.T:
            yield np.rint(np.clip(side, -1, 1) * 32767).astype("<i2").tobytes()


def project(score):
    return (json.dumps(score.data(), ensure_ascii=False, indent=2) + "\n").encode()


def midi(score):
    """Absolute elapsed time and pitch bends. GM names are timbre hints only."""
    events = arrange(score)
    beats = RHYTHMS[score.rhythm]
    us = round(60_000_000 / score.bpm * (2 / 3 if beats else 1))
    file = mido.MidiFile(type=1, ticks_per_beat=960, charset="utf8")
    meta = mido.MetaMessage
    msg = mido.Message

    def tick(ms):
        return round(ms * 1000 * file.ticks_per_beat / us)

    def track(commands):
        line = mido.MidiTrack()
        last = 0
        for pos, priority, m in sorted(commands, key=lambda v: v[:2]):
            line.append(m.copy(time=pos - last))
            last = pos
        line.append(meta("end_of_track", time=max(0, tick(score.duration) - last)))
        file.tracks.append(line)

    track(
        [
            (0, 0, meta("track_name", name=score.title)),
            (0, 0, meta("set_tempo", tempo=us)),
            (
                0,
                0,
                meta(
                    "time_signature",
                    numerator=beats * 3 if beats else 4,
                    denominator=8 if beats else 4,
                    clocks_per_click=36 if beats else 24,
                ),
            ),
            (0, 0, meta("text", text=attribution(events))),
        ]
    )
    groups = defaultdict(list)
    for e in events:
        groups[e.bus, e.patch].append(e)
    channels = iter(range(9))
    for (bus, key), notes in sorted(
        groups.items(), key=lambda pair: pair[0][0] != "lead"
    ):
        drum = key in DRUMS
        channel = 9 if drum else next(channels)
        commands = [(0, 0, meta("track_name", name=INDEX[key]["name"] + " · " + bus))]
        if not drum:
            commands.append(
                (0, 0, msg("program_change", program=PROGRAM[key], channel=channel))
            )
            for control, value in (
                (101, 0),
                (100, 0),
                (6, 2),
                (38, 0),
                (101, 127),
                (100, 127),
            ):
                commands.append(
                    (
                        0,
                        0,
                        msg(
                            "control_change",
                            channel=channel,
                            control=control,
                            value=value,
                        ),
                    )
                )
        for i, e in enumerate(notes):
            start = tick(e.start)
            finish = tick(
                min(e.end, notes[i + 1].start if i + 1 < len(notes) else e.end)
            )
            finish = max(start + 1, finish)
            commands.extend(
                [
                    (
                        start,
                        4,
                        msg(
                            "note_on",
                            channel=channel,
                            note=e.pitch,
                            velocity=e.velocity,
                        ),
                    ),
                    (
                        finish,
                        1,
                        msg("note_off", channel=channel, note=e.pitch, velocity=0),
                    ),
                ]
            )
            if drum:
                commands.append((start, 2, meta("text", text=e.style)))
            elif e.curve:
                for j, c in enumerate(e.curve):
                    where = start + round(
                        (finish - start - 1) * j / max(1, len(e.curve) - 1)
                    )
                    bend = max(-8192, min(8191, round(8192 * c / 200)))
                    commands.append(
                        (where, 3, msg("pitchwheel", channel=channel, pitch=bend))
                    )
                commands.append(
                    (finish, 2, msg("pitchwheel", channel=channel, pitch=0))
                )
        track(commands)
    out = io.BytesIO()
    with CODEC:
        file.save(file=out)
    return out.getvalue()


def files(take, mix, with_hum):
    labels = {
        "lead": "주선율",
        "reply": "응답 선율",
        "base": "받침 선율",
        "drums": "장구와 북",
        "metal": "징과 꽹과리",
    }
    score = take.score
    content = [
        score.title,
        "소리이음 · 허밍 국악 연주",
        "",
        "mix.wav는 트랙별 음량이 적용된 44.1kHz 스테레오 24비트 파일입니다.",
        "허밍 원음이 믹스에 포함되어 있습니다."
        if with_hum
        else "원본 허밍 녹음은 포함되어 있지 않습니다.",
        "stems 폴더에는 시작 시각, 길이, 잔향을 맞춘 믹서 적용 전 악기 트랙이 있습니다.",
        "프로젝트에는 선율, 표현과 편성만 저장됩니다. 소리이음에서 다시 열 수 있습니다.",
        "MIDI에는 음정 곡선과 연주 시각이 들어 있습니다. 국악기 음색은 WAV에서 들을 수 있습니다.",
        "장단은 구조를 바탕으로 새로 만든 반주입니다.",
        "",
        *[f"{bus}.wav  {labels[bus]}  {score.mix[bus]}%" for bus in take.stems],
        "",
        "공개할 때 다음 출처를 함께 표시해 주세요.",
        attribution(take.events, True),
    ]
    yield "README.txt", ("\n".join(content) + "\n").encode()
    yield "project.hum.json", project(score)
    yield "gugak.mid", midi(score)
    yield "mix.wav", audio(mix, score, take.events)
    for bus, part in take.stems.items():
        yield (
            f"stems/{bus}.wav",
            audio(part, score, [e for e in take.events if e.bus == bus]),
        )


def archive(take, hum=None):
    mix = take.mix(hum)

    def chunks():
        stream = Buffer()
        with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as zf:
            for name, data in files(take, mix, hum is not None):
                zf.writestr(name, data)
                yield from stream.drain()
        yield from stream.drain()

    return chunks()
