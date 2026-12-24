"""Aligned, individually named stems and multitrack transcription exports."""

from __future__ import annotations

import json

import mido

from studio.dsp import protect
from studio.media import zip_chunks
from studio.midi_io import add_track, midi_bytes
from studio.patches import PATCHES
from studio.score import ScoreError

from .band import INSTRUMENTS, PERCUSSION, bus
from .export import FORMATS as HUM_FORMATS
from .export import _tracks, audio
from .parts import attribution
from .score import RHYTHMS

FORMATS = {
    **HUM_FORMATS,
    "project": ("band.json", "application/json"),
    "stem": ("wav", "audio/wav"),
    "part": HUM_FORMATS["mid"],
}


def project(band):
    return (
        json.dumps(band.data(), ensure_ascii=False, separators=(",", ":")) + "\n"
    ).encode()


def midi(plan, selected=None):
    band = plan.band
    events = plan.events(band.audible if selected is None else selected)
    if not events:
        raise ScoreError(
            "MIDI에 담을 음표가 없어요. 트랙의 음소거와 음량을 확인하세요."
        )
    desks = {}
    for i, layer in enumerate(band.layers):
        label = f"{i + 1:02} {layer.label}"
        program = None if layer.patch in PERCUSSION else PATCHES[layer.patch][2]
        desks[bus(i)] = (label, program, layer.gain, layer.pan)
    file = mido.MidiFile(type=1, ticks_per_beat=960, charset="utf8")
    meter = RHYTHMS[band.reference.rhythm]
    tempo = round(60_000_000 / band.reference.bpm * (2 / 3 if meter else 1))
    meta = mido.MetaMessage
    end = _tracks(file, events, 0, tempo, plan.duration, False, desks=desks)
    add_track(
        file,
        [
            (0, 0, meta("track_name", name=band.title)),
            (0, 0, meta("set_tempo", tempo=tempo)),
            (
                0,
                0,
                meta(
                    "time_signature",
                    numerator=meter * 3 if meter else 4,
                    denominator=8 if meter else 4,
                    clocks_per_click=36 if meter else 24,
                ),
            ),
            (0, 0, meta("text", text=attribution(events))),
        ],
        end,
    )
    file.tracks.insert(0, file.tracks.pop())
    return midi_bytes(file)


def stem(take, index):
    plan = take.plan
    events = plan.parts[index]
    layer = plan.band.layers[index]
    if not events:
        raise ScoreError("이 트랙은 현재 쉬고 있어요. 역할이나 장단을 바꿔 보세요.")
    # An individual stem is independent of solo and mute. A fader at zero
    # still has a recoverable track in the project pack.
    data = take.layer(index) if layer.gain else take.audio[bus(index)].copy()
    return audio(protect(data), plan.band, events, credits=attribution(events, True))


def export(take, kind, *, hum=None, level=0):
    plan = take.plan
    band = plan.band
    full = plan.events()
    audible = plan.events(band.audible)
    mix = take.mix(hum, level)
    if kind != "pack":
        return audio(mix, band, audible, kind, credits=attribution(audible, True))

    def files():
        yield "mix.wav", audio(mix, band, audible, credits=attribution(audible, True))
        yield "project.band.json", project(band)
        yield "tracks.mid", midi(plan, range(len(band.layers)))
        yield "CREDITS.txt", (attribution(full, True) + "\n").encode()
        listing = []
        for i, layer in enumerate(band.layers):
            name = f"{i + 1:02}-{INSTRUMENTS[layer.patch]}"
            if plan.parts[i]:
                yield f"tracks/{name}.wav", stem(take, i)
                yield f"midi/{name}.mid", midi(plan, [i])
            status = (
                "허밍 대기"
                if layer.role == "empty"
                else "반주 꺼짐"
                if not band.enabled(layer)
                else "쉼"
                if not plan.parts[i]
                else "믹스 포함"
                if i in band.audible
                else "믹스 제외"
            )
            listing.append(f"{name} · {layer.label} · {status}")
        if hum is not None and level:
            listing.append("믹스에 주선율 허밍 원음 포함")
        yield "TRACKS.txt", ("\n".join(listing) + "\n").encode()

    return zip_chunks(files())
