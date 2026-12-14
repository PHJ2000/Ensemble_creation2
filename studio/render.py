"""Offline stereo rendering. One clock for stems, transport and exports."""

from __future__ import annotations

import os
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from random import Random

import numpy as np
from scipy import signal

from .arrange import arrange
from .samples import Sampler, manifest, seat
from .score import CHANNELS, SR, ScoreError, Song
from .vocal import REQUIRED, Singer, phrases

TAIL = 2.6
SEND = {
    "lead": 0.57,
    "harmony": 0.84,
    "strings": 0.91,
    "bass": 0.47,
    "winds": 0.99,
    "brass": 0.89,
    "piano": 0.58,
    "harp": 1,
    "drums": 0.58,
    "gugak": 0.72,
}


def asset_dir():
    default = (
        Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share"))
        / "sorieum"
        / "assets"
    )
    return Path(os.environ.get("SORIEUM_ASSETS", default)).expanduser()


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


def ambience(stem, bus, song):
    if song.space:
        amount = SEND[bus] * song.space / 133
        mono = stem.mean(axis=1, dtype="float32")
        ir = room(song.style)
        for ch in (0, 1):
            wet = signal.oaconvolve(mono, ir[:, ch], mode="full")
            stem[:, ch] += wet[: len(mono)] * amount
    # Keep the beginning and end click-free even after editing the first note.
    fade = np.linspace(0, 1, round(0.005 * SR), dtype="float32")
    stem[: len(fade)] *= fade[:, None]
    stem[-SR // 3 :] *= np.linspace(1, 0, SR // 3, dtype="float32")[:, None]


def gains(level, solo):
    value = level.level / 100 if not level.mute and (not solo or level.solo) else 0
    return np.array(
        [value * min(1, 1 - level.pan / 100), value * min(1, 1 + level.pan / 100)],
        dtype="float32",
    )


def protect(data):
    # This same transfer function is used on the browser's live mixer.
    peaks = np.abs(data) > 0.82
    x = data[peaks]
    data[peaks] = np.sign(x) * (0.82 + 0.16 * np.tanh((np.abs(x) - 0.82) / 0.16))
    return data


@dataclass
class Take:
    song: Song
    stems: dict[str, np.ndarray]

    @property
    def count(self):
        return len(next(iter(self.stems.values())))

    def mix(self, levels=None, exclude_vocal=False):
        levels = self.song.mix if levels is None else levels
        solo = any(
            levels[k].solo
            for k in self.stems
            if not (exclude_vocal and k in ("lead", "harmony"))
        )
        out = np.zeros((self.count, 2), np.float32)
        for name, stem in self.stems.items():
            if exclude_vocal and name in ("lead", "harmony"):
                continue
            out += stem * gains(levels[name], solo)
        if not np.any(out):
            raise ScoreError("소리가 나는 트랙을 하나 이상 켜 주세요.")
        return protect(out)


def balance(stems):
    # Bound the reference master and every individual stem using ONE common
    # gain. Recombining the exported stems at unity therefore preserves balance.
    full = np.zeros_like(next(iter(stems.values())))
    peak = 0
    for part in stems.values():
        full += part
        peak = max(peak, float(np.abs(part).max()))
    peak = max(peak, float(np.abs(full).max()))
    if not np.isfinite(peak) or peak < 1e-6:
        raise ScoreError("연주할 소리가 없어요.")
    target = 0.142 / max(0.001, float(np.sqrt(np.mean(full**2))))
    gain = min(0.87 / peak, target)
    for part in stems.values():
        part *= gain


class Renderer:
    def __init__(self, root=None):
        self.root = Path(root) if root is not None else asset_dir()
        self.sampler = None
        self.singer = None

    def status(self):
        return {
            "singer": all((self.root / "Chiaki" / p).is_file() for p in REQUIRED),
            "orchestra": all(
                (self.root / "vsco" / s.path).is_file() for s in manifest()
            ),
        }

    def check(self, song):
        status = self.status()
        if not status["orchestra"] or (song.lead == "singer" and not status["singer"]):
            raise ScoreError(
                "음원 설치가 필요해요. 설치 안내를 확인하거나 바로 듣기와 악보 내보내기를 이용해 주세요."
            )

    def clear(self):
        # Drop user-derived phrase audio on expiry. Keep instrument data and
        # the unmodified model sessions warm for the next project.
        if self.singer:
            self.singer.cached.cache_clear()

    def render(
        self, song, progress=lambda stage, done, total: None, check=lambda: None
    ):
        song.check(ready=True)
        self.check(song)
        check()
        events = arrange(song)
        length = round((song.end * song.step + TAIL) * SR)
        tracks = [name for name in CHANNELS if any(e.bus == name for e in events)]
        stems = {k: np.zeros((length, 2), np.float32) for k in tracks}
        voice_parts = []
        for bus in ("lead", "harmony"):
            melody = [e.note for e in events if e.bus == bus and e.patch == "singer"]
            voice_parts.extend(
                (bus, offset, phrase) for offset, phrase in phrases(melody, song.step)
            )
        if not self.sampler:
            self.sampler = Sampler(self.root / "vsco")

        def instruments():
            rng = Random(757 + song.seed)
            count = Counter()
            parts = [e for e in events if e.patch != "singer"]
            for j, e in enumerate(parts):
                check()
                if j % 10 == 0:
                    progress("orchestra", j, len(parts))
                key = (e.patch, e.pitch)
                note, anticipate = self.sampler.play(e, song.step, count[key])
                count[key] += 1
                delay = 0 if e.bus == "lead" else rng.uniform(-0.008, 0.009)
                put(
                    stems[e.bus],
                    note,
                    round((e.at * song.step + delay) * SR) - anticipate,
                )
            progress("orchestra", len(parts), len(parts))

        def sing():
            if not voice_parts:
                return
            if not self.singer:
                self.singer = Singer(self.root / "Chiaki")
            for j, (bus, offset, notes) in enumerate(voice_parts):
                check()
                progress("vocal", j, len(voice_parts))
                clip, pre = self.singer.sing(notes, song.tempo)
                lead = bus == "lead"
                put(
                    stems[bus],
                    seat(clip, 0 if lead else 0.21)
                    * ((0.58 if song.style == "chamber" else 0.7) if lead else 0.225),
                    round(offset * song.step * SR) - pre,
                )
            progress("vocal", len(voice_parts), len(voice_parts))

        with ThreadPoolExecutor(1, thread_name_prefix="sorieum-sampler") as pool:
            future = pool.submit(instruments)
            sing()
            future.result()
        for j, (bus, stem) in enumerate(stems.items()):
            check()
            progress("mix", j, len(stems))
            ambience(stem, bus, song)
        check()
        balance(stems)
        progress("mix", len(stems), len(stems))
        return Take(song, stems)
