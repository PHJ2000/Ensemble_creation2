"""Monophonic humming, in the time scale and register of the performer."""

from __future__ import annotations

import itertools
from dataclasses import asdict, dataclass

import numpy as np
import soxr
from scipy.fft import irfft, rfft
from scipy.ndimage import (
    gaussian_filter1d,
    maximum_filter1d,
    median_filter,
    minimum_filter1d,
    uniform_filter1d,
)
from scipy.signal import butter, find_peaks, lfilter, sosfiltfilt

from process_audio import MAX_EVENTS, RATE, AudioError, filter_spectrum, reduce_noise

HZ = 12000
HOP = 120
FRAME = 720
LAGS = 205


@dataclass(frozen=True)
class Tone:
    start: int
    duration: int
    pitch: int
    velocity: int
    # Cents and relative levels over the normalized length of the note.
    curve: list[int]
    levels: list[int]
    certainty: int
    style: str = "auto"


@dataclass(frozen=True)
class Heard:
    duration: int
    bpm: int
    notes: list[Tone]
    clipped: bool

    def data(self):
        return asdict(self)


def _frames(x, size):
    return np.lib.stride_tricks.sliding_window_view(
        np.pad(x, (size // 2, size // 2 - 1)), size
    )[::HOP]


def _reduce_tail(voice):
    """Attenuate delayed energy in each frequency band, only for analysis."""

    def gain_for(_frames, spectrum):
        energy = spectrum.real**2 + spectrum.imag**2
        envelope = lfilter([0.2], [1.0, -0.8], energy, axis=0)
        # The first 140 ms of an attack should not suppress itself.
        delay = 14
        gain = np.ones_like(energy)
        ratio = 0.1 * envelope[:-delay] / (energy[delay:] + 1e-7)
        gain[delay:] = np.sqrt(np.clip(1 - ratio, 0.08, 1))
        return gain

    return filter_spectrum(voice, np.hanning(HOP * 4).astype("f"), gain_for)


def _moving_floor(magnitude, steady, hop):
    """Follow slow low-frequency motor noise in the analysis copy only."""
    span = 2 * round(1.5 * HZ / hop) + 1
    if len(magnitude) < span:
        return steady
    bins = 1 + (350 * 2 * (len(steady) - 1)) // HZ
    # A three-second opening removes isolated syllables from the floor.
    # Limit the correction to the evidence from pauses, so even a sustained
    # low note cannot by itself become a strong noise estimate. Allow
    # about 16 dB of movement when a fan tone crosses frequency bins.
    smooth = uniform_filter1d(magnitude[:, :bins], 5, axis=0)
    floor = maximum_filter1d(minimum_filter1d(smooth, span, axis=0), span, axis=0)
    updated = np.broadcast_to(steady, magnitude.shape).copy()
    updated[:, :bins] = np.clip(floor, steady[:bins], 6 * steady[:bins])
    return updated


def track(samples, *, room=False):
    """Estimate continuous f0 and strength at 10 ms, before pitch rounding.

    Both sides of the autocorrelation share an overlapping window. Accounting
    for its lag-dependent energy avoids favoring the first strong overtone
    on low voices. No pitch is forced on unvoiced or noisy frames.
    """
    x = soxr.resample(samples, RATE, HZ)
    voice = sosfiltfilt(
        butter(3, [62, 2100], btype="bandpass", fs=HZ, output="sos"), x
    ).astype("f")
    # Quiet pauses give us the background spectrum. Skip the gate on clean
    # input and on a long, nearly constant hum with no separate room tone.
    blocks = voice[: len(voice) // 192 * 192].reshape(-1, 192)
    quiet, typical = np.quantile(np.mean(blocks**2, axis=1), [0.12, 0.95])
    if 0.0036 * typical <= quiet <= 0.48 * typical and typical > 1e-9:
        voice = reduce_noise(voice, 90, refine_floor=_moving_floor)
    if room:
        # Reduce the weight of low, sustained room modes. The source audio
        # stays untouched, including the reference track in exported mixes.
        voice[1:] -= 0.78 * voice[:-1]
        voice = _reduce_tail(voice)
    power = (np.mean(_frames(voice, 216) ** 2, axis=1) + 1e-15) ** 0.5
    window = np.hanning(FRAME).astype("f")
    weighted = rfft(window, n=1024)
    scores = []
    for frames in np.array_split(_frames(voice, FRAME), 1 + len(power) // 400):
        spec = rfft(frames * window, n=1024)
        ac = irfft(spec.real**2 + spec.imag**2, n=1024)[:, :LAGS]
        xy = rfft((frames**2) * window, n=1024) * weighted.conj()
        norm = irfft(xy.real, n=1024)[:, :LAGS]
        scores.append(ac / np.maximum(norm, 1e-10))
    corr = np.concatenate(scores)
    maxima = (corr[:, 1:-1] > corr[:, :-2]) & (corr[:, 1:-1] >= corr[:, 2:])
    maxima[:, :10] = False
    value = np.where(maxima, corr[:, 1:-1], 0.0)
    rows = np.arange(len(value))
    lag = 1 + (
        maxima & (value >= np.maximum(0.42, 0.895 * value.max(axis=1))[:, None])
    ).argmax(axis=1)
    # A strong second harmonic can give a good match at half the true
    # period. Prefer the full period only when it repeatedly improves the
    # match. A deliberate octave leap has no such competing peak.
    twice = 2 * lag
    around = np.clip(twice[:, None] + np.arange(-2, 3), 1, LAGS - 2)
    candidate = around[rows, value[rows[:, None], around - 1].argmax(axis=1)]
    confidence = value[rows, candidate - 1]
    partial = (
        (twice < LAGS - 1)
        & (confidence > 0.91)
        & (corr[rows, lag] < 0.955 * confidence)
    )
    persistent = uniform_filter1d(partial.astype("f"), 5) >= 0.6
    lag = np.where(partial & persistent, candidate, lag)
    a, b, c = [corr[rows, lag + delta] for delta in (-1, 0, 1)]
    shift = np.clip(0.5 * (a - c) / np.minimum(-1e-8, a + c - 2 * b), -0.5, 0.5)
    pitch = 69 + 12 * np.log2(HZ / (440 * (lag + shift)))
    strength = np.clip(b - 0.25 * (a - c) * shift, 0.0, 1.0)
    top = max(np.quantile(power, 0.965), 0.12 * max(power))
    floor = max(
        0.000015,
        0.035 * top,
        min((0.16 if room else 0.22) * top, np.quantile(power, 0.11) * 1.7),
    )
    # A room can carry a pitched echo through a rest. Compare against only
    # the preceding 300 ms so a quiet new phrase can start independently.
    recent = maximum_filter1d(power, 31, origin=15, mode="nearest")
    floor = np.maximum(floor, recent * 0.135)
    voiced = (
        (lag > 1) & (pitch >= 35) & (pitch <= 85) & (strength > 0.65) & (power > floor)
    )
    pitch = median_filter(np.where(voiced, pitch, 0.0), size=3)
    return pitch, strength, power


def _chunks(mask):
    padded = np.r_[False, mask, False]
    return zip(
        np.flatnonzero(~padded[:-1] & padded[1:]),
        np.flatnonzero(padded[:-1] & ~padded[1:]),
    )


def _split(pitch, power, detail, *, room=False):
    """Mark pitch transitions and re-attacks of the same note separately."""
    n = len(pitch)
    if n < 15:
        return [0, n]
    w = 7
    smooth = gaussian_filter1d(pitch, 1.4, mode="nearest")
    edges = np.arange(n)
    before = uniform_filter1d(smooth, w, mode="nearest")[np.maximum(0, edges - 5)]
    after = uniform_filter1d(smooth, w, mode="nearest")[np.minimum(n - 1, edges + 4)]
    jump = np.abs(after - before)

    # A single local minimum before renewed energy distinguishes successive
    # identical notes from a quiet, sustained vowel.
    # Reflections can cause a momentary dip in a held tone. Only count
    # a deeper, sustained dip as another attack in reverberant rooms.
    def dip_at(width):
        amp = gaussian_filter1d(power, width)
        high = maximum_filter1d(amp, 9)
        sides = np.minimum(
            high[np.maximum(0, edges - 6)], high[np.minimum(n - 1, edges + 6)]
        )
        return np.clip(1 - amp / np.maximum(sides, 1e-7), 0, 1)

    dip = dip_at(1.45 if room else 1.2)
    sustained = dip_at(2.3) if room else None
    change = np.minimum(3.5, jump) + np.minimum(1.4, dip * 1.8)
    # In a vibrato, neighboring half-waves can differ by a whole tone.
    # Compare over one full cycle on either side to separate this from a
    # sustained interval. A new breath or attack always takes precedence.
    broad = uniform_filter1d(pitch, 21, mode="reflect")
    trend = np.abs(
        broad[np.maximum(10, edges - 11)] - broad[np.minimum(n - 11, edges + 10)]
    )
    candidates = find_peaks(
        change, height=1.1 - 0.45 * detail, prominence=0.23, distance=8
    )[0]
    cuts = [0]
    for i in candidates:
        if i - cuts[-1] < 7 or n - i < 7:
            continue
        left = max(cuts[-1], i - 15)
        right = min(n, i + 15)
        diff = abs(np.median(pitch[left:i]) - np.median(pitch[i:right]))
        attack = dip[i] > (0.71 if room else 0.69) - 0.25 * detail
        if room and attack and diff < 1.05:
            # Confirm a same-pitch re-attack on a wider envelope. Preserve
            # quick syllables with a pitch change and all explicit rests.
            attack = sustained[i] > 0.74 - 0.25 * detail
        if (
            not attack
            and n > 28
            and trend[i] < 0.77 - 0.56 * detail
            and diff < 2.8 - 1.1 * detail
        ):
            continue
        if diff >= (0.94 if room else 1.05) - 0.5 * detail or attack:
            cuts.append(int(i))
    return cuts + [n]


def tempo(notes):
    """Estimate big pulses without imposing them on the performance.

    Score local intervals in both simple and compound time. A small global
    phase term keeps the accompaniment aligned on steadier performances.
    """
    if len(notes) < 3:
        return 90
    starts = np.array([n.start for n in notes])
    gaps = np.diff(starts)
    gaps = gaps[(gaps >= 86) & (gaps <= 2700)]
    if not len(gaps):
        return 90
    bpms = np.arange(54, 187)
    ratio = bpms[:, None] / 60000
    best = np.zeros(len(bpms))
    for divide, weights in (
        (3, [0.79, 0.90, 1, 0.75, 0.6, 0.86, 0.4, 0.41, 0.65, 0.33, 0.3, 0.58]),
        (2, [0.84, 1, 0.72, 0.75, 0.43, 0.59, 0.32, 0.54]),
    ):
        subdivisions = gaps * ratio * divide
        steps = np.clip(np.rint(subdivisions).astype(int), 1, len(weights))
        fit = (
            np.exp(-0.5 * ((subdivisions - steps) / (0.075 * divide)) ** 2)
            * np.array(weights)[steps - 1]
        )
        phase = starts * ratio * divide
        coherence = abs(np.exp(phase * (2j * np.pi)).mean(axis=1))
        strong = abs(np.exp(starts * ratio * (2j * np.pi)).mean(axis=1))
        pulse_count = (steps == divide).mean(axis=1)
        best = np.maximum(
            best,
            fit.mean(axis=1) + 0.13 * coherence + 0.03 * strong + 0.11 * pulse_count,
        )
    return int(bpms[np.argmax(best - 0.00068 * abs(bpms - 98))])


def _contour(values, spots, low, high):
    scaled = np.rint(np.interp(spots, np.arange(len(values)), values) * 100)
    return np.clip(scaled, low, high).astype(int).tolist()


def transcribe(samples, detail=50, *, room=False):
    if np.std(samples) < 0.0004:
        raise AudioError("silent")
    pitch, strength, power = track(samples, room=room)
    peak = max(0.001, float(np.quantile(power, 0.94)), 0.25 * max(power))
    duration = round(len(samples) * 1000 / RATE)
    valid = pitch > 0
    # Do not split a glide because of a few uncertain frames.
    for a, b in _chunks(~valid):
        if a > 0 and b < len(valid) and b - a <= 4 and min(power[a:b]) > 0.035 * peak:
            pitch[a:b] = np.interp(
                np.arange(a, b), [a - 1, b], [pitch[a - 1], pitch[b]]
            )
    notes = []
    for start, end in _chunks(pitch > 0):
        if end - start < 7:
            continue
        cuts = _split(pitch[start:end], power[start:end], detail * 0.01, room=room)
        for left, right in itertools.pairwise(cuts):
            a, b = start + left, start + right
            p = pitch[a:b]
            level = power[a:b]
            amp = np.quantile(level, 0.82)
            if amp < 0.045 * peak:
                continue
            # Use the full voiced interval. Cropping a short note or a
            # partial vibrato cycle biases the key towards one side of it.
            center = np.median(p)
            key = int(np.clip(round(center), 36, 84))
            velocity = round(38 + 66 * min(1.25, float(amp / peak)) ** 0.66)
            spots = np.linspace(0, len(p) - 1, max(2, round(len(p) / 3)))
            bend = gaussian_filter1d(p, 1.3, mode="nearest") - key
            env = gaussian_filter1d(level, 2, mode="nearest") / amp

            notes.append(
                Tone(
                    int(a) * 10,
                    min(duration, int(b) * 10) - int(a) * 10,
                    key,
                    velocity,
                    _contour(bend, spots, -200, 200),
                    _contour(env, spots, 0, 140),
                    round(100 * float(np.median(strength[a:b]))),
                )
            )
    if not notes:
        raise AudioError("noNotes")
    if len(notes) > MAX_EVENTS:
        raise AudioError("busy")
    return Heard(
        duration, tempo(notes), notes, bool((np.abs(samples) > 0.998).mean() > 0.001)
    )
