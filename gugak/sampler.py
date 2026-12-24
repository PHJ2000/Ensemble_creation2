"""Recorded Korean instruments for both humming and composed notes."""

from functools import lru_cache

import numpy as np
import soundfile as sf
import soxr
from scipy import signal

from studio.score import SR, ScoreError

from .bank_info import BANK, RATE, digest
from .catalog import INDEX, PLUCKED
from .score import DRUMS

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


def attack_advance(event, samples, pre, gap):
    """Compensate the recorded run-up without cutting off the grace stroke.

    Use the same threshold on the actual playback slice, including a
    plucked string's original speed. Never use the slow peak of a bow
    or a breath to pull that note ahead of its neighbours.
    """
    if event.patch not in PLUCKED and event.patch not in DRUMS:
        return pre
    block = round(SR * 0.002)
    blocks = min(len(samples) // block, 112)
    if not blocks:
        return pre
    segment = samples[: blocks * block].reshape(blocks, block)
    energy = np.einsum("ij,ij->i", segment, segment)
    at = int(np.argmax(energy >= np.max(energy) * 0.13)) * block
    # A gideok contains a quiet stroke before its full accent. Allow
    # this longer preparation only when it fits before the beat.
    limit = 165 if event.style.startswith("gideok") else 36
    available = round(min(limit, event.start, gap * 0.62) * SR / 1000)
    return min(available, max(pre, at - round(0.003 * SR)))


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
