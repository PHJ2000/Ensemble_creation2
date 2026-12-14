"""Pitch-corrected, velocity-aware sampler for the VSCO 2 CE recordings."""

from __future__ import annotations

import json
import math
from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np
import soundfile as sf
import soxr
from scipy import signal

from .arrange import PATCHES
from .score import SR, ScoreError

CREDIT = "Versilian Studios Chamber Orchestra 2 · Community Edition (CC0)"
SOURCE = "https://versilian-studios.com/vsco-community/"
MANIFEST = Path(__file__).with_name("vsco.json")
SUSTAIN = {
    "violin",
    "viola",
    "cello",
    "contrabass",
    "horn",
    "trumpet",
    "flute",
    "oboe",
    "bassoon",
    "clarinet",
}
RING = {
    "kick": 1.3,
    "snare": 0.44,
    "swell": 2.9,
    "crash": 3.7,
    "timpani": 1.25,
    "harp": 0.67,
    "glock": 1.65,
    "piano": 0.32,
    "spiccato": 0.11,
}
TRIM = {
    "kick": 2.9,
    "snare": 2.1,
    "timpani": 1.65,
    "glock": 1.25,
    "piano": 1.32,
    "harp": 1.38,
    "violin-pizz": 1.55,
    "viola-pizz": 1.52,
    "cello-pizz": 1.6,
    "spiccato": 1.42,
    "crash": 1.34,
    "swell": 1.17,
}


@dataclass(frozen=True)
class Sample:
    patch: str
    center: int
    velocity: int
    onset: int
    cents: int
    path: str
    sha256: str


@lru_cache(maxsize=1)
def manifest():
    return tuple(
        Sample(*spec) for spec in json.loads(MANIFEST.read_text(encoding="utf-8"))
    )


def seat(x, pan, width=0.64):
    angle = (1 + pan) * math.pi * 0.25
    if x.ndim == 1:
        mid, side = x, 0
    else:
        mid = (x[:, 0] + x[:, 1]) * 0.5
        side = (x[:, 0] - x[:, 1]) * (0.5 * width)
    return np.column_stack(
        ((mid + side) * math.cos(angle), (mid - side) * math.sin(angle))
    ).astype("float32", copy=False)


def normalized(data, patch):
    """Level-match by the loud portion of the recording, without flattening its envelope."""
    highpass = 25 if patch in ("kick", "timpani", "contrabass", "piano") else 48
    sos = signal.butter(2, highpass, "highpass", fs=SR, output="sos").astype("float32")
    data = signal.sosfilt(sos, data, axis=0)
    width = SR // 50
    rows = data[: len(data) // width * width].reshape(-1, width, 2)
    rms = np.sqrt(np.mean(rows**2, axis=(1, 2)))
    peak = rms.max()
    if peak < 1e-7:
        raise ScoreError("악기 파일에 소리가 없어요. 음원을 다시 설치해 주세요.")
    level = peak
    if patch in SUSTAIN:
        # Some bowed p layers have a two-second swell. Seat their audible onset
        # near the downbeat, leaving a short lead-in and the original movement.
        attack = int(np.argmax(rms > peak * 0.39))
        start = min(120, max(0, attack - 4)) * width
        data = data[start:]
        level = np.quantile(rms[rms > peak * 0.25], 0.75)
    return (data * float(0.1 / level)).astype("float32")


def extend(data, wanted):
    """Equal-power overlap for long sustained notes when a shifted sample runs short."""
    if len(data) >= wanted:
        return data[:wanted].copy()
    out = np.zeros((wanted, 2), np.float32)
    span = min(SR // 6, len(data) // 8)
    size = len(data) * 2 // 3
    out[:size] = data[:size]
    while size < wanted:
        chunk = data[len(data) // 4 : len(data) * 2 // 3]
        angle = np.linspace(0, np.pi / 2, span, dtype="float32")[:, None]
        out[size - span : size] = out[size - span : size] * np.cos(angle) + chunk[
            :span
        ] * np.sin(angle)
        length = min(wanted - size, len(chunk) - span)
        out[size : size + length] = chunk[span : span + length]
        size += length
    return out


class Sampler:
    def __init__(self, root: Path):
        self.root = root
        self.bank = defaultdict(list)
        for sample in manifest():
            self.bank[sample.patch].append(sample)
        self.read = lru_cache(maxsize=72)(self._read)
        self.shift = lru_cache(maxsize=112)(self._shift)

    def choose(self, e, variant):
        def score(sample):
            return (
                abs(e.pitch - sample.center) + abs(e.velocity - sample.velocity) * 0.028
            )

        group = self.bank[e.patch]
        winner = min(group, key=score)
        twins = [
            s
            for s in group
            if s.center == winner.center and s.velocity == winner.velocity
        ]
        return twins[variant % len(twins)]

    def _read(self, sample):
        path = self.root / sample.path
        try:
            data, rate = sf.read(
                path, start=sample.onset, frames=SR * 7, dtype="float32", always_2d=True
            )
        except (OSError, RuntimeError) as err:
            raise ScoreError(
                f"{PATCHES[sample.patch][1]} 음원이 없거나 손상됐어요. 음원을 다시 설치해 주세요."
            ) from err
        if rate != SR or data.shape[1] != 2 or len(data) < SR // 10:
            raise ScoreError("악기 파일 형식을 확인해 주세요.")
        return normalized(data, sample.patch)

    def _shift(self, sample, pitch):
        data = self.read(sample)
        ratio = 2 ** ((pitch - sample.center - sample.cents / 100) / 12)
        if ratio == 1:
            return data
        # Cap the output even for notes far outside the sampled range.
        count = math.ceil(6 * SR * ratio)
        return soxr.resample(data[:count], SR * ratio, SR, quality="HQ")

    def play(self, e, step, variant):
        if PATCHES[e.patch][0] == "gugak":
            # Use the same offline sampler as the hum room. Importing it
            # lazily keeps the sound libraries independent at startup.
            from gugak.arrange import Event
            from gugak.catalog import PLUCKED
            from gugak.play import voice

            note = e.note
            key = e.patch
            curve = note.curve if note else ()
            style = "bend" if note and note.vibrato >= 63 else "follow"
            if note and note.slide:
                if not curve:
                    curve = (0,) * 16
                curve = tuple(
                    c + round(note.slide * max(0, 1 - i * 4 / len(curve)))
                    for i, c in enumerate(curve)
                )
            mono, early = voice(
                Event(
                    e.bus,
                    key,
                    0,
                    round(1000 * step * e.length),
                    e.pitch,
                    e.velocity,
                    style,
                    curve,
                )
            )
            lead = e.bus == "lead"
            gain = (0.79 if key == "geomungo" else 0.91 if key in PLUCKED else 0.81) * (
                1 if lead else 0.46
            )
            return seat(mono * gain, 0 if lead else 0.2), early
        sample = self.choose(e, variant)
        data = self.shift(sample, e.pitch)
        sustain = e.patch in SUSTAIN
        note_seconds = e.length * step
        release = RING.get(e.patch, 0.15 if sustain else 0.28)
        advance = 0
        if sustain:
            advance = min(0.068, note_seconds * 0.2)
            if e.bus in ("lead", "harmony"):
                release = min(0.085, note_seconds * 0.28)
        if e.patch == "swell":
            # Align the recorded crescendo's apex with the next section.
            advance = 1.44 - note_seconds
        duration = note_seconds + release + advance
        count = round(duration * SR)
        out = extend(data, count) if sustain else data[:count].copy()
        attack = min(len(out) // 4, round(SR * (0.029 if sustain else 0.0015)))
        out[:attack] *= np.linspace(0, 1, attack, dtype="float32")[:, None]
        tail = min(round(release * SR), len(out) // 2)
        out[-tail:] *= (
            np.cos(np.linspace(0, np.pi / 2, tail, dtype="float32"))[:, None] ** 2
        )
        if sustain and note_seconds > 0.56:
            # Subtle bow / breath arc across held notes.
            out *= np.interp(
                np.arange(len(out)), [0, 0.6 * len(out), len(out)], [0.84, 1.05, 0.9]
            ).astype("float32")[:, None]
        pan = PATCHES[e.patch][3]
        trim = PATCHES[e.patch][4] * TRIM.get(e.patch, 1)
        if e.bus == "lead":
            pan, trim = 0, 1.47 * TRIM.get(e.patch, 1)
        elif e.bus == "harmony":
            pan, trim = 0.18, 0.69
        out *= trim * (e.velocity / 94) ** 1.34
        return seat(out, pan), round(advance * SR)
