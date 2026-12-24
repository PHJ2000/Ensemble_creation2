"""Render each track once. The browser and downloads mix the same aligned stems."""

from __future__ import annotations

import hashlib
import math
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from functools import lru_cache

import numpy as np

from studio.arrange import Event as StudioEvent
from studio.dsp import protect, put
from studio.render import asset_dir
from studio.samples import Sampler
from studio.score import SR, ScoreError

from .band import MAX_LAYERS, bus
from .blend import Cohesion
from .catalog import INDEX
from .parts import Plan
from .play import TAIL, activity_level, finish_stem, reference, stem


@lru_cache(maxsize=1)
def _orchestra(root):
    # Cache only the installed instrument bank, never a user's take.
    return Sampler(root / "vsco")


def orchestra(part, frames, space):
    sampler = _orchestra(asset_dir())
    out = np.zeros((frames, 2), np.float32)
    count = Counter()
    for e in part:
        note = StudioEvent(e.patch, "lead", e.start, e.duration, e.pitch, e.velocity)
        sound, pre = sampler.play(note, 0.001, count[e.pitch])
        count[e.pitch] += 1
        put(out, sound, round(e.start * SR / 1000) - pre)
    return finish_stem(out, out.mean(axis=1), space)


def render_part(part, frames, space, *, align=False):
    if not part:
        return np.zeros((frames, 2), np.float32)
    if part[0].patch in INDEX:
        data = stem(part, part[0].bus, frames, space, center=True, align=align)
    else:
        data = orchestra(part, frames, space)
    peak = float(np.abs(data).max())
    if not peak > 1e-7 or not np.isfinite(peak):
        raise ScoreError("무음인 트랙이 있어요. 악기와 시작 위치를 확인해 주세요.")
    # A fader on one desk must never change the reference level of another.
    data *= min(0.72 / peak, 0.077 / max(0.001, float(activity_level(data))), 4.5)
    return data


def position(data, pan, gain):
    """StereoPannerNode's equal-power stereo algorithm (center is identity)."""
    output = data * (gain / 100)
    if pan:
        left, right = output.T
        near, far = (left, right) if pan < 0 else (right, left)
        angle = abs(pan) * math.pi / 200
        near += far * math.sin(angle)
        far *= math.cos(angle)
    return output


# Follow the performed lead in the linked backing parts only. This is gain
# automation on existing recordings; it never changes timing or pitches.
DEPTH = {
    "reply": 0.35,
    "held": 0.43,
    "base": 0.20,
    "beat": 0.18,
    "short": 0.28,
    "share": 0.32,
}


def foreground_gain(lead, frames):
    # Max rather than sum prevents a rapid run from pumping the level.
    activity = np.zeros(frames, dtype=np.float32)
    attack = np.linspace(0, 1, round(0.055 * SR), dtype=np.float32)
    release = np.linspace(1, 0, round(0.22 * SR), dtype=np.float32)
    for e in lead:
        a = min(frames, round(e.start * SR / 1000))
        b = min(frames, round(e.end * SR / 1000))
        strength = min(1.0, 0.56 + e.velocity / 220)
        before = activity[max(0, a - len(attack)) : a]
        if len(before):
            np.maximum(before, strength * attack[-len(before) :], out=before)
        np.maximum(activity[a:b], strength, out=activity[a:b])
        after = activity[b : b + len(release)]
        np.maximum(after, strength * release[: len(after)], out=after)
    return activity


def frame_count(plan):
    return round(SR * (plan.duration + TAIL) / 1000)


def preview_keys(plan):
    """Name only what render_part actually uses, never titles or raw audio.

    The browser retains one set of stems while the editor is open. The
    server keeps no project cache. A reordered layer can reuse the same PCM.
    """
    lead = tuple((e.start, e.end, e.velocity) for e in plan.parts[0])
    blend = plan.band.blend
    pitches = tuple(e.pitch for e in plan.parts[0])
    keys = []
    for layer, part in zip(plan.band.layers, plan.parts, strict=True):
        depth = DEPTH.get(layer.role, 0) if plan.band.foreground else 0
        # Level rides follow the lead, never neighbouring overdubs. A
        # separate melodic take can also depend on close pitch overlaps.
        follow = blend and part and plan.band.foreground and layer.role != "lead"
        key = (
            frame_count(plan),
            plan.band.space,
            layer.role if blend else depth,
            lead if follow or (depth and not blend) else None,
            pitches if follow and layer.role == "take" else None,
            tuple(replace(e, bus="") for e in part),
        )
        keys.append(hashlib.sha256(repr(key).encode()).hexdigest())
    return keys


def preview(plan, previous):
    from .export import stream_tracks

    if (
        not isinstance(previous, list)
        or len(previous) > MAX_LAYERS
        or any(not isinstance(key, str) or len(key) != 64 for key in previous)
    ):
        raise ScoreError("트랙 미리보기를 다시 열어 주세요.")
    keys = preview_keys(plan)
    selected = [i for i, key in enumerate(keys) if key not in previous]
    take = Tracks.render(plan, selected)
    return stream_tracks(
        take.audio,
        {**plan.describe(), "band": True, "keys": keys, "updated": list(take.audio)},
        frames=frame_count(plan),
        buses=[bus(i) for i in range(len(keys))],
    )


@dataclass
class Tracks:
    plan: Plan
    audio: dict

    @classmethod
    def render(cls, plan, selected=None):
        frames = frame_count(plan)
        activity = None
        cohesion = Cohesion(plan, frames) if plan.band.blend else None
        indices = [
            i for i in range(len(plan.parts)) if selected is None or i in selected
        ]

        def render(i):
            nonlocal activity
            part = plan.parts[i]
            data = render_part(part, frames, plan.band.space, align=plan.band.blend)
            depth = DEPTH.get(plan.band.layers[i].role)
            if cohesion and part:
                cohesion.process(i, data)
            elif depth and plan.band.foreground and part:
                if activity is None:
                    activity = foreground_gain(plan.parts[0], frames)
                data *= (1 - depth * activity)[:, None]
            return bus(i), data

        # Convolution and filtering release the GIL. Process at most two
        # desks concurrently per local render slot. Keep insertion order
        # stable and use a single thread for the legacy shared gain curve.
        if cohesion and len(indices) > 1:
            with ThreadPoolExecutor(max_workers=2) as workers:
                return cls(plan, dict(workers.map(render, indices)))
        return cls(plan, dict(map(render, indices)))

    def layer(self, i):
        layer = self.plan.band.layers[i]
        return position(self.audio[bus(i)], layer.pan, layer.gain)

    def mix(self, hum=None, level=0):
        result = np.zeros_like(next(iter(self.audio.values())))
        for i in self.plan.band.audible:
            result += self.layer(i)
        if hum is not None and level:
            raw = reference(hum, self.plan.band.lead.duration)
            result[: len(raw)] += raw[:, None] * (level / 100)
        if not np.any(result):
            raise ScoreError("들을 트랙의 음량과 음소거를 확인해 주세요.")
        return protect(result)
