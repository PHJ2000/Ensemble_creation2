"""Bounded, reversible timing corrections for existing attacks."""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from dataclasses import dataclass, replace
from itertools import pairwise
from statistics import median


@dataclass(frozen=True)
class Alignment:
    source: tuple = ()
    target: tuple = ()

    def at(self, ms):
        if not self.source:
            return ms
        i = bisect_right(self.source, ms)
        if i == 0 or i == len(self.source):
            # Outside the shared material, keep the original tempo.
            edge = 0 if not i else -1
            return ms + self.target[edge] - self.source[edge]
        a, b = self.source[i - 1 : i + 1]
        left, right = self.target[i - 1 : i + 1]
        return left + (right - left) * (ms - a) / (b - a)

    def summary(self):
        shifts = [abs(a - b) for a, b in zip(self.source, self.target, strict=True)]
        return {"matches": len(shifts), "maxShift": max(shifts, default=0)}


def _matches(own, lead, rate, offset, tolerance):
    """Monotone nearest attacks. Two ornaments cannot claim the same beat."""
    pairs = []
    low = 0
    for start in own:
        if low >= len(lead):
            break
        expected = start * rate + offset
        pos = bisect_left(lead, expected, low)
        choices = range(max(low, pos - 1), min(pos + 1, len(lead)))
        j = min(choices, key=lambda k: abs(lead[k] - expected))
        residual = abs(expected - lead[j])
        if residual <= tolerance:
            pairs.append((start, lead[j], residual))
            low = j + 1
    return pairs


def follow(notes, melody, limit):
    """Align only with evidence of a common performance.

    A long intentional pickup, an unrelated phrase or a short take is
    preferable to a speculative stretch. Tempo estimates can be half-time
    or double-time, so the actual attacks must corroborate a change.
    """
    own = [n.start for n in notes]
    lead = [n.start for n in melody]
    if min(len(own), len(lead)) < 4 or abs(own[0] - lead[0]) > 330:
        return Alignment()
    spacing = median(b - a for a, b in pairwise(lead))
    tolerance = min(100, max(38, spacing * 0.22))
    candidates = {1.0}
    # Infer drift from separated attacks. Include near neighbours for
    # occasional split or missing notes. Never use pitch as a timing cue.
    for i in range(3, len(own), max(1, len(own) // 12)):
        for other in lead[max(3, i - 2) : i + 3]:
            rate = (other - lead[0]) / (own[i] - own[0])
            if 0.85 <= rate <= 1.17:
                candidates.add(rate)

    best, score, pace = [], 0, 1.0
    for rate in sorted(candidates):
        pairs = _matches(own, lead, rate, lead[0] - own[0] * rate, tolerance)
        quality = sum(1 - 0.55 * error / tolerance for _, _, error in pairs)
        quality -= abs(1 - rate) * 2
        if quality > score:
            best, score, pace = pairs, quality, rate
    # Require both coverage and agreement over time, not one lucky chord.
    count = min(len(own), len(lead))
    # With only a few attacks, five incidental matches out of seven are
    # common across unrelated phrases. Demand stronger evidence there.
    if len(best) < 4 or score < 0.63 * count:
        return Alignment()
    # Correct the common tempo in full. Retain a little local expression:
    # keeping even 7% of the *total* drift puts the end of a long phrase
    # hundreds of milliseconds late.
    source, target = [], []
    for x, y, _ in best:
        residual = (x - own[0]) * pace + lead[0] - y
        aligned = y + round(residual * 0.07)
        if source and not 0.7 <= (aligned - target[-1]) / (x - source[-1]) <= 1.36:
            continue
        source.append(x)
        target.append(aligned)
    common = min((own[-1] - own[0]) * pace, lead[-1] - lead[0])
    if len(source) < max(4, (0.8 if count < 10 else 0.65) * count) or target[
        -1
    ] - target[0] < max(650, 0.75 * common):
        return Alignment()
    clock = Alignment(tuple(source), tuple(target))
    if clock.at(notes[-1].start + notes[-1].duration) > limit:
        return Alignment()
    return clock


def align_percussion(events, pulse, starts, *, follow_until=None):
    """Move already present strokes as a group. Never fill rests or add hits.

    Use one continuous correction for all percussion rows, including
    deliberately offset attacks. A nearby lead attack can move a stroke a
    few milliseconds. Leave syncopation well away from the melody alone.
    """
    if not events or not starts:
        return events

    def move(ms):
        bend = 0
        if pulse:
            beat = (ms - pulse.anchor) / pulse.unit
            bend = pulse.at(beat) - ms
            if follow_until is None:
                bend = max(-90, min(90, bend))
            else:
                # A verified tempo change may accumulate across bars.
                # Taper late shifts near the end to keep the final rest.
                bend = min(bend, max(0, follow_until - ms) * 0.5)
        at = ms + bend
        i = bisect_left(starts, at)
        nearest = min(starts[max(0, i - 1) : i + 1], key=lambda t: abs(t - at))
        distance = nearest - at
        # A smooth capture zone is zero at 80ms on either side. Keep it
        # narrower than half an inter-onset gap on fast figures.
        radius = 80
        p = bisect_left(starts, nearest)
        if p and distance > 0:
            radius = min(radius, (nearest - starts[p - 1]) / 2)
        if p + 1 < len(starts) and distance < 0:
            radius = min(radius, (starts[p + 1] - nearest) / 2)
        weight = max(0, 1 - (distance / radius) ** 2)
        return max(0, round(at + 0.69 * distance * weight**2))

    return [replace(event, start=move(event.start)) for event in events]
