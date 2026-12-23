"""Short, monophonic melody and percussion analysis, with no file-system state."""

from __future__ import annotations

import io
import math
import struct
import wave
from collections.abc import Callable
from dataclasses import asdict, dataclass

import numpy as np

RATE = 22050
MAX_SECONDS = 30
LIMIT = RATE * MAX_SECONDS
MAX_EVENTS = 240


class AudioError(ValueError):
    """Expected input error. Only machine-readable codes cross the HTTP boundary."""


@dataclass(frozen=True)
class Note:
    start: int  # milliseconds
    duration: int
    pitch: int
    velocity: int


@dataclass
class Analysis:
    mode: str
    bpm: int
    tonic: int
    scale: str
    duration: int
    notes: list[Note]
    confidence: float
    clipped: bool

    def data(self):
        return asdict(self)


def read_audio(data: bytes) -> np.ndarray:
    """Decode bounded PCM16 WAV, retaining no filename and never resolving paths."""
    if not isinstance(data, bytes) or len(data) > 12 * 1024 * 1024:
        raise AudioError("size")
    try:
        with wave.open(io.BytesIO(data), "rb") as f:
            n, channels, rate = f.getnframes(), f.getnchannels(), f.getframerate()
            if (
                channels not in (1, 2)
                or f.getsampwidth() != 2
                or not 8000 <= rate <= 96000
            ):
                raise AudioError("wav")
            if n < rate * 0.3 or n > MAX_SECONDS * rate:
                raise AudioError("length")
            buf = f.readframes(n)
            if len(buf) != n * channels * 2:
                raise AudioError("wav")
    except (
        wave.Error,
        struct.error,
        EOFError,
        OverflowError,
        OSError,
        IndexError,
    ) as error:
        raise AudioError("wav") from error
    samples = (
        np.frombuffer(buf, dtype="<i2")
        .astype(np.float32)
        .reshape(-1, channels)
        .mean(axis=1)
        / 32768
    )
    if rate != RATE:
        samples = np.interp(
            np.arange(round(n * RATE / rate)) * rate / RATE, np.arange(n), samples
        ).astype(np.float32)
    return samples


def write_audio(samples: np.ndarray) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as f:
        f.setnchannels(1 if samples.ndim == 1 else samples.shape[1])
        f.setsampwidth(2)
        f.setframerate(RATE)
        f.writeframes(np.round(np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    return out.getvalue()


def reduce_noise(
    samples: np.ndarray,
    strength: int = 45,
    *,
    refine_floor: Callable[[np.ndarray, np.ndarray, int], np.ndarray] | None = None,
) -> np.ndarray:
    """Estimate background from quiet frames and apply a soft spectral gate."""
    if not strength:
        return samples.copy()

    def gain_for(frames, spectrum):
        magnitude = np.abs(spectrum)
        rms = np.sqrt(np.mean(frames**2, axis=1))
        # Cap attenuation for sustained instruments without any clear room tone.
        quiet = magnitude[rms <= np.quantile(rms, 0.16)]
        noise = np.median(quiet, axis=0)
        if refine_floor is not None:
            noise = refine_floor(magnitude, noise, len(window) // 4)
        floor = 0.13
        reduce = np.minimum(1.5 * noise / (magnitude + 1e-6), 1 - floor)
        gain = 1 - strength * 0.01 * reduce
        gain[:, :2] *= 1 - strength * 0.008
        return gain

    window = np.sqrt(np.hanning(1024)).astype(np.float32)
    return filter_spectrum(samples, window, gain_for)


def filter_spectrum(samples: np.ndarray, window: np.ndarray, gain_for) -> np.ndarray:
    """Filter overlapping frames, preserving alignment and the original length."""
    size = len(window)
    if size < 4 or size % 4:
        raise ValueError("Window length must be a multiple of four")
    hop = size // 4
    padded = np.pad(samples, (size, size * 2))
    frames = np.lib.stride_tricks.sliding_window_view(padded, size)[::hop]
    spectrum = np.fft.rfft(frames * window, axis=-1)
    gain = gain_for(frames, spectrum)
    clean = np.fft.irfft(spectrum * gain, axis=-1).astype(np.float32) * window
    out = np.zeros_like(padded)
    weights = np.zeros_like(padded)
    w = window**2
    for i in range(size // hop):
        blocks = clean[i :: size // hop]
        section = slice(i * hop, i * hop + blocks.size)
        out[section] += blocks.ravel()
        weights[section].reshape(-1, size)[:] += w
    body = slice(size, size + len(samples))
    return (out[body] / np.maximum(0.01, weights[body])).astype(np.float32)


def _power(samples, hop):
    return np.sqrt(
        np.mean(
            np.pad(samples, (0, (-len(samples)) % hop)).reshape(-1, hop) ** 2, axis=1
        )
    )


def detect_hits(samples):
    hop = round(0.01 * RATE)
    power = _power(samples, hop)
    short = np.convolve(power, [0.33, 0.67], mode="full")[: len(power)]
    background = np.convolve(np.pad(power, (8, 0)), np.ones(8) / 8, mode="valid")[:-1]
    novelty = np.maximum(0, short - 1.25 * background)
    peak = float(np.max(power))
    gate = max(0.001, peak * 0.092, float(np.median(novelty)) * 4)
    candidates = np.flatnonzero(
        (novelty >= gate)
        & (novelty >= np.r_[0, novelty[:-1]])
        & (novelty > np.r_[novelty[1:], 0])
    )
    indices = []
    for ix in candidates:
        if not indices or ix - indices[-1] >= 8:
            indices.append(ix)
        elif novelty[ix] > novelty[indices[-1]]:
            indices[-1] = ix
    notes = []
    for ix in indices:
        start = round(max(0, int(ix) - 1) * hop * 1000 / RATE)
        strength = float(np.max(power[ix : ix + 5])) / max(0.001, peak)
        notes.append(Note(start, 95, 60, min(120, round(35 + strength * 85))))
    return notes


def _period(frame):
    """First credible local minimum of a normalized autocorrelation difference."""
    frame = frame.astype(np.float64)
    frame -= frame.mean()
    lo, hi = 20, 270
    ac = np.fft.irfft(np.abs(np.fft.rfft(frame, n=4096)) ** 2)
    energy = np.r_[0, np.cumsum(frame**2)]
    lag = np.arange(1, hi + 2)
    diff = np.maximum(
        0, energy[len(frame) - lag] + energy[-1] - energy[lag] - 2 * ac[lag]
    )
    normalized = diff * lag / np.maximum(np.cumsum(diff), 1e-12)
    points = (
        np.flatnonzero(
            (normalized[1:-1] < normalized[:-2])
            & (normalized[1:-1] <= normalized[2:])
            & (normalized[1:-1] < 0.28)
        )
        + 1
    )
    points = points[points + 1 >= lo]
    if not len(points):
        return None, 0.0
    index = points[0]
    a, b, c = normalized[index - 1 : index + 2]
    offset = np.clip((a - c) / (2 * max(1e-9, a + c - 2 * b)), -0.5, 0.5)
    freq = RATE / (index + 1 + offset)
    pitch = round(69 + 12 * math.log2(freq / 440))
    return (pitch, float(1 - b)) if 40 <= pitch <= 84 else (None, 0.0)


def detect_melody(samples):
    hop = round(0.015 * RATE)
    size = 1280
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(samples, (size // 2, size // 2)), size
    )[::hop]
    power = np.sqrt(np.mean(frames**2, axis=1))
    gate = max(0.001, float(np.max(power)) * 0.065)
    pitches = [_period(f) if p >= gate else (None, 0.0) for f, p in zip(frames, power)]
    labels = []
    for i, (pitch, _) in enumerate(pitches):
        nearby = [p for p, c in pitches[max(0, i - 2) : i + 3] if p is not None]
        labels.append(round(float(np.median(nearby))) if len(nearby) >= 3 else None)
    notes = []
    certainties = []
    i = 0
    while i < len(labels):
        current = labels[i]
        end = i + 1
        while end < len(labels) and labels[end] == current:
            end += 1
        if current is not None and end - i >= 4:
            start = round(i * hop * 1000 / RATE)
            length = round((end - i) * hop * 1000 / RATE)
            level = int(
                38 + 78 * float(np.max(power[i:end])) / max(0.001, float(np.max(power)))
            )
            if (
                notes
                and notes[-1].pitch == current
                and start - (notes[-1].start + notes[-1].duration) < 48
            ):
                prev = notes.pop()
                start, length = prev.start, start + length - prev.start
            notes.append(Note(start, length, current, level))
            certainties.extend(c for p, c in pitches[i:end] if p is not None)
        i = end
    return notes, round(sum(certainties) / max(1, len(certainties)), 2)


def tempo(notes):
    if len(notes) < 3:
        return 100
    delta = np.diff([n.start for n in notes])
    delta = delta[(delta > 85) & (delta <= 2400)]
    if not len(delta):
        return 100
    bpms = np.arange(60, 181)
    ratio = delta[:, None] * bpms / 60000
    divisions = np.array([0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4])
    similarity = np.exp(-((ratio[:, :, None] - divisions) ** 2) / 0.006) * np.array(
        [0.55, 0.84, 0.42, 1, 0.68, 0.81, 0.54, 0.44]
    )
    weights = similarity.max(axis=2).mean(axis=0) - abs(bpms - 112) * 0.0008
    return int(bpms[np.argmax(weights)])


SCALES = {"major": (0, 2, 4, 5, 7, 9, 11), "minor": (0, 2, 3, 5, 7, 8, 10)}


def key_for(notes):
    hist = np.zeros(12)
    for n in notes:
        hist[n.pitch % 12] += max(30, n.duration)
    hist[notes[-1].pitch % 12] += hist.sum() * 0.18
    best = (-1, 0, "major")
    for scale, degrees in SCALES.items():
        for root in range(12):
            weights = np.full(12, -1.0)
            weights[(np.array(degrees) + root) % 12] = 0.48
            weights[root] = 1.0
            weights[(root + 7) % 12] = 0.8
            weights[(root + degrees[2]) % 12] = 0.78
            score = float((hist * weights).sum())
            if score > best[0]:
                best = (score, root, scale)
    return best[1:]


def analyze(samples, mode="auto", strength=45):
    if mode not in ("auto", "melody", "rhythm"):
        raise AudioError("mode")
    if np.max(np.abs(samples)) < 0.002 or np.std(samples) < 0.0004:
        raise AudioError("silent")
    clean = reduce_noise(samples, strength)
    hits = detect_hits(clean)
    melody, confidence = detect_melody(clean) if mode != "rhythm" else ([], 0.0)
    coverage = sum(note.duration for note in melody) / (len(samples) * 1000 / RATE)
    if mode == "auto":
        mode = (
            "melody"
            if melody and (coverage > 0.31 or len(melody) >= max(2, len(hits) * 0.65))
            else "rhythm"
        )
    notes = melody if mode == "melody" else hits
    if not notes:
        raise AudioError("noNotes")
    if len(notes) > MAX_EVENTS:
        raise AudioError("busy")
    tonic, scale = key_for(notes) if mode == "melody" else (0, "major")
    return Analysis(
        mode,
        tempo(notes),
        tonic,
        scale,
        round(len(samples) * 1000 / RATE),
        notes,
        confidence if mode == "melody" else 0.0,
        bool((np.abs(samples) > 0.998).mean() > 0.001),
    )
