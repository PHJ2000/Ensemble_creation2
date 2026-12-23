"""Stereo processing shared by both offline renderers."""

import math
from functools import lru_cache

import numpy as np
from scipy import signal

from .score import SR


@lru_cache(maxsize=4)
def room(style):
    """A fixed stereo impulse with early reflections and a damped, diffuse tail."""
    seconds = {"chamber": 1.24, "film": 2.17, "motion": 1.84}[style]
    rng = np.random.default_rng(1707)
    t = np.arange(round(SR * seconds)) / SR
    impulse = np.zeros((len(t), 2), np.float32)
    for ch in range(2):
        noise = rng.normal(0, 1, len(t))
        decay = np.exp(-6.91 * t / seconds) * np.clip((t - 0.03) / 0.042, 0, 1)
        taps = (
            signal.sosfilt(
                signal.butter(2, (180, 6900), "bandpass", fs=SR, output="sos"), noise
            )
            * decay
        )
        taps *= 0.8 / np.linalg.norm(taps)
        for delay, gain in ((0.021, 0.38), (0.033, -0.25), (0.048, 0.2), (0.064, 0.16)):
            taps[round((delay + 0.003 * ch) * SR)] += gain
        impulse[:, ch] = taps
    return impulse


def put(target, signal_, offset):
    first = max(0, offset)
    stop = min(len(target), offset + len(signal_))
    if first < stop:
        target[first:stop] += signal_[first - offset : stop - offset]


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


def protect(data):
    # This same transfer function is used on the browser's live mixer.
    peaks = np.abs(data) > 0.82
    x = data[peaks]
    data[peaks] = np.sign(x) * (0.82 + 0.16 * np.tanh((np.abs(x) - 0.82) / 0.16))
    return data
