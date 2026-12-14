"""Offline performance with the National Gugak Center single-note recordings."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

import numpy as np
import soundfile as sf
import soxr
from scipy import signal

from process_audio import RATE as INPUT_RATE
from studio.render import protect, put, room
from studio.samples import seat
from studio.score import SR, ScoreError

from .arrange import Event, arrange
from .catalog import INDEX, PLUCKED
from .prepare import BANK, RATE, digest
from .score import DEFAULT_MIX, DRUMS, Score

PAN = {"lead": 0, "reply": 0.27, "base": -0.28, "drums": -0.14, "metal": 0.24}
BALANCE = {"lead": 1.05, "reply": 0.62, "base": 0.67, "drums": 0.65, "metal": 0.46}
TRIM = {
    "haegeum": 0.68,
    "piri": 0.62,
    "danso": 0.86,
    "daegeum": 0.93,
    "geomungo": 1.22,
    "kkwaenggwari": 0.55,
    "ajaeng": 0.84,
    "jing": 0.55,
    "jwago": 1.2,
}
TAIL = 1650


@lru_cache(maxsize=16)
def source(patch):
    path = BANK / (patch + ".flac")
    if not path.is_file() or digest(path) != INDEX[patch]["sha256"]:
        raise ScoreError("국악기 음원을 읽지 못했어요. 소리이음을 다시 설치해 주세요.")
    audio, rate = sf.read(path, dtype="float32")
    if rate != RATE or audio.ndim != 1:
        raise ScoreError("국악기 음원 형식을 확인해 주세요.")
    audio.setflags(write=False)
    return audio


def sample_for(event):
    key = event.patch
    if key in DRUMS:
        style = event.style
    elif event.style == "bend" and key in ("gayageum", "daegeum", "geomungo"):
        style = "bend"
    elif event.velocity > 99 and key in ("gayageum", "haegeum"):
        style = "strong"
    elif event.velocity < 74 and key == "haegeum":
        style = "soft"
    else:
        style = "main"
    choices = [cut for cut in INDEX[key]["slices"] if cut[0] == style]
    return min(choices, key=lambda cut: abs(cut[1] - event.pitch))


@lru_cache(maxsize=192)
def _sample(patch, offset, count):
    raw = source(patch)[offset : offset + count]
    # Twice the sample rate keeps small, continuous pitch changes smooth.
    return soxr.resample(raw, RATE, RATE * 2)


@lru_cache(maxsize=112)
def _loop(patch, offset, count):
    """Find a phase-matched splice inside a bowed or blown sustain."""
    x = _sample(patch, offset, count)
    end = round(len(x) * 0.81)
    w = round(0.075 * RATE * 2)
    a = round(len(x) * 0.32)
    b = round(len(x) * 0.54)
    template = x[end - w : end]
    field = x[a : b + w]
    energy = np.r_[0.0, np.cumsum(field.astype(float) ** 2)]
    power = (energy[w:] - energy[:-w]) ** 0.5
    scores = signal.correlate(field, template, mode="valid", method="fft") / np.maximum(
        power, 0.001
    )
    start = a + np.argmax(scores)
    piece = x[start : end - w].copy()
    cross = np.sin(np.linspace(0, np.pi / 2, w)) ** 2
    piece[:w] = template * (1 - cross) + piece[:w] * cross
    return end - w, piece


def _extend(patch, offset, count, size):
    clip = _sample(patch, offset, count)
    if patch in PLUCKED or patch in DRUMS or size <= len(clip) * 0.8:
        return clip
    start, piece = _loop(patch, offset, count)
    return np.concatenate(
        (clip[:start], np.tile(piece, 1 + (size - start) // len(piece)))
    )


def interpolate(points, n):
    return np.interp(np.arange(n), np.linspace(0, n - 1, len(points)), points)


def voice(event):
    key = event.patch
    style, root, offset, count = sample_for(event)
    seconds = event.duration * 0.001
    drum = key in DRUMS
    struck = key in PLUCKED
    advance = 0 if drum else (9 if struck else min(30, event.duration * 0.16))
    release = 0 if drum else (min(0.78, 0.19 + seconds * 0.75) if struck else 0.082)
    ratio = 1.0 if drum else 2 ** ((event.pitch - root) / 12)
    speed = ratio * RATE * 2 / SR
    length = round(SR * (seconds + advance * 0.001))
    n = length + round(SR * release)
    if struck or drum:
        n = min(n, round(count * 2 / speed * 1.13))
    bends = event.curve
    if not drum and (
        bends or event.style == "slide" or event.style == "bend" and style != "bend"
    ):
        t = np.arange(n) / SR
        cents = (
            interpolate(bends, min(n, length)) if bends else np.zeros(min(n, length))
        )
        cents = np.pad(cents, (0, n - len(cents)), mode="edge")
        if event.style == "bend" and style != "bend":
            cents += (
                45
                * np.sin(2 * np.pi * (4.6 * t + 0.12 * t * t))
                * np.clip((t - 0.09) * 6, 0, 1)
            )
        positions = np.cumsum(np.exp2(cents / 1200)) * speed
        positions -= positions[0]
    else:
        positions = np.arange(n) * speed
    clip = _extend(key, offset, count, int(positions[-1]) + 2)
    if speed > 0.98:
        # Reject aliasing when playing well above the highest recorded note.
        clip = signal.sosfilt(signal.butter(6, 0.91 / speed, output="sos"), clip)
    if positions[-1] > len(clip) - 2:
        positions = positions[: np.searchsorted(positions, len(clip) - 2)]
    i = positions.astype(np.int32)
    y = (clip[i] + (clip[i + 1] - clip[i]) * (positions - i)).astype("float32")
    if event.levels and not struck:
        amp = interpolate(event.levels, min(length, len(y)))
        y[: len(amp)] *= 0.28 + 0.0072 * amp
        y[len(amp) :] *= 0.28 + 0.0072 * amp[-1]
    # A plucked string rings across the next onset. Wind and bow releases
    # overlap briefly so a legato phrase has no artificial clicks or gaps.
    off = min(len(y) // 2, max(round(0.016 * SR), len(y) - length))
    y[: min(len(y), 90)] *= np.linspace(0, 1, min(len(y), 90))
    if off:
        y[-off:] *= np.cos(np.linspace(0, np.pi / 2, off)) ** 2
    return y * ((event.velocity / 96) ** 1.12 * TRIM.get(key, 1.0)), round(
        advance * 0.001 * SR
    )


def stem(events, bus, n, space):
    y = np.zeros(n, np.float32)
    for e in events:
        if e.bus != bus:
            continue
        sound, pre = voice(e)
        put(y, sound, round(e.start * 0.001 * SR) - pre)
    # Tame the close microphone's most prominent bow / reed resonance.
    if bus in ("lead", "reply"):
        patch = next(e.patch for e in events if e.bus == bus)
        band = {
            "haegeum": (1590, 0.28),
            "piri": (3400, 0.27),
            "ajaeng": (2100, 0.19),
        }.get(patch)
        if band:
            bell = signal.iirpeak(band[0], 1.28, fs=SR)
            y -= signal.lfilter(*bell, y) * band[1]
    y *= BALANCE[bus]
    stereo = seat(y, PAN[bus])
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
            ref = soxr.resample(hum, INPUT_RATE, SR)
            if abs(len(ref) - self.score.duration * 0.001 * SR) > SR * 0.003:
                raise ScoreError("허밍 녹음과 프로젝트의 길이가 달라요.")
            scale = reference_gain(hum) * self.score.mix["hum"] / 100
            master[: len(ref)] += ref[:, None] * scale
        if not np.any(master):
            raise ScoreError("한 트랙 이상 음량을 올려 주세요.")
        return protect(master)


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


def monitor_bank(patch):
    """A mono bank for the optional headphone preview, never microphone audio."""
    import json
    import struct

    segments = []
    header = []
    for articulation, root, offset, count in INDEX[patch]["slices"]:
        if articulation != "main":
            continue
        loop = 0
        if patch in PLUCKED:
            y = source(patch)[offset : offset + count]
        else:
            prefix, period = _loop(patch, offset, count)
            continuous = np.concatenate(
                (_sample(patch, offset, count)[:prefix], period, period, period)
            )
            y = soxr.resample(continuous, 2 * RATE, RATE)
            loop = round((prefix + len(period)) * 0.5)
            y = y[: round((prefix + 2 * len(period)) * 0.5)]
        scaled = np.clip(y * (0.43 * TRIM.get(patch, 1)), -0.78, 0.78)
        segments.append(np.rint(32767 * scaled).astype("<i2").tobytes())
        header.append([root, len(y), loop])
    raw = json.dumps({"rate": RATE, "notes": header}).encode()
    raw += b" " * (len(raw) % 2)
    return struct.pack("<I", len(raw)) + raw + b"".join(segments)
