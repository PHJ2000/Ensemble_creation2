"""Aligned offline tracking exports with recording attribution."""

from __future__ import annotations

import io
import json
import struct
from collections import defaultdict

import mido
import numpy as np
import soundfile as sf

from studio.media import id3, zip_chunks
from studio.midi_io import add_track, midi_bytes
from studio.score import SR

from .arrange import arrange
from .catalog import INDEX, PROGRAM, attribution
from .score import RHYTHMS

FORMATS = {
    "wav": ("wav", "audio/wav"),
    "flac": ("flac", "audio/flac"),
    "mp3": ("mp3", "audio/mpeg"),
    "mid": ("mid", "audio/midi"),
    "pack": ("zip", "application/zip"),
    "project": ("hum.json", "application/json"),
}


def audio(stereo, score, events, kind="wav", *, credits=None):
    title = score.title
    source = attribution(events, True) if credits is None else credits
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
    info = {
        "shift": take.score.shift(),
        "credit": attribution(take.events, True),
        "notes": [
            [e.start, e.duration, e.pitch] for e in take.events if e.bus == "lead"
        ],
        "accents": [e.start for e in take.events if e.patch == "janggu"],
    }
    return stream_tracks(take.stems, info)


def stream_tracks(stems, metadata, *, frames=None, buses=None):
    # A partial preview may send no PCM at all (e.g. only track order changed).
    info = {
        **metadata,
        "frames": len(stems["lead"]) if frames is None else frames,
        "rate": SR,
        "buses": list(stems) if buses is None else buses,
    }
    raw = json.dumps(info, ensure_ascii=False, separators=(",", ":")).encode()
    raw += b" " * (len(raw) % 2)
    yield struct.pack("<I", len(raw)) + raw
    for data in stems.values():
        for side in data.T:
            yield np.rint(np.clip(side, -1, 1) * 32767).astype("<i2").tobytes()


def project(score):
    return (json.dumps(score.data(), ensure_ascii=False, indent=2) + "\n").encode()


def midi(score):
    return timeline_midi(score.title, [(score, 0)], markers=False)


def timeline_midi(title, parts, *, markers):
    """Retain each section's local tempo, meter and pitch bends on one timeline."""
    file = mido.MidiFile(type=1, ticks_per_beat=960, charset="utf8")
    meta = mido.MetaMessage
    header = [(0, 0, meta("track_name", name=title))]
    offset = 0
    all_events = []
    for index, (score, gap) in enumerate(parts, 1):
        events = arrange(score)
        all_events.extend(events)
        beats = RHYTHMS[score.rhythm]
        us = round(60_000_000 / score.bpm * (2 / 3 if beats else 1))
        header.extend(
            [
                (offset, 0, meta("set_tempo", tempo=us)),
                (
                    offset,
                    0,
                    meta(
                        "time_signature",
                        numerator=beats * 3 if beats else 4,
                        denominator=8 if beats else 4,
                        clocks_per_click=36 if beats else 24,
                    ),
                ),
            ]
        )
        if markers:
            header.append((offset, 0, meta("marker", text=f"{index}. {score.title}")))
        length = score.duration + (gap if index < len(parts) else 0)
        offset = _tracks(file, events, offset, us, length, markers)
    header.append((0, 0, meta("text", text=attribution(all_events))))
    add_track(file, header, offset)
    file.tracks.insert(0, file.tracks.pop())
    return midi_bytes(file)


def _tracks(file, events, offset, us, length, bounded, *, desks=None):
    meta = mido.MetaMessage
    msg = mido.Message

    def tick(ms):
        return offset + round(ms * 1000 * file.ticks_per_beat / us)

    end_tick = tick(length)
    groups = defaultdict(list)
    for e in events:
        groups[e.bus, e.patch].append(e)
    channels = (i for i in range(16) if i != 9)
    for (bus, key), notes in sorted(
        groups.items(), key=lambda pair: pair[0][0] != "lead"
    ):
        if desks is None:
            label = INDEX[key]["name"] + " · " + bus
            program = PROGRAM.get(key)
        else:
            label, program, gain, pan = desks[bus]
        drum = program is None
        channel = 9 if drum else next(channels)
        commands = [(0, 0, meta("track_name", name=label))]
        if not drum:
            if desks is not None:
                for control, value in (
                    (7, round(127 * gain / 120)),
                    (10, round(127 * (pan + 100) / 200)),
                ):
                    commands.append(
                        (
                            offset,
                            0,
                            msg(
                                "control_change",
                                control=control,
                                value=value,
                                channel=channel,
                            ),
                        )
                    )
            commands.append(
                (
                    offset,
                    0,
                    msg("program_change", program=program, channel=channel),
                )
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
                        offset,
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
            if bounded:
                # Reset bends and release notes before the next patch change.
                start = min(start, end_tick - 1)
                finish = min(finish, end_tick)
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
        add_track(file, commands, end_tick, allow_tail=True)
    return end_tick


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
    return zip_chunks(files(take, mix, hum is not None))
