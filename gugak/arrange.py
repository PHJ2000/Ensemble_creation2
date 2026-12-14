"""Heterophonic responses and original short rhythmic arrangements."""

from __future__ import annotations

from dataclasses import dataclass
from itertools import cycle

from .catalog import PLUCKED
from .score import RHYTHMS, Score

# Pulses are dotted quarters. Numbers here are eighth-note offsets. The
# figures borrow a jangdan's pulse grouping, not a fixed traditional score.
PATTERNS = {
    "semachi": (
        (0, "deong", 95),
        (3, "deong", 77),
        (5, "deok", 79),
        (6, "kung", 84),
        (8, "deok-", 67),
    ),
    "gutgeori": (
        (0, "deong", 105),
        (2, "gideok", 85),
        (3, "kung", 79),
        (4.5, "roll", 75),
        (6, "kung-", 75),
        (8, "deok", 97),
        (9, "kung", 84),
        (10, "deo-", 64),
        (11, "deok-", 64),
    ),
    "jajinmori": (
        (0, "deong", 104),
        (3, "kung", 85),
        (6, "kung", 85),
        (8, "deok", 99),
        (9, "kung", 83),
    ),
}
# MIDI fallback percussion keys are only a timing guide.
KEYS = {
    "deong": 41,
    "gideok": 37,
    "deok": 38,
    "kung": 43,
    "roll": 40,
    "deo": 39,
    "jing": 57,
    "gaeng": 49,
    "gaet": 42,
    "go": 36,
}


@dataclass(frozen=True)
class Event:
    bus: str
    patch: str
    start: int
    duration: int
    pitch: int
    velocity: int
    style: str = "plain"
    curve: tuple = ()
    levels: tuple = ()

    @property
    def end(self):
        return self.start + self.duration


def hit(at, patch, style, velocity, ms=950):
    bus = "metal" if patch in ("jing", "kkwaenggwari") else "drums"
    return Event(bus, patch, at, ms, KEYS[style.rstrip("+-")], velocity, style)


def rhythm(score, notes, clock):
    last = notes[-1]
    end = last.start + last.duration
    if score.rhythm == "none":
        return
    if score.rhythm == "free":
        # Breathe with the performer even in the absence of a regular beat.
        previous = -2000
        strokes = cycle(("kung-", "deok-", "kung", "deo-"))
        for i, n in enumerate(notes):
            silence = n.start - notes[i - 1].start - notes[i - 1].duration if i else 0
            first = i == 0 or silence > 520
            if not first and n.start - previous < 310:
                continue
            if first:
                yield hit(n.start, "janggu", "deong", 89)
                if score.ensemble == "group" and not i:
                    yield hit(n.start, "jing", "jing", 61, 4750)
            elif n.velocity >= 71 or n.duration >= 310:
                yield hit(
                    n.start + 9, "janggu", next(strokes), round(n.velocity * 0.72)
                )
            else:
                continue
            previous = n.start
        return
    width = RHYTHMS[score.rhythm]
    first = 0
    beat = 0
    while clock.at(first) < end:
        pulse = clock.at(first + 1) - clock.at(first)
        for offset, style, velocity in PATTERNS[score.rhythm]:
            at = round(clock.at(first + offset / 3))
            if at >= end:
                break
            if beat % 4 == 3 and offset == 0:
                style = "deong+"
            if style == "roll" and pulse < 460:
                style = "deo-"
            yield hit(
                at,
                "janggu",
                style,
                velocity,
                round(pulse * 0.49) if style == "roll" else 1180,
            )
        if score.ensemble == "group":
            t = round(clock.at(first))
            if beat % 4 == 0:
                yield hit(t, "jing", "jing", 65, 4800)
            yield hit(t, "jwago", "go", 80)
            if beat % 2 == 1 and t + 10 < end:
                yield hit(t + 10, "kkwaenggwari", "gaeng-", 65)
                fill = round(clock.at(first + width - 1 / 3))
                if fill < end:
                    yield hit(fill, "kkwaenggwari", "gaet", 67)
        beat += 1
        first += width


def answer(score, notes):
    # A plucked countervoice leaves the sustained lead free and vice versa.
    # Every answer uses the performer's own pitches, including passing tones.
    reply = "haegeum" if score.instrument in PLUCKED else "gayageum"
    shift = score.shift(reply)
    last = -4000
    bass_at = -4000
    low = "gayageum25" if score.instrument == "geomungo" else "geomungo"
    for i, n in enumerate(notes):
        tail = n.start + n.duration
        next_at = notes[i + 1].start if i + 1 < len(notes) else tail
        gap = next_at - tail
        first = i == 0 or n.start - notes[i - 1].start - notes[i - 1].duration >= 380
        stop = gap > 290 or i == len(notes) - 1
        if score.ensemble == "group" and (
            first
            or n.start - bass_at >= 1.78 * score.pulse
            or stop
            and n.start - bass_at >= 490
        ):
            pitch = n.pitch
            while pitch > 52:
                pitch -= 12
            while pitch < 41:
                pitch += 12
            yield Event(
                "base",
                low,
                n.start,
                min(1300, max(400, n.duration + 170)),
                pitch,
                83 if first else 73,
                "bend" if stop else "plain",
            )
            bass_at = n.start
        if n.start < last + 45:
            continue
        key = n.pitch + shift
        if gap > 360:
            # Answer a phrase in the open space without erasing its rest.
            at = tail + 45
            length = min(gap - 100, 800)
            if i > 0 and gap >= 650:
                turn = min(235, round(0.37 * length))
                yield Event("reply", reply, at, turn, notes[i - 1].pitch + shift, 66)
                at += turn + 18
                length -= turn + 18
        elif n.duration >= 470 or stop or first and n.duration >= 315:
            at = n.start + min(145, round(n.duration * 0.24))
            length = max(68, tail - at - 15)
        elif reply == "gayageum" and n.start - last > 700:
            at = n.start + 28
            length = n.duration
        else:
            continue
        yield Event(
            "reply",
            reply,
            at,
            length,
            key,
            73 if stop else 64,
            "bend" if length > 440 else "plain",
        )
        last = at + length


def arrange(score: Score):
    clock = score.clock()
    notes = score.timed(clock)
    shift = score.shift()
    events = []
    for n in notes:
        style = n.style if n.style != "auto" else "follow"
        if style == "plain":
            amount = 0.0
        else:
            amount = score.expression * 0.01
        curve = tuple(round(c * amount) for c in n.curve) if amount else ()
        if style == "slide":
            curve = curve or (0, 0)
            curve = (
                tuple(
                    round(
                        c
                        - 125
                        * max(0, 1 - (i * n.duration / (len(curve) - 1)) / 145) ** 2
                    )
                    for i, c in enumerate(curve)
                )
                if len(curve) > 1
                else (-125, 0)
            )
        levels = (
            tuple(round(100 + amount * (v - 100)) for v in n.levels) if amount else ()
        )
        events.append(
            Event(
                "lead",
                score.instrument,
                n.start,
                n.duration,
                n.pitch + shift,
                n.velocity,
                style,
                curve,
                levels,
            )
        )
    if score.ensemble != "solo":
        events.extend(answer(score, notes))
    events.extend(rhythm(score, notes, clock))
    # An early downbeat can fall before the take. Keep every later stroke of
    # that cycle rather than waiting an entire bar to start the accompaniment.
    return sorted(
        (e for e in events if 0 <= e.start < score.duration), key=lambda e: e.start
    )
