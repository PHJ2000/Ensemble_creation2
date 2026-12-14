"""Rebuild the shipped mono FLAC samples from original downloaded WAVs.

Run 'python -m gugak.prepare INPUT OUTPUT' in the source tree. There are
no network operations. See bank/CREDITS.md for file names and attribution.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf
import soxr
from scipy.signal import butter, sosfilt

BANK = Path(__file__).with_name("bank")
RATE = 32000
CREDIT = "국립국악원 국악기 디지털 음원 · 단음 (2018년 개편 · 2020년 전용 누리집 공개) · 공공누리 제1유형 · 발췌 및 가공"


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def center(mono, root):
    """Correct the slow onset drift of long wind samples before repitching.

    The loudest harmonics settle after the short notes a hum can contain.
    Retain the transient and faster fluctuations around the moving center.
    """
    from scipy.ndimage import gaussian_filter1d

    size = round(0.128 * RATE)
    step = round(0.045 * RATE)
    windows = np.lib.stride_tricks.sliding_window_view(mono, size)[::step]
    cents = np.arange(-148, 149)
    hz = 440 * 2 ** ((root - 69) / 12)
    partials = hz * 2 ** (cents[:, None] / 1200) * np.arange(1, 15)
    detune = []
    window = np.hanning(size)
    for part in windows:
        spectrum = abs(np.fft.rfft(part * window, n=RATE))
        weights = np.interp(partials, np.arange(len(spectrum)), spectrum, right=0)
        detune.append(cents[np.argmax(np.sum(weights**1.5, axis=1))])
    drift = gaussian_filter1d(np.array(detune, float), 1.32, mode="nearest")
    bins = size / 2 + np.arange(len(windows)) * step
    oversampled = soxr.resample(mono, RATE, 4 * RATE, quality="VHQ")
    # Map original positions to time under a corrected playback rate.
    original = np.arange(len(oversampled)) / 4
    hz_ratio = np.exp2(0.94 * np.interp(original, bins, drift) / 1200)
    clock = np.cumsum(hz_ratio)
    flat = np.interp(np.arange(1, clock[-1] + 1), clock, oversampled)
    return soxr.resample(flat, 4 * RATE, RATE, quality="VHQ")


def excerpt(src, at, ms, tune):
    source_rate = src.samplerate
    src.seek(round(source_rate * at / 1000))
    raw = src.read(round(source_rate * ms / 1000), dtype="float32", always_2d=True)
    mono = soxr.resample(raw.mean(axis=1), source_rate, RATE, quality="VHQ")
    # Preserve the wooden attack. Remove DC and subsonic rumble.
    mono = sosfilt(butter(2, 35, fs=RATE, btype="highpass", output="sos"), mono)
    if tune:
        mono = center(mono, tune)
    size = round(RATE * 0.01)
    energy = np.mean(mono[: len(mono) // size * size].reshape(-1, size) ** 2, axis=1)
    power = np.sqrt(np.convolve(energy, np.ones(18) / 18).max())
    mono *= min(0.95 / max(abs(mono)), 0.145 / power)
    mono[:64] *= np.linspace(0, 1, 64)
    fade = min(len(mono) // 4, round(RATE * 0.115))
    mono[-fade:] *= np.cos(np.linspace(0, np.pi / 2, fade)) ** 2
    return mono


def build(input_dir, dest):
    dest.mkdir(exist_ok=True, parents=True)
    catalog = json.loads((BANK / "catalog.json").read_text(encoding="utf8"))
    table = {}
    for key, group in catalog.items():
        path = dest / (key + ".flac")
        cuts = []
        cursor = 0
        with sf.SoundFile(
            path, "w", samplerate=RATE, channels=1, subtype="PCM_16"
        ) as out:
            out.artist = "국립국악원"
            out.title = group["name"]
            out.comment = CREDIT + " · " + group["url"]
            for source in group["sources"]:
                original = input_dir / source["file"]
                if not original.exists():
                    original = input_dir / (str(source["id"]) + ".wav")
                if digest(original) != source["sha256"]:
                    raise ValueError(f"Unexpected source content: {original}")
                with sf.SoundFile(original) as file:
                    for at, ms, note in source["slices"]:
                        sample = excerpt(
                            file,
                            at,
                            ms,
                            note
                            if source["id"] in (2505, 2550, 2339, 2341, 2383)
                            else None,
                        )
                        cuts.append([source["articulation"], note, cursor, len(sample)])
                        out.write(sample)
                        cursor += len(sample)
        table[key] = {
            "name": group["name"],
            "url": group["url"],
            "slices": cuts,
            "sha256": digest(path),
        }
        print(key, len(cuts), path.stat().st_size)
    (dest / "index.json").write_text(
        json.dumps(table, ensure_ascii=False, indent=2) + "\n", encoding="utf8"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    opts = parser.parse_args()
    build(opts.input, opts.output)
