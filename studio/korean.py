"""Hangul lyrics to the syllables looked up in the supplied singer dictionary.

No text services are used. The original spelling stays in the score. The small
set of contextual rules here is deliberately overridable for names and poetry.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

from .score import HANGUL, ScoreError

ONSET = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"
CODA = " ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ"
DOUBLE = dict(
    zip(
        "ㄳㄵㄶㄺㄻㄼㄽㄾㄿㅀㅄ",
        [
            "ㄱㅅ",
            "ㄴㅈ",
            "ㄴㅎ",
            "ㄹㄱ",
            "ㄹㅁ",
            "ㄹㅂ",
            "ㄹㅅ",
            "ㄹㅌ",
            "ㄹㅍ",
            "ㄹㅎ",
            "ㅂㅅ",
        ],
    )
)
HARD = dict(zip("ㄱㄷㅂㅅㅈ", "ㄲㄸㅃㅆㅉ"))
ASPIRATE = dict(zip("ㄱㄷㅂㅈ", "ㅋㅌㅍㅊ"))
NEUTRAL = dict(
    zip(CODA, " ㄱㄱㄱㄴㄴㄴㄷㄹㄱㅁㄹㄹㄹㅂㄹㅁㅂㅂㄷㄷㅇㄷㄷㄱㄷㅂㄷ", strict=True)
)
NASAL = {"ㄱ": "ㅇ", "ㄷ": "ㄴ", "ㅂ": "ㅁ"}


def lyrics_lines(value):
    if not isinstance(value, str) or len(value) > 4096:
        raise ScoreError("가사 길이를 확인해 주세요.")
    rows = []
    for line in unicodedata.normalize("NFC", value).splitlines():
        line = re.sub(r"""[·.,…!?:;‘’“”'"()\[\]~—–-]+""", " ", line)
        words = line.split()
        if not words:
            continue
        if not all(HANGUL.fullmatch(c) or c == "+" for w in words for c in w):
            raise ScoreError(
                "한글 가사와 길게 이을 +만 사용할 수 있어요. 외국어와 숫자는 발음대로 적어 주세요."
            )
        if words[0][0] == "+":
            raise ScoreError("가사 줄의 처음에는 한글을 적어 주세요.")
        rows.append(
            [(c, i == 0 and c != "+") for word in words for i, c in enumerate(word)]
        )
    return rows


@dataclass
class Syllable:
    initial: str
    vowel: int
    final: str

    @classmethod
    def split(cls, c):
        i, tail = divmod(ord(c) - 0xAC00, 28)
        onset, vowel = divmod(i, 21)
        return cls(ONSET[onset], vowel, CODA[tail])

    def join(self):
        return chr(
            0xAC00
            + (ONSET.index(self.initial) * 21 + self.vowel) * 28
            + CODA.index(self.final)
        )


def link(a, b):
    first = a.final
    second = b.initial
    if first == " ":
        return
    if second == "ㅇ" and first != "ㅇ":
        # Liaison, including the two halves of a final consonant cluster.
        a.final, tail = DOUBLE.get(first, " " + first)
        if tail == "ㅎ":
            b.initial, a.final = a.final if a.final != " " else "ㅇ", " "
        elif tail in "ㄷㅌ" and b.vowel == 20:
            b.initial = "ㅈ" if tail == "ㄷ" else "ㅊ"
        else:
            b.initial = "ㅆ" if first in "ㄳㄽㅄ" else tail
        return
    if first in "ㅎㄶㅀ" and second in "ㄱㄷㅈㅅ":
        a.final = DOUBLE.get(first, " ")[0]
        b.initial = ASPIRATE.get(second, "ㅆ")
        return
    a.final = NEUTRAL[first]
    if second == "ㅎ" and a.final in ASPIRATE:
        b.initial = (
            "ㅊ"
            if first in "ㅈㅊ" or (first == "ㄷ" and b.vowel == 20)
            else ASPIRATE[a.final]
        )
        a.final = DOUBLE.get(first, " ")[0]
    elif a.final + second in ("ㄴㄹ", "ㄹㄴ"):
        a.final = b.initial = "ㄹ"
    elif second in "ㄴㅁㄹ":
        if second == "ㄹ" and a.final != "ㄹ":
            b.initial = "ㄴ"
        a.final = NASAL.get(a.final, a.final)
    elif a.final in NASAL and second in HARD:
        b.initial = HARD[second]


def pronunciation(notes):
    """Return one string per note, preserving '+' melismas and explicit overrides."""
    result = ["+"] * len(notes)
    pieces = {}
    previous = None
    for i, n in enumerate(notes):
        if n.lyric == "+":
            continue
        s = Syllable.split(n.phonetic or n.lyric)
        if not n.phonetic:
            if s.vowel == 19:
                if s.initial != "ㅇ":
                    s.vowel = 20
                elif i > 0 and not n.word:
                    s.vowel = 5
            if (
                previous is not None
                and not notes[previous].phonetic
                and notes[i - 1].end == n.at
                and not n.word
            ):
                link(pieces[previous], s)
        pieces[i] = s
        previous = i
    for index, s in pieces.items():
        result[index] = s.join()
    return result
