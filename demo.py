"""Two original synthetic examples for local lessons and regression tests."""

from __future__ import annotations

import numpy as np

from process_audio import RATE, AudioError


def example(mode):
    if mode not in ("rhythm", "melody"):
        raise AudioError("mode")
    data = np.zeros(RATE * 8, dtype=np.float32)
    sequence = [60, 64, 67, 69, 72, 69, 67, 64, 62, 64, 67, 69, 67, 64, 62, 60]
    if mode == "melody":
        t = np.arange(round(RATE * 0.4)) / RATE
        for i, n in enumerate(sequence):
            phase = 2 * np.pi * t * 440 * 2 ** ((n - 69) / 12)
            wave = (
                (
                    0.42 * np.sin(phase)
                    + 0.16 * np.sin(phase * 2)
                    + 0.1 * np.sin(phase * 3)
                )
                * np.minimum(1, t * 150)
                * np.exp(-5 * t)
                * np.minimum(1, (0.4 - t) * 47)
            )
            pos = round((0.5 * i + 0.03) * RATE)
            data[pos : pos + len(wave)] = wave
    else:
        rng = np.random.default_rng(34)
        t = np.arange(round(RATE * 0.16)) / RATE
        for i in (
            0,
            2,
            3,
            4,
            6,
            7,
            8,
            10,
            12,
            13,
            14,
            15,
            16,
            18,
            19,
            20,
            22,
            24,
            25,
            26,
            28,
            30,
            31,
        ):
            hit = (
                0.32 * np.sin(t * 2 * np.pi * (165 if i % 4 == 0 else 256))
                + 0.55 * rng.normal(0, 0.4, len(t))
            ) * np.exp(-34 * t)
            pos = round((i * 0.25 + 0.02) * RATE)
            data[pos : pos + len(hit)] = hit
    return data
