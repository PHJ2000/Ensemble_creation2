"""Mix existing performances on a common stage. No new notes or pitch edits.

The control signals use a ~5 ms clock. Only the lead and the current desk
can affect a stem, so an unrelated overdub never changes another export.
"""

from __future__ import annotations

from functools import lru_cache

import numpy as np
from scipy import signal
from scipy.ndimage import gaussian_filter1d, uniform_filter1d

from studio.dsp import room
from studio.score import SR

from .band import PERCUSSION
from .catalog import PLUCKED

BLOCK = round(0.005 * SR)
# Depth in dB at a melody attack, then during the body of a held note.
SPACE_FOR_LEAD = {
    "base": (3.7, 0.75),
    "beat": (2.1, 0.5),
    "held": (9.0, 1.4),
    "share": (7.0, 1.5),
    "short": (5.4, 1.3),
    "reply": (6.5, 0.35),
    "take": (6.0, 2.1),
    "mirror": (4.2, 1.5),
}
# Reserve the bass for the low strings and drums. Reduce narrow close-mic
# resonances before feeding them to the room.
TONE = {
    "gayageum": ((335, 1.26, -6.7), (1430, 1.18, -2.5), (4700, 0.71, 4.5)),
    "gayageum25": ((340, 1.4, -1.5),),
    "geomungo": ((321, 1.24, -5.1), (129, 0.94, 5.8)),
    "haegeum": ((1620, 1.1, -4.6), (4400, 0.78, -2.4)),
    "ajaeng": ((1300, 0.9, -4.4), (235, 0.96, -2.6)),
    "piri": ((3670, 0.63, -4.3), (7600, 1, -2.5)),
    "kkwaenggwari": ((3400, 1.05, -2.6),),
    "janggu": ((269, 1, -3.7), (104, 0.85, 4.3), (4500, 0.67, 2.5)),
    "daegeum": ((346, 1.1, -1.7), (2340, 0.8, 1.3)),
    "jwago": ((98, 1.5, 3.5),),
}


@lru_cache(maxsize=64)
def _filters(patch):
    cutoff = 34 if patch in PERCUSSION or patch in ("geomungo", "ajaeng") else 54
    sections = [signal.butter(2, cutoff, "highpass", fs=SR, output="sos")[0]]
    for hz, q, db in TONE.get(patch, ()):
        b, a = signal.iirpeak(hz, q, fs=SR)
        sections.append(np.r_[a + b * (10 ** (db / 20) - 1), a])
    return np.array(sections, np.float64)


def _level(data):
    """Short, stereo-linked RMS windows. A soft knee preserves quiet tails."""
    frames = len(data)
    energy = np.einsum("ij,ij->i", data, data)
    energy = np.pad(energy, (0, -frames % BLOCK)).reshape(-1, BLOCK)
    energy = uniform_filter1d(energy.mean(axis=1) * 0.5, 8)
    return 10 * np.log10(np.maximum(1e-12, energy))


def _ride(data, patch):
    level = _level(data)
    struck = patch in PLUCKED
    # Let the pluck ring through to the answering voice. Keep body and
    # attack distinct and never lift a noise floor between phrases.
    delta = (level + 23.0) * (0.47 if struck else 0.23)
    correction = np.clip(-delta, -5.0, 5.3 if struck else 1.4)
    correction *= np.clip((level + 62) / 22, 0, 1)
    return gaussian_filter1d(correction, 3.2)


def _contours(notes, times):
    """Reserve space for the lead's consonants, then open up to the answer."""
    attack = np.zeros_like(times)
    body = np.zeros_like(times)
    for n in notes:
        a, b = np.searchsorted(times, (n.start - 65, n.end + 180))
        t = times[a:b] - n.start
        strength = np.clip(n.velocity / 96, 0.55, 1)
        edge = np.minimum((t + 56) / 56, (n.duration + 150 - t) / 150)
        hold = np.clip(edge, 0, 1) * strength
        onset = hold * np.exp(-np.maximum(t - 50, 0) / 155)
        np.maximum(attack[a:b], onset, out=attack[a:b])
        np.maximum(body[a:b], hold, out=body[a:b])
    return attack, body


def _phrasing(notes, times):
    """Use performed breaths, never a bar count, to link the fader rides."""
    lift = np.zeros_like(times)
    handoff = np.zeros_like(times)
    release = np.zeros_like(times)
    first = 0
    for i, n in enumerate(notes):
        if i + 1 < len(notes) and notes[i + 1].start - n.end < 200:
            continue
        start = notes[first].start
        # Leave the opening to the lead. Bow and wind have room to swell
        # late in a long phrase, then leave a little space for the next one.
        a, b = np.searchsorted(times, (start - 130, n.end + 300))
        progress = np.clip((times[a:b] - start) / max(900, n.end - start), 0, 1)
        arc = np.clip(np.minimum(progress * 1.65, (1.15 - progress) * 2.2), 0, 1)
        np.maximum(lift[a:b], arc, out=lift[a:b])
        # The two existing long parts often sustain the same note. Fade
        # from the supporting voice to the answer across a breath, then
        # let the answer carry through a gap. No change to pitch or length.
        handoff[a:b] = np.clip((0.49 - progress) * 4.3, -1, 1)
        release[a:b] = np.clip((progress - 0.67) * 4.3, 0, 1)
        first = i + 1
    return (
        gaussian_filter1d(lift, 19),
        gaussian_filter1d(handoff, 42),
        gaussian_filter1d(release, 22),
    )


def _expression(lead, times):
    """A common, slow gain envelope from the performer's own articulation.

    Preserve the difference between passing syllables and a sustained
    accent even when individual recordings have different natural levels.
    Keep this independent of which backing instruments are currently on.
    """
    center = np.median([n.velocity for n in lead])
    levels = []
    for note in lead:
        stress = np.clip((note.velocity - center) * 0.13, -2.6, 1.8)
        brief = np.clip((360 - note.duration) / 175, 0, 1)
        levels.append(stress - brief * 2.2)
    line = np.interp(times, [n.start for n in lead], levels)
    return gaussian_filter1d(line, 10)


def _overlap(lead, part, times):
    """Soften only competing sustained close intervals in a separate take.

    An isolated grace note, silence or the release after an overlap must
    not duck a whole phrase. Never retune a singer to force agreement.
    """
    reduction = np.zeros_like(times)
    first = 0
    for note in part:
        while first < len(lead) and lead[first].end <= note.start:
            first += 1
        for i in range(first, len(lead)):
            other = lead[i]
            if other.start >= note.end:
                break
            difference = abs(note.pitch - other.pitch) % 12
            if difference not in (1, 2, 10, 11):
                continue
            left, right = max(other.start, note.start), min(note.end, other.end)
            if right - left < 135:
                continue
            a, b = np.searchsorted(times, (left, right))
            reduction[a:b] = 4.8 if difference in (1, 11) else 2.4
    return gaussian_filter1d(reduction, 7)


@lru_cache(maxsize=1)
def _reflections():
    # Reuse the existing stereo room. Keep the longer diffuse return
    # darker and free of low-end rumble, even on a dense downbeat.
    sos = signal.butter(2, (155, 5100), "bandpass", fs=SR, output="sos")
    return signal.sosfilt(sos, room("film"), axis=0).astype(np.float32)


def _send(data, layer, space):
    if not space:
        return
    amount = 0.86 if layer.role == "lead" else 1.1
    if layer.patch in PERCUSSION or layer.role == "base":
        amount = 0.52
    dry = data.mean(axis=1) * (amount * min(space, 40) * 0.010)
    impulse = _reflections()
    for ch in (0, 1):
        wet = signal.oaconvolve(dry, impulse[:, ch])
        data[:, ch] += wet[: len(data)]
    data[-SR // 5 :] *= np.linspace(1, 0, SR // 5, dtype=np.float32)[:, None]


class Cohesion:
    def __init__(self, plan, frames):
        self.plan = plan
        self.frames = np.arange(0, frames, BLOCK) + BLOCK / 2
        self.times = self.frames * (1000 / SR)
        self.attack, self.body = _contours(plan.parts[0], self.times)
        self.lift, self.handoff, self.release = _phrasing(plan.parts[0], self.times)
        if plan.parts[0]:
            lead = plan.parts[0]
            self.expression = _expression(lead, self.times)
            span = max(1, lead[-1].end - lead[0].start)
            opening = min(4100, span * 0.27)
            ending = min(2500, span * 0.15)
            self.opening = np.clip(
                (lead[0].start + opening - self.times) / opening, 0, 1
            )
            self.ending = np.clip((self.times - lead[-1].end + ending) / ending, 0, 1)

    def process(self, index, data):
        """In-place, before the fader, pan, audition and export split."""
        band = self.plan.band
        layer = band.layers[index]
        data[:] = signal.sosfilt(_filters(layer.patch), data, axis=0)
        gain = _ride(data, layer.patch)
        if index and band.foreground and self.plan.parts[0]:
            attack, sustain = SPACE_FOR_LEAD[layer.role]
            gain -= (attack - sustain) * self.attack + sustain * self.body
            if layer.role not in ("take", "mirror"):
                gain += self.expression * 0.62
                # Allow a clearer first attack and a shared diminuendo.
                gain -= self.opening * (3 if layer.patch in PERCUSSION else 6)
                gain -= self.ending * (4 if layer.patch in PERCUSSION else 1.5)
            if layer.patch in PERCUSSION and not layer.score:
                end = self.plan.parts[0][-1].end
                gain -= 1.8 * (1 - self.lift)
                gain -= 10 * np.clip((self.times - end + 750) / 750, 0, 1)
            elif layer.role == "base":
                gain -= 1.7 * (1 - self.lift)
            elif layer.role == "reply":
                gain -= 7.5 * (1 - self.lift)
                depth = 3.8 if layer.patch in ("ajaeng", "haegeum") else 6.5
                gain += 3.5 * self.release - 1.8 - depth * self.handoff
            elif layer.role in ("held", "short", "share"):
                gain -= 6.7 * (1 - self.lift)
                if layer.role == "held":
                    gain += 1.6 * self.lift
                    gain += 6.1 * self.handoff + 1.4 * self.release - 3.6
                if layer.role == "share":
                    gain += 1.8 - 4.8 * self.lift
            if layer.role == "take" and layer.patch not in PERCUSSION:
                gain -= _overlap(self.plan.parts[0], self.plan.parts[index], self.times)
        if not index:
            gain += 0.65 + self.lift * 1.4 + self.expression
            gain -= self.opening * 1.15 + self.ending * 1.5
        gain = 10 ** (gain / 20)
        data *= np.interp(np.arange(len(data)), self.frames, gain).astype("f")[:, None]
        _send(data, layer, band.space)
        peak = np.max(np.abs(data))
        if peak > 0.78:
            data *= 0.78 / peak
