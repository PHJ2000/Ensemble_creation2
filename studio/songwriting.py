"""Fit Korean words to a recorded melody while keeping all its note boundaries."""

from __future__ import annotations

import itertools
from dataclasses import replace

from .compose import parse_lines
from .patches import KOREAN
from .score import PartNote, ScoreError, flag


def syllables(song, lyrics):
    """Weighted alignment between a lyric draft and an existing series of notes.

    The only possible insertion is a vowel extension on a connected note.
    Never remove a word, sing across a rest or make a new attack on a note too
    short to pronounce. Prefer syllables on pulses and at the start of phrases.
    """
    letters = []
    lines = set()
    for _, line in parse_lines(lyrics, 512):
        if line:
            lines.add(len(letters))
            letters.extend(line)
    notes = song.notes
    total = len(notes)
    if not letters or not notes:
        raise ScoreError("부를 선율을 고르고 한글 가사를 적어 주세요.")
    count = len(letters)
    if count > total:
        raise ScoreError(
            f"가사 {count}자에 음표가 {total}개예요. 가사를 조금 줄여 주세요."
        )
    phrases = 1 + sum(a.end < b.at for a, b in itertools.pairwise(notes))
    if sum(c != "+" for c, _ in letters) < phrases:
        raise ScoreError(
            f"쉰 뒤에는 새 글자로 시작해요. 쉬는 구간을 줄이거나 한글을 {phrases}자 이상 적어 주세요."
        )
    # DP over the number of written characters consumed so far. A byte per
    # state records whether we added an extension or used the next character.
    paths = []
    costs = {0: 0.0}
    for i, n in enumerate(notes):
        row = bytearray(count + 1)
        scores = {}
        pause = not i or notes[i - 1].end < n.at
        short = n.length * song.step < 0.11
        strong = not n.at % 4
        for used, before in costs.items():
            if used < count:
                c, word = letters[used]
                if (c == "+" and not pause) or (c != "+" and not short):
                    cost = before
                    if c != "+":
                        if not word and pause:
                            cost += 1.3
                        if used in lines and not pause:
                            cost += 0.86
                        if used in lines and pause:
                            cost -= 1.2
                        if word and strong:
                            cost -= 0.22
                        if n.length * song.step < 0.19:
                            cost += 0.82
                    if cost < scores.get(used + 1, float("inf")):
                        row[used + 1] = 1
                        scores[used + 1] = cost
            if not pause and used > 0 and count - used < total - i:
                cost = before + (0.56 if strong else 0) + 0.06 * n.length
                if cost < scores.get(used, float("inf")):
                    row[used] = 2
                    scores[used] = cost
        if not scores:
            if short:
                raise ScoreError(
                    f"{i + 1}번째 음에 글자를 넣기에는 너무 짧아요. 길이를 늘리거나 BPM을 낮춰 주세요."
                )
            raise ScoreError("쉬는 곳 다음에 +가 오지 않게 가사를 조절해 주세요.")
        paths.append(row)
        # Spread held vowels across the phrase instead of using up every
        # syllable at the beginning and singing the last one for several bars.
        target = (i + 1) * count / total
        costs = {k: v + 0.14 * abs(k - target) for k, v in scores.items()}
    if count not in costs:
        raise ScoreError(
            "가사가 빠른 구간에 다 들어가지 않아요. 글자를 줄이거나 BPM을 낮춰 주세요."
        )
    mapped = []
    for row in reversed(paths):
        if row[count] == 1:
            count -= 1
            mapped.append(letters[count])
        else:
            mapped.append(("+", False))
    return list(reversed(mapped))


def shift(notes, low, high):
    lo = min(n.pitch for n in notes)
    hi = max(n.pitch for n in notes)
    for by in (0, 12, -12, 24, -24):
        if low <= lo + by and hi + by <= high:
            return by
    return None


def double_lead(song):
    """Write a quiet independent instrumental part. Protect existing edits."""
    patch = song.lead
    if patch not in KOREAN:
        raise ScoreError("함께 연주할 국악기를 주선율로 선택해 주세요.")
    if any(patch in b.parts for b in song.bars):
        raise ScoreError(
            "이 악기에 직접 편집한 반주가 있어요. 보컬만 선택하면 반주를 유지해요."
        )
    by = shift(song.notes, *KOREAN[patch])
    if by is None:
        raise ScoreError(
            "주선율이 이 악기의 반주 음역을 벗어나요. 보컬만 선택해 주세요."
        )
    voices = [[] for _ in song.bars]
    for n in song.notes:
        at = n.at
        while at < n.end:
            bar, start = divmod(at, song.width)
            size = min(song.width - start, n.end - at)
            voices[bar].append(
                PartNote(start, size, n.pitch + by, max(1, round(n.velocity * 0.76)))
            )
            at += size
    return tuple(
        replace(bar, parts={**bar.parts, patch: tuple(line)}) if line else bar
        for bar, line in zip(song.bars, voices, strict=True)
    )


def sing_along(song, lyrics, keep):
    mapped = syllables(song, lyrics)
    by = shift(song.notes, 45, 81)
    if by is None:
        raise ScoreError(
            "선율의 음역이 넓어요. 높은 음과 낮은 음 사이를 세 옥타브 안으로 줄여 주세요."
        )
    bars = double_lead(song) if flag(keep) else song.bars
    notes = tuple(
        replace(n, pitch=n.pitch + by, lyric=c, word=word, phonetic="")
        for n, (c, word) in zip(song.notes, mapped, strict=True)
    )
    return replace(song, lead="singer", bars=bars, notes=notes).check(ready=True)
