"""Offline performance with the National Gugak Center single-note recordings."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import soxr
from scipy import signal

from process_audio import RATE as INPUT_RATE
from studio.dsp import protect, put, room, seat
from studio.score import SR, ScoreError

from .arrange import Event, arrange
from .sampler import attack_advance, voice
from .score import DEFAULT_MIX, Score

PAN = {"lead": 0, "reply": 0.27, "base": -0.28, "drums": -0.14, "metal": 0.24}
BALANCE = {"lead": 1.05, "reply": 0.62, "base": 0.67, "drums": 0.65, "metal": 0.46}
TAIL = 1650


def stem(events, bus, n, space, *, center=False, align=False):
    y = np.zeros(n, np.float32)
    previous = -1000
    for e in events:
        if e.bus != bus:
            continue
        sound, pre = voice(e)
        if align:
            pre = attack_advance(e, sound, pre, e.start - previous)
            previous = e.start
        put(y, sound, round(e.start * 0.001 * SR) - pre)
    # Tame the close microphone's most prominent bow / reed resonance.
    if center or bus in ("lead", "reply"):
        patch = next(e.patch for e in events if e.bus == bus)
        band = {
            "haegeum": (1590, 0.28),
            "piri": (3400, 0.27),
            "ajaeng": (2100, 0.19),
        }.get(patch)
        if band:
            bell = signal.iirpeak(band[0], 1.28, fs=SR)
            y -= signal.lfilter(*bell, y) * band[1]
    if not center:
        y *= BALANCE[bus]
    return finish_stem(seat(y, 0 if center else PAN[bus]), y, space)


def finish_stem(stereo, y, space):
    n = len(stereo)
    if space:
        impulse = room("chamber")
        for ch in (0, 1):
            reflections = signal.oaconvolve(y, impulse[:, ch])
            stereo[:, ch] += reflections[:n] * (space * 0.0053)
    stereo[:120] *= np.linspace(0, 1, 120)[:, None]
    stereo[-SR // 4 :] *= np.linspace(1, 0, SR // 4)[:, None]
    return stereo


@dataclass
class Performance:
    score: Score
    events: list[Event]
    stems: dict[str, np.ndarray]

    def mix(self, hum=None, only=None):
        master = np.zeros_like(self.stems["lead"])
        for bus, stereo in self.stems.items():
            if only and bus != only:
                continue
            master += stereo * (self.score.mix[bus] / 100)
        if hum is not None:
            ref = reference(hum, self.score.duration)
            master[: len(ref)] += ref[:, None] * (self.score.mix["hum"] / 100)
        if not np.any(master):
            raise ScoreError("한 트랙 이상 음량을 올려 주세요.")
        return protect(master)


def reference(hum, duration):
    ref = soxr.resample(hum, INPUT_RATE, SR)
    if abs(len(ref) - duration * 0.001 * SR) > SR * 0.003:
        raise ScoreError("허밍 녹음과 프로젝트의 길이가 달라요.")
    return ref * reference_gain(hum)


def reference_gain(samples):
    return min(
        10,
        0.64 / max(0.0001, float(abs(samples).max())),
        0.095 / max(0.0001, float(np.mean(samples**2) ** 0.5)),
    )


def activity_level(data):
    """Measure active, frequency-weighted blocks, excluding lead-in and rests."""
    mono = data.mean(axis=1)
    # Light high shelf. The live mixer must not jump in loudness when the
    # player moves from a short pluck to a much brighter sustained reed.
    high = signal.butter(1, 1750, fs=SR, btype="highpass", output="sos").astype("f")
    weighted = mono + 0.57 * signal.sosfilt(high, mono)
    n = round(SR * 0.10)
    energy = np.mean(
        np.pad(weighted**2, (0, (-len(weighted)) % n)).reshape(-1, n), axis=1
    )
    windows = np.convolve(energy, np.ones(4) * 0.25, mode="valid")
    return (
        np.sqrt(np.mean(windows[windows > max(1e-13, 0.1 * np.mean(windows))]))
        if windows.max() > 1e-13
        else 0.0
    )


def perform(score):
    events = arrange(score)
    count = round(SR * (score.duration + TAIL) * 0.001)
    stems = {
        bus: stem(events, bus, count, score.space)
        for bus in PAN
        if any(e.bus == bus for e in events)
    }
    # One shared attenuation maintains the balance when exported tracks are summed.
    master = sum(stems.values())
    peak = max(float(abs(s).max()) for s in (*stems.values(), master))
    if not peak > 1e-7 or not np.isfinite(peak):
        raise ScoreError("연주할 음표가 없어요.")
    reference = sum(s * (DEFAULT_MIX[name] / 100) for name, s in stems.items())
    gain = min(0.94 / peak, 0.093 / max(0.001, float(activity_level(reference))), 3.5)
    for part in stems.values():
        part *= gain
    return Performance(score, events, stems)
