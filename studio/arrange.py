"""Write individual parts against the melody, harmony and sectional dynamics."""

from __future__ import annotations

from dataclasses import dataclass, replace
from itertools import product
from random import Random

from .compose import nearest
from .patches import DRUMS, PATCHES
from .score import Chord, Note, Song


@dataclass(frozen=True)
class Event:
    patch: str
    bus: str
    at: int
    length: int
    pitch: int
    velocity: int
    # Only the melodic parts carry words, pitch scoops and vibrato.
    note: Note | None = None

    @property
    def part(self):
        if self.bus in ("lead", "harmony"):
            return self.bus
        return self.patch

    @property
    def end(self):
        return self.at + self.length


def close_voicing(chord, previous, high):
    """Find a playable three-part upper-voice inversion with minimal movement."""
    root, third, fifth = chord.tones[:3]
    top = chord.tones[-1]
    colors = (third, fifth, root) if len(chord.tones) == 3 else (third, top, fifth)
    # A dominant ninth also needs the seventh.
    if len(chord.tones) == 5:
        colors = (third, chord.tones[3], top)
    choices = [
        tuple(p for p in range(lo, hi + 1) if p % 12 in colors)
        for lo, hi in ((48, 62), (55, 69), (61, 78))
    ]
    target = (54, 62, 71 if high else 67)

    def cost(notes):
        move = sum(abs(p - q) for p, q in zip(notes, previous or target, strict=True))
        spread = sum(abs(p - q) for p, q in zip(notes, target, strict=True))
        return move * 0.8 + spread * 0.48 + abs((notes[2] - notes[0]) - 13) * 0.14

    return min(
        (
            n
            for n in product(*choices)
            if n[0] + 3 <= n[1] and n[1] + 3 <= n[2] and len({p % 12 for p in n}) == 3
        ),
        key=cost,
    )


def backing_notes(song):
    """A quieter lower harmony joins refrains and the end of a pre-chorus."""
    if not song.harmony:
        return []
    result = []
    prev = None
    for n in song.notes:
        bar = song.bars[n.at // song.width]
        if bar.section not in ("chorus", "lift") or (
            bar.section == "lift" and bar.energy < 71
        ):
            prev = None
            continue
        if n.lyric == "+" and (not result or result[-1].end != n.at):
            continue
        chord = Chord.parse(bar.chord)

        def interval_cost(p, n=n, chord=chord, prev=prev):
            gap = abs(n.pitch - p)
            return (
                (0 if p % 12 in chord.tones else (2.3 if n.at % 4 == 0 else 0.46))
                + (0 if gap in (3, 4) else 1.15 if gap in (5, 7) else 5)
                + (abs(p - prev) * 0.24 if prev else 0)
                + (1.5 if p > n.pitch else 0)
            )

        pitch = min(
            (
                p
                for p in range(max(52, n.pitch - 8), min(76, n.pitch + 9))
                if p % 12 in set(song.scale) | set(chord.tones)
                and abs(n.pitch - p) >= 3
            ),
            key=interval_cost,
            default=None,
        )
        if pitch is None:
            pitch = nearest(chord.tones, n.pitch - 4, 48, 79)
        result.append(
            replace(
                n,
                pitch=pitch,
                velocity=max(1, n.velocity - 5),
                slide=0,
                vibrato=n.vibrato // 2,
            )
        )
        prev = pitch
    return result


def arrange(song: Song):
    events = []
    w = song.width
    chords = [Chord.parse(b.chord) for b in song.bars]
    for bus, notes in (("lead", song.notes), ("harmony", backing_notes(song))):
        patch = (
            song.lead
            if bus == "lead" or song.lead == "singer"
            else ("clarinet" if song.lead != "oboe" else "viola")
        )
        events.extend(
            Event(patch, bus, n.at, n.length, n.pitch, n.velocity, n) for n in notes
        )
    previous = None
    motion = song.style == "motion"
    small = song.style == "chamber"
    hook = next(
        (
            i
            for i, n in enumerate(song.notes)
            if song.bars[n.at // w].section == "chorus"
        ),
        0,
    )
    motif = song.notes[hook : hook + 6]
    for i, (bar, chord) in enumerate(zip(song.bars, chords, strict=True)):
        start = i * w
        last = i == len(song.bars) - 1
        first_section = not i or bar.section != song.bars[i - 1].section
        next_section = None if last else song.bars[i + 1].section
        change = not last and next_section != bar.section
        entering = change and next_section in ("chorus", "lift")
        energy = bar.energy
        section = bar.section
        high = section == "chorus" or energy >= 78
        exposed = not any(n.at < start + w and n.end > start for n in song.notes)
        rng = Random(song.seed + 31 * i)
        low, mid, top = close_voicing(chord, previous, high)
        previous = (low, mid, top)
        bass = nearest((chord.bass,), 37, 30, 43)
        fifth = nearest((chord.tones[2],), bass + 7, 36, 55)
        root = nearest((chord.root,), 47, 41, 55)
        arp = [n for n in range(47, 89) if n % 12 in chord.tones]
        a = next(j for j, p in enumerate(arp) if p >= 55)
        notes = arp[a : a + 7]

        def add(
            name, at, length, pitch, weight=1, *, energy=energy, rng=rng, start=start
        ):
            vel = max(
                15, min(124, round((34 + 0.63 * energy) * weight + rng.uniform(-3, 3)))
            )
            events.append(
                Event(
                    name, PATCHES[name][0], start + at, min(w - at, length), pitch, vel
                )
            )

        def drum(name, at, weight=1):
            add(name, at, 1 if name == "snare" else 2, DRUMS[name], weight)

        # Keys and harp trade the pulse. A written bass note anchors inversions.
        if last:
            add("piano", 0, w, bass + 12, 0.81)
            for k, p in enumerate((low, mid, top)):
                add("harp", k, w - k, p, 0.93 - k * 0.1)
        elif small or (not motion and not high):
            add("piano", 0, 6, bass + 12, 0.93)
            if not small:
                add("piano", 0, 5, notes[1], 0.72)
            pattern = ((1, 3, 4, 2, 1, 4, 3, 2), (0, 2, 3, 1, 4, 3, 2, 1))[i % 2]
            for k in range(1, w // 2):
                if (not small and k in (3, 5)) or (k == w // 2 - 1 and entering):
                    continue
                p = notes[pattern[k]]
                add("piano", 2 * k, 3, p, 0.79 if k % 2 == 0 else 0.64)
                if small and not k % 4 and i % 2:
                    add("piano", 2 * k, 3, notes[max(0, pattern[k] - 2)], 0.53)
        elif high and not motion:
            for pos in (0, w // 2):
                for p in (low, mid, top):
                    add("piano", pos, 4, p, 0.68 if pos else 0.74)
        if not last and (section in ("intro", "break", "outro") or high or entering):
            figure = (
                (0, 1, 3, 4, 5, 3, 4, 6) if i % 2 == 0 else (1, 2, 4, 5, 6, 5, 4, 3)
            )
            for k in range(w // 2):
                if k % 2 and (small or high and not entering):
                    continue
                add("harp", k * 2, 4, notes[figure[k]], 0.67 if high else 0.8)
        if (high and first_section or exposed and (not i or last)) and not small:
            add("glock", 0, 4, nearest((chord.root,), 87, 79, 98), 0.64)

        # Basses mark harmonic rhythm, then lead into the next root.
        if not small and (i or high or motion):
            add("contrabass", 0, w if not motion else w // 2, bass, 0.97)
            if motion:
                add(
                    "contrabass",
                    w // 2,
                    w // 2,
                    fifth - 12 if fifth >= 42 else fifth,
                    0.8,
                )
        if last:
            add("cello", 0, w, bass + 12, 0.9)
        elif motion or (small and section == "verse"):
            for k in range(song.meter):
                p = (bass + 12, fifth, root, bass + 12)[k]
                add(
                    "cello-pizz",
                    k * 4,
                    2 if motion and k == song.meter - 1 else 3,
                    p,
                    1.1 if k == 0 else 0.86,
                )
            if motion:
                add(
                    "cello-pizz",
                    w - 2,
                    2,
                    nearest((chords[i + 1].bass,), 47, 36, 55),
                    0.72,
                )
        elif section == "intro" or small:
            add("cello", 0, w, low, 0.84)
        else:
            add("cello", 0, w - 4 if change or high else w, root, 0.88)
            if change or high:
                target = nearest((chords[i + 1].root,), root, 38, 58)
                passing = nearest(song.scale, (target + root) / 2, 37, 60)
                add("cello", w - 4, 4, passing, 0.77)

        # Sustains connect the chord inversions. Spiccato uses a 3+3+2 accent pattern.
        if motion and not last:
            for k in range(w // 2):
                accent = k in ((0, 3, 6) if w == 16 else (0, 3))
                p = (mid, top, mid, top, mid, notes[2], top, mid)[k]
                add("spiccato", k * 2, 2, p, 1.12 if accent else 0.8)
                if accent:
                    add("viola-pizz", k * 2, 2, low, 0.95)
            if high or exposed:
                add("violin", 0, w, top, 0.72)
        elif small and not high and not last:
            if i % 2:
                add("viola-pizz", 4, 2, mid, 0.73)
                add("violin-pizz", w - 4, 2, top, 0.71)
            elif section == "lift":
                add("viola", 0, w, mid, 0.72)
        else:
            add("viola", 0, w, mid, 0.78 if not high else 0.88)
            if high or section != "verse" or i % 2 or last:
                add("violin", 0, w, top, 0.85 if high else 0.69)
            if high and not last:
                for k in range(2, w, 4):
                    add("viola-pizz", k, 2, low, 0.71)

        # Winds quote the hook where the singer leaves space, in the current harmony.
        if exposed and motif and not last:
            patch = ("flute" if i % 2 else "oboe") if not small else "clarinet"
            lead_range = 76 if patch == "flute" else 68
            base = nearest(chord.tones[:3], lead_range, 58, 82)
            points = (0, 4, 6, 8, 12) if w == 16 else (0, 4, 6, 8)
            for j, at in enumerate(points):
                pitch = base + motif[(j + 2 * i) % len(motif)].pitch - motif[0].pitch
                pitch = nearest(
                    song.scale if at % 4 else chord.tones[:3], pitch, 61, 84
                )
                length = points[j + 1] - at if j < len(points) - 1 else w - at - 1
                add(patch, at, length, pitch, 1.03 if not j else 0.88)
        elif not last and (change or i % 2):
            end = max(
                (n.end - start for n in song.notes if start <= n.at < start + w),
                default=w,
            )
            if end <= w - 2:
                patch = "flute" if section == "chorus" else "clarinet"
                add(patch, end, w - end, nearest(chord.tones, top + 4, 60, 82), 0.75)
            elif change:
                add("oboe", w - 4, 4, top, 0.58)
        if (high or motion) and i % 2 == 0:
            add("bassoon", 0, w, low, 0.69)
        if high and not last and i % 2 == 0 and not small:
            add("clarinet", 0, 6, mid, 0.71)
            add("clarinet", 6, w - 6, top, 0.62)
        if last and not small:
            add("flute", 0, w - 2, nearest((chord.root,), 76, 62, 84), 0.75)

        if not small:
            if high or section == "lift" or motion or last:
                add("horn", 0, w, low, 0.9 if high else 0.72)
                if high and (i % 2 or motion) and not last:
                    add("trumpet", w - 6, 2, mid, 0.68)
                    add("trumpet", w - 4, 4, top, 0.81)
            if (motion or high) and not last:
                drum("kick", 0, 0.91)
                if motion or i % 2:
                    drum("kick", w // 2, 0.71)
                drum("snare", 4, 0.59 if not motion else 0.81)
                if w == 16:
                    drum("snare", 12, 0.71 if not motion else 0.88)
                if motion:
                    for at in (2, w - 3, w - 1):
                        drum("snare", at, 0.47 if at == 2 else 0.58)
            if entering and next_section == "chorus":
                add("swell", 0, w, 55, 0.83)
            if high and first_section or motion and change:
                drum("crash", 0, 0.71)
            if (high and i % 2 == 0) or last or motion or entering:
                tp = nearest((chord.root,), 46, 38, 55)
                add("timpani", 0, 4, tp, 0.91 if not last else 0.64)
                if entering or motion and change:
                    for k in range(4):
                        add("timpani", w - 4 + k, 1, tp, 0.46 + 0.13 * k)
    # An edited bar owns just that instrument, including a deliberate rest.
    # All other orchestral parts still follow chord, dynamics and style changes.
    events = [
        e
        for e in events
        if e.bus in ("lead", "harmony") or e.patch not in song.bars[e.at // w].parts
    ]
    for index, bar in enumerate(song.bars):
        for name, manual in bar.parts.items():
            events.extend(
                Event(
                    name,
                    PATCHES[name][0],
                    index * w + n.at,
                    n.length,
                    n.pitch,
                    n.velocity,
                )
                for n in manual
            )
    return tuple(sorted(events, key=lambda e: (e.at, e.part, e.pitch)))
