"""Original exercises. Only the synthesized hum goes into the transcriber."""

from __future__ import annotations

import numpy as np
from scipy.signal import butter, sosfilt

from process_audio import RATE, AudioError

# Durations are in subdivisions of a dotted beat. A zero is a rest.
TUNES = {
    "wind": (
        "바람길",
        84,
        (
            (57, 3),
            (60, 2),
            (62, 1),
            (64, 4),
            (62, 2),
            (60, 3),
            (57, 2),
            (55, 1),
            (57, 5),
            (0, 1),
            (60, 2),
            (62, 1),
            (64, 3),
            (67, 3),
            (69, 2),
            (67, 1),
            (64, 4),
            (62, 2),
            (60, 4),
            (0, 2),
            (69, 3),
            (67, 2),
            (64, 1),
            (62, 3),
            (64, 3),
            (60, 2),
            (57, 1),
            (55, 3),
            (52, 5),
            (0, 1),
            (55, 2),
            (57, 1),
            (60, 3),
            (64, 2),
            (62, 1),
            (60, 3),
            (57, 3),
            (55, 2),
            (52, 1),
            (57, 6),
        ),
    ),
    "ripple": (
        "잔물결",
        95,
        (
            (50, 3),
            (53, 2),
            (55, 4),
            (57, 3),
            (55, 1),
            (53, 2),
            (50, 4),
            (0, 2),
            (57, 2),
            (60, 1),
            (62, 5),
            (60, 2),
            (57, 2),
            (55, 4),
            (53, 3),
            (50, 6),
        ),
    ),
    "spring": (
        "봄마중",
        102,
        (
            (62, 2),
            (65, 1),
            (67, 3),
            (69, 3),
            (72, 3),
            (69, 2),
            (67, 1),
            (65, 3),
            (67, 2),
            (69, 1),
            (72, 3),
            (74, 2),
            (72, 1),
            (69, 3),
            (67, 4),
            (0, 2),
            (62, 3),
            (67, 3),
            (65, 2),
            (62, 1),
            (60, 2),
            (62, 1),
            (65, 2),
            (62, 1),
            (60, 3),
            (57, 2),
            (60, 1),
            (62, 3),
            (65, 2),
            (67, 1),
            (65, 2),
            (62, 6),
            (0, 1),
        ),
    ),
}


def example(name):
    if name not in TUNES:
        raise AudioError("mode")
    _, bpm, steps = TUNES[name]
    rng = np.random.default_rng(510)
    beat = 20 / bpm
    cursor = 0.35
    noise = rng.normal(0, 1, int(RATE * 30))
    data = noise * 0.00038
    breath = sosfilt(
        butter(2, (580, 4200), fs=RATE, btype="bandpass", output="sos"), noise
    )
    last = 0
    for j, (key, units) in enumerate(steps):
        length = units * beat
        if name == "ripple":
            length *= 1 + 0.14 * np.sin(j * 0.96)
        start = round((cursor + rng.uniform(-0.018, 0.018)) * RATE)
        cursor += length
        if not key:
            last = 0
            continue
        size = round((length - 0.025) * RATE)
        t = np.arange(size) / RATE
        attack = np.clip(t / 0.043, 0, 1)
        relax = np.clip((t[-1] - t) / 0.069, 0, 1)
        osc = 2 * np.pi * (t * (4.6 + 0.24 * np.cos(j)) + 0.3 * t**2) + j
        drift = np.interp(
            t,
            np.linspace(0, t[-1], max(3, int(14 * length))),
            rng.normal(0, 0.058, max(3, int(14 * length))),
        )
        scoop = np.clip(0.3 * (last - key), -1.52, 1.05) if last else -1.16
        pitch = (
            key
            + scoop * np.exp(-t / 0.039)
            + drift
            + 0.24 * np.minimum(1, t * 2.4) * np.sin(osc)
            - 0.18 * (1 - relax)
        )
        hz = 440 * 2 ** ((pitch - 69) / 12)
        phase = 2 * np.pi * np.cumsum(hz) / RATE
        wave = 0.011 * breath[start : start + size]
        for k in range(1, 18):
            f = k * hz
            nasal = (
                0.25
                + 1.85 * np.exp(-(((f - 280) / 178) ** 2))
                + 0.75 * np.exp(-(((f - 1150) / 245) ** 2))
            )
            wave += np.sin(k * phase + 0.55 * k * k) * nasal / (k**1.42)
        env = (
            attack
            * relax
            * (0.84 + 0.15 * np.sin(t * np.pi / length) + 0.036 * np.cos(osc))
        )
        data[start : start + size] += wave * env * rng.uniform(0.68, 1.0)
        last = key
    data = data[: round((cursor + 0.18) * RATE)]
    return (data * (0.68 / np.max(abs(data)))).astype("float32")
