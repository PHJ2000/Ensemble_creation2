"""A gently moving beat grid for a hummed phrase with an uneven pulse."""

from __future__ import annotations

import math
from bisect import bisect_right

import numpy as np


def measured(score):
    """Does the take support the existing compound-time preset?

    A slowly sung phrase can still have a very steady pulse. Check both
    alignment over the whole take and neighbouring intervals. The local
    pulse fitter alone can overfit sparse or irregular entrances.
    """
    if len(score.notes) < 6:
        return False
    times = np.array([note.start for note in score.notes])
    if times[-1] - times[0] < 3 * score.pulse:
        return False
    beats = (times - score.anchor) * 3 / score.pulse
    phase = abs(np.exp(beats * (2j * np.pi)).mean())
    gaps = np.diff(beats)
    intervals = np.mean(np.abs(gaps - np.rint(gaps)) <= 0.22)
    if phase >= 0.5 and intervals >= 0.6:
        return True
    # A small gradual acceleration can cancel the phase over a long take
    # while nearby beats remain regular. Require evidence for that tempo
    # both before and after fitting, including actual unsplit beats.
    return len(times) >= 12 and Pulse(score, True).supported(times)


def deviations(notes, anchor, pulse, duration):
    """Fit a smooth local pulse to attacks, leaving the initial beat fixed.

    A state holds phase and speed relative to the tempo chosen by the player.
    Match the three subdivisions of a beat, favouring strong, longer attacks.
    Changes of speed cost more than steady drift. Through a rest the grid tends
    back towards the selected tempo instead of stretching to the next onset.
    """
    count = math.ceil((duration - anchor) / pulse) + 1
    if len(notes) < 5 or count <= 3:
        return (0.0,)
    resolution = 48
    step = pulse / resolution
    shifts = np.arange(-36, 37)
    speeds = np.arange(-7, 8)
    # At each new offset and speed, only one preceding offset is possible.
    previous = np.arange(len(shifts))[:, None] - speeds
    valid = (previous >= 0) & (previous < len(shifts))
    indices = previous.clip(0, len(shifts) - 1)
    change = 0.014 * (speeds[:, None] - speeds[None, :]) ** 2
    regularize = 0.006 * speeds**2 + 0.00022 * shifts[:, None] ** 2
    starts = np.array([n.start for n in notes])
    strength = np.array(
        [
            (0.55 + 0.45 * min(1, n.velocity / 96))
            * (0.65 + 0.35 * min(1, n.duration / pulse))
            for n in notes
        ]
    )

    def evidence(times):
        d = (times[:, None] - starts) / (0.077 * pulse)
        return (np.exp(-0.5 * d * d) * strength).max(axis=1)

    phases = np.arange(-resolution, (count + 2) * resolution)
    matches = evidence_in_blocks = []
    for chunk in np.array_split(phases, 1 + len(phases) // 320):
        evidence_in_blocks.append(evidence(anchor + chunk * step))
    matches = np.concatenate(evidence_in_blocks)
    best = np.full(valid.shape, -np.inf)
    best[len(shifts) // 2, len(speeds) // 2] = 0
    decisions = []
    for beat in range(1, count + 1):
        end = (beat + 1) * resolution + shifts[:, None]
        size = resolution + speeds
        reward = matches[end] + 0.56 * (
            matches[end - np.rint(size / 3).astype(int)]
            + matches[end - np.rint(2 * size / 3).astype(int)]
        )
        choices = best[indices] - change
        decisions.append(choices.argmax(axis=2).astype(np.uint8))
        best = np.where(valid, choices.max(axis=2) + reward - regularize, -np.inf)
    phase, speed = np.unravel_index(np.argmax(best), best.shape)
    offsets = []
    for choices in reversed(decisions):
        offsets.append(float(shifts[phase] * step))
        phase, speed = previous[phase, speed], choices[phase, speed]
    return (0.0, *reversed(offsets))


class Pulse:
    def __init__(self, score, follow):
        self.anchor = score.anchor
        self.unit = score.pulse
        self.offsets = (
            deviations(score.notes, self.anchor, self.unit, score.duration)
            if follow
            else (0.0,)
        )
        self.grid = [self.at(i) for i in range(len(self.offsets))]

    def supported(self, times):
        """Check that attacks identify a common beat across a long take."""
        if len(times) < 12 or times[-1] - times[0] < 8 * self.unit:
            return False
        beats = (np.asarray(times) - self.anchor) / self.unit
        gaps = np.diff(beats) * 3
        near = np.mean(np.abs(gaps - np.rint(gaps)) < 0.33)
        if near < 0.83 and abs(np.exp(beats * (2j * np.pi)).mean()) < 0.45:
            return False
        # A grid can fit scattered thirds by chance. Check distinct strong
        # beats across the phrase, not just a densely ornamented passage.
        strikes = np.asarray([self.nearest(t, 1) for t in times])
        error = np.abs(strikes - times) / self.unit
        strong = np.unique(strikes[error < 0.086])
        return bool(
            len(strong) >= 0.55 * len(times)
            and strong[-1] - strong[0] >= 0.7 * (times[-1] - times[0])
            and np.median(error) < 0.052
        )

    def at(self, beat):
        whole = math.floor(beat)
        if whole < 0:
            delta = 0.0
        elif whole >= len(self.offsets) - 1:
            delta = self.offsets[-1]
        else:
            a = self.offsets[whole]
            delta = a + (self.offsets[whole + 1] - a) * (beat - whole)
        return self.anchor + self.unit * beat + delta

    def nearest(self, ms, division):
        if len(self.grid) == 1 or ms < self.anchor:
            return self.at(round((ms - self.anchor) * division / self.unit) / division)
        i = bisect_right(self.grid, ms) - 1
        a = self.at(i)
        fraction = (ms - a) / (self.at(i + 1) - a)
        return self.at(i + round(fraction * division) / division)
