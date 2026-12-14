"""Deterministic, phrase-based composition. All algorithms operate on local data."""

from __future__ import annotations

import math
import random
from dataclasses import replace

from .korean import lyrics_lines
from .score import (
    MAX_BARS,
    SCALES,
    SECTIONS,
    Bar,
    Chord,
    Note,
    ScoreError,
    Song,
    flag,
    integer,
    settings,
)

# Roman degrees use 1..7. In a minor key the dominant may raise the leading tone.
PROGRESSIONS = {
    "intro": ((1, 5), (4, 1), (1, 4)),
    "verse": ((1, 5, 6, 4), (1, 3, 4, 5), (6, 4, 1, 5), (1, 4, 2, 5)),
    "lift": ((2, 3, 4, 5), (6, 3, 4, 5), (4, 1, 2, 5)),
    "chorus": (
        (4, 5, 3, 6, 2, 5, 4, 1),
        (1, 5, 6, 3, 4, 1, 2, 5),
        (6, 4, 1, 5, 4, 5, 6, 1),
    ),
    "break": ((6, 3, 4, 5), (1, 5, 4, 5)),
    "bridge": ((6, 3, 2, 5), (2, 6, 4, 5), (4, 3, 6, 5)),
    "outro": ((4, 1), (5, 1)),
}
SHAPES = {
    "intro": (2, 4, 3, 2, 1, 2),
    "verse": (2, 2, 4, 3, 1, 2, 1),
    "lift": (1, 2, 4, 3, 5, 4, 6),
    "chorus": (4, 5, 7, 7, 6, 4, 5, 4),
    "break": (6, 4, 3, 2, 4, 5),
    "bridge": (5, 3, 2, 0, 2, 3, 4),
    "outro": (4, 3, 1, 2, 0),
}
ENERGY = {
    "intro": 45,
    "verse": 53,
    "lift": 68,
    "chorus": 89,
    "break": 64,
    "bridge": 57,
    "outro": 44,
}
HEADERS = {f"[{label}]": k for k, label in SECTIONS.items()}
HEADERS.update({f"[{k}]": k for k in SECTIONS})


def nearest(tones, target, low=0, high=127):
    return min(
        (x for x in range(low, high + 1) if x % 12 in tones),
        key=lambda x: abs(x - target),
    )


def degree_chord(key, minor, degree, quality=None):
    tones = SCALES[minor]
    root = (key + tones[degree - 1]) % 12
    kind = (("", "m", "m", "", "", "m", "dim"), ("m", "dim", "", "m", "", "", ""))[
        minor
    ][degree - 1]
    return Chord(root, quality if quality is not None else kind, root)


def parse_lines(raw, limit):
    if not isinstance(raw, str) or len(raw) > 4096:
        raise ScoreError("가사는 4,096자까지 입력할 수 있어요.")
    section = None
    parts = []
    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped in HEADERS:
            section = HEADERS[stripped]
            if section in ("intro", "break", "outro"):
                parts.append((section, []))
                section = None
            continue
        rows = lyrics_lines(stripped)
        if not rows:
            continue
        row = rows[0]
        while len(row) > limit:
            cut = next((i for i in range(limit, limit // 2, -1) if row[i][1]), None)
            if not cut:
                cut = next((i for i in range(limit, 0, -1) if row[i][0] != "+"), None)
            if not cut:
                raise ScoreError("한 음절을 너무 오래 이었어요. +를 줄여 주세요.")
            parts.append((section, row[:cut]))
            row = row[cut:]
        parts.append((section, row))
    return parts


def form(cfg, raw):
    """Choose a two-bar phrase per lyric line and reserve space for the orchestra."""
    width = cfg["meter"] * 4
    rows = parse_lines(raw.get("lyrics", ""), 12 if width == 16 else 9)
    bookends = flag(raw.get("bookends", True))
    if not rows:
        if cfg["lead"] == "singer":
            raise ScoreError("한글 가사를 입력하거나 주선율 악기를 골라 주세요.")
        count = integer(raw.get("phrases", 6), 1, 22, "연주 구절 수")
        rows = [
            (None, [("라", i == 0) for i in range(min(width // 2 + x % 3, 12))])
            for x in range(count)
        ]
    elif not any(row for _, row in rows):
        raise ScoreError("구성 아래에 부를 가사를 적어 주세요.")
    result = []
    for index, (explicit, row) in enumerate(rows):
        default = "verse"
        if len(rows) > 1 and index >= math.ceil(len(rows) / 2):
            default = "chorus"
        elif len(rows) >= 5 and index == math.ceil(len(rows) / 2) - 1:
            default = "lift"
        result.append((explicit or default, row))
    if bookends:
        if result[0][0] != "intro":
            result.insert(0, ("intro", []))
        if result[-1][0] != "outro":
            result.append(("outro", []))
    if len(result) * 2 > MAX_BARS:
        raise ScoreError(
            f"가사를 짧게 나눠 주세요. 전주와 마무리를 포함해 {MAX_BARS // 2}구절까지 가능해요."
        )
    return result


def harmony_plan(cfg, rows):
    bars = []
    seq = {}
    last = max(i for i, r in enumerate(rows) if r[1])
    for i, (section, line) in enumerate(rows):
        if i == 0 or rows[i - 1][0] != section:
            options = PROGRESSIONS[section]
            seq = options[(cfg["seed"] + i // 3) % len(options)]
            idx = 0
        for j in (0, 1):
            degree = seq[(idx + j) % len(seq)]
            if (
                j
                and i + 1 < len(rows)
                and rows[i + 1][0] == "chorus"
                and section != "chorus"
            ):
                degree = 5
            if i == last:
                degree = (5, 1)[j]
            chord = degree_chord(cfg["key"], cfg["minor"], degree)
            if degree == 5 and (j or i == last):
                chord = replace(chord, quality="7")
            elif degree == 1 and section in ("intro", "outro", "chorus") and not j:
                chord = replace(chord, quality=chord.quality + "add9")
            elif (
                degree in (2, 3, 4, 6)
                and cfg["style"] == "chamber"
                and chord.quality != "dim"
            ):
                chord = replace(
                    chord,
                    quality=chord.quality + ("maj7" if not chord.quality else "7"),
                )
            energy = ENERGY[section] + (3 if j else 0)
            if section == "lift":
                energy += idx * 2
            if section == "outro" and j:
                energy -= 12
            bars.append(Bar(chord.name(), section, min(100, energy)))
        idx += 2
    return bars


def bar_rhythm(slots, count, rng, ending, syncopate):
    # Draft in eighth notes. Keep the final syllable singable and leave a breath.
    rest = 1 if ending and slots > count else 0
    available = slots - rest
    sizes = [1] * count
    if ending and available > count:
        sizes[-1] += 1
    while sum(sizes) < available:
        choices = []
        for i, n in enumerate(sizes):
            cost = n + 0.25 * rng.random()
            if i == len(sizes) - 1:
                cost -= 1.25 if ending else 0.1
            if not i:
                cost -= 0.47
            if syncopate and i == 1:
                cost -= 0.66
            if i % 2:
                cost += 0.11
            choices.append((cost, i))
        sizes[min(choices)[1]] += 1
    return [2 * n for n in sizes]


def rhythm(row, width, rng, syncopate):
    total = len(row)
    slots = width // 2
    if total == 1:
        return [(0, width)]
    dividing = range(max(1, total - slots), min(slots, total - 1) + 1)
    cut = min(
        dividing,
        key=lambda i: abs(i - total * 0.54) - 0.88 * row[i][1] + 0.13 * rng.random(),
    )
    lengths = bar_rhythm(slots, cut, rng, False, syncopate)
    lengths += bar_rhythm(slots, total - cut, rng, True, not syncopate)
    return [(sum(lengths[:i]), n) for i, n in enumerate(lengths)]


def contour(line, section, cfg, shape, rng, final, bar_pair):
    """Small dynamic programme over chord tones, passing tones and melodic leaps."""
    width = cfg["meter"] * 4
    key = cfg["key"]
    root = nearest((key,), 60)
    scale = SCALES[cfg["minor"]]
    roots = [Chord.parse(b.chord) for b in bar_pair]
    targets = []
    for i in range(len(line)):
        x = (len(shape) - 1) * i / max(1, len(line) - 1)
        a = int(x)
        degree = round(
            shape[a]
            + (shape[min(a + 1, len(shape) - 1)] - shape[a]) * (x - a)
            + rng.uniform(-0.58, 0.58)
        )
        targets.append(root + 12 * (degree // 7) + scale[degree % 7])
    states = {None: (0, [])}
    palette = {(key + t) % 12 for t in scale}
    for i, (tick, length) in enumerate(line):
        chord = roots[tick // width]
        tones = chord.tones[:3]
        cadence = final and i + 1 == len(line)
        strong = tick % width == 0 or length >= 5 or i + 1 == len(line)
        allowed = {key} if cadence else (set(tones) if strong else palette | set(tones))
        target = targets[i]
        new_states = {}
        for pitch in range(55, 77):
            if pitch % 12 not in allowed:
                continue
            cost = abs(pitch - target) * 0.48 + rng.uniform(0, 0.43)
            if pitch % 12 not in tones:
                cost += 1.1 if tick % 4 == 0 else 0.25
            if pitch < 58 or pitch > 74:
                cost += 1.45

            def transition(p, pitch=pitch, states=states):
                if p is None:
                    return 0
                interval = abs(p - pitch)
                step_cost = {
                    0: 1.3,
                    1: 0.25,
                    2: 0,
                    3: 0.28,
                    4: 0.39,
                    5: 0.85,
                    6: 3.7,
                    7: 1.55,
                }.get(interval, interval - 5)
                history = states[p][1]
                if interval == 0 and len(history) > 1 and history[-2] == pitch:
                    step_cost += 2.4
                if interval >= 5 and len(history) > 1 and abs(p - history[-2]) >= 5:
                    step_cost += 2.5
                if len(history) > 1 and history[-2] == pitch:
                    step_cost += 0.5
                return step_cost

            prev = min(states, key=lambda p: states[p][0] + transition(p))
            new_states[pitch] = (
                cost + states[prev][0] + transition(prev),
                states[prev][1] + [pitch],
            )
        states = new_states
    return min(states.values())[1]


def compose(raw):
    cfg = settings(raw)
    rows = form(cfg, raw)
    bars = harmony_plan(cfg, rows)
    width = cfg["meter"] * 4
    notes = []
    end = max(i for i, (_, row) in enumerate(rows) if row)
    k = 0
    for i, (section, row) in enumerate(rows):
        if not row:
            continue
        k = k + 1 if i and rows[i - 1][0] == section else 0
        # Repeated chorus lines share the hook, including across bridges.
        rng = random.Random(cfg["seed"] * 137 + (k % 2 if section == "chorus" else i))
        shape = SHAPES[section]
        if k % 2:
            shape = tuple(v - 1 for v in reversed(shape))
        if i == end:
            shape = (4, 5, 4, 3, 2, 1, 0)
        grid = rhythm(row, width, rng, (i + cfg["seed"]) % 2 > 0)
        pitches = contour(
            grid, section, cfg, shape, rng, i == end, bars[2 * i : 2 * i + 2]
        )
        for (c, word), (at, length), pitch in zip(row, grid, pitches, strict=True):
            velocity = round(
                52 + ENERGY[section] * 0.44 + (at % 4 == 0) * 6 + rng.randrange(-4, 4)
            )
            notes.append(
                Note(
                    2 * i * width + at,
                    length,
                    pitch,
                    velocity,
                    c,
                    word,
                    vibrato=50 if length >= 6 else 22,
                    slide=-20 if word and length >= 4 else 0,
                )
            )
    return Song(**cfg, bars=tuple(bars), notes=tuple(notes)).check(True)


def apply_lyrics(song, raw):
    """Retain positions, dynamics and melody when replacing the words."""
    rows = parse_lines(raw, 512)
    flat = [c for _, row in rows for c in row]
    if len(flat) != len(song.notes):
        raise ScoreError(
            f"음표 {len(song.notes)}개에 가사 {len(flat)}자를 넣으려고 해요. 음표마다 한 글자를 쓰고 남는 음은 +로 이으세요."
        )
    return replace(
        song,
        notes=tuple(
            replace(n, lyric=c, word=w, phonetic="")
            for n, (c, w) in zip(song.notes, flat, strict=True)
        ),
    ).check()


def fit_chords(song):
    """Reharmonise a melody while leaving its notes and form untouched."""
    chords = [degree_chord(song.key, song.minor, i + 1) for i in range(7)]
    states = {None: (0, [])}
    for i, bar in enumerate(song.bars):
        start, end = i * song.width, (i + 1) * song.width
        sounding = [n for n in song.notes if n.at < end and n.end > start]
        candidates = {}
        for j, ch in enumerate(chords):
            score = 0
            for n in sounding:
                weight = (min(n.end, end) - max(n.at, start)) * (
                    1.4 if n.at % 4 == 0 else 1
                )
                if n.pitch % 12 in ch.tones:
                    score += weight
                if n.pitch % 12 == ch.root:
                    score += weight * 0.16
            if j == 6 or (j == 1 and song.minor):
                score -= 3
            if j == 0 and (i == 0 or i == len(song.bars) - 1):
                score += 3

            def score_path(k, j=j, score=score, states=states):
                if k is None:
                    return score
                motion = (j - k) % 7
                bonus = {0: -1.6, 1: 0.45, 2: 0.2, 3: 1.5, 4: 1, 5: 0.8, 6: 0.34}[
                    motion
                ]
                return states[k][0] + score + bonus

            best = max(states, key=score_path)
            candidates[j] = (
                score_path(best),
                states[best][1] + [replace(bar, chord=ch.name())],
            )
        states = candidates
    return replace(song, bars=tuple(max(states.values(), key=lambda x: x[0])[1]))
