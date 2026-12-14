"""Original, editable scores for the three ensemble templates."""

from __future__ import annotations

from .korean import lyrics_lines
from .score import Bar, Note, ScoreError, Song, settings

# Two bars per line. Pairs are concert MIDI pitch and duration in sixteenths.
# All voices, including the two-bar introductions, are rendered locally.
DAWN = [
    ("intro", "Dadd9 A/C#", 42, "", []),
    (
        "verse",
        "Bm7 F#m7",
        49,
        "새벽 네 시 작은 역에서",
        [
            (62, 3),
            (64, 3),
            (66, 4),
            (69, 6),
            (69, 2),
            (66, 2),
            (64, 3),
            (61, 3),
            (64, 4),
        ],
    ),
    (
        "verse",
        "Gadd9 D/F#",
        55,
        "종이컵에 두 손을 녹여",
        [
            (67, 3),
            (66, 3),
            (64, 4),
            (62, 6),
            (64, 2),
            (66, 3),
            (64, 3),
            (62, 2),
            (62, 4),
        ],
    ),
    (
        "lift",
        "Em7 Bm7",
        63,
        "네가 그린 바다 한 조각",
        [
            (64, 4),
            (66, 2),
            (67, 4),
            (71, 6),
            (69, 2),
            (66, 2),
            (64, 2),
            (66, 4),
            (69, 4),
        ],
    ),
    (
        "lift",
        "Gadd9 A7",
        76,
        "주머니에 넣고서",
        [(67, 4), (66, 2), (67, 4), (71, 6), (69, 3), (67, 3), (69, 7)],
    ),
    (
        "chorus",
        "Dadd9 A/C#",
        92,
        "달려가 파란 새벽을 넘어",
        [
            (69, 3),
            (71, 3),
            (74, 6),
            (73, 2),
            (71, 2),
            (69, 3),
            (66, 3),
            (64, 2),
            (66, 2),
            (64, 4),
        ],
    ),
    (
        "chorus",
        "Bm7 F#m7",
        84,
        "창문 가득 번지는 빛",
        [(66, 4), (69, 4), (71, 3), (69, 5), (66, 3), (64, 2), (61, 3), (64, 6)],
    ),
    (
        "chorus",
        "Gadd9 D/F#",
        95,
        "달려가 우리 맘보다 먼저",
        [
            (69, 3),
            (71, 3),
            (74, 6),
            (73, 2),
            (71, 2),
            (69, 3),
            (66, 3),
            (64, 2),
            (66, 2),
            (69, 4),
        ],
    ),
    (
        "chorus",
        "Em7 A7",
        91,
        "이 기차가 멈추는 곳엔",
        [
            (71, 4),
            (69, 2),
            (67, 4),
            (64, 6),
            (64, 2),
            (66, 2),
            (67, 2),
            (69, 4),
            (73, 4),
        ],
    ),
    (
        "chorus",
        "Gadd9 Dadd9",
        85,
        "우리 둘의 여름이 와+",
        [
            (71, 4),
            (69, 2),
            (67, 4),
            (64, 6),
            (66, 3),
            (67, 2),
            (66, 3),
            (64, 2),
            (62, 6),
        ],
    ),
    ("outro", "Gadd9 D", 43, "", []),
]
UMBRELLA = [
    ("intro", "Em9 Bm7", 38, "", []),
    (
        "verse",
        "Em7 G/D",
        44,
        "비가 내리는 골목",
        [(64, 4), (67, 2), (69, 2), (71, 4), (69, 3), (67, 3), (62, 4)],
    ),
    (
        "verse",
        "Cmaj7 B7",
        50,
        "우산 하나와 둘",
        [(64, 3), (67, 5), (69, 2), (67, 2), (66, 4), (63, 6)],
    ),
    (
        "lift",
        "Am7 Em/G",
        58,
        "한쪽 어깨가 젖어",
        [(64, 4), (69, 4), (71, 2), (72, 2), (71, 4), (69, 2), (67, 4)],
    ),
    (
        "chorus",
        "Cmaj7 G/B",
        72,
        "그저 웃었지 우리",
        [(67, 2), (69, 2), (72, 4), (71, 2), (69, 2), (67, 4), (62, 6)],
    ),
    (
        "chorus",
        "Am7 B7",
        66,
        "어느 여름 저녁",
        [(64, 4), (69, 4), (72, 4), (71, 3), (69, 3), (66, 4)],
    ),
    (
        "chorus",
        "Cmaj7 Em",
        57,
        "그날처럼 비가 와",
        [(67, 2), (69, 2), (72, 4), (71, 4), (67, 2), (66, 2), (64, 8)],
    ),
    ("outro", "Am7 Em9", 38, "", []),
]
CURRENT = [
    ("intro", "Dmadd9 Bb", 58, "", []),
    (
        "verse",
        "Dm C",
        67,
        None,
        [
            (62, 3),
            (65, 3),
            (69, 4),
            (67, 2),
            (65, 4),
            (64, 3),
            (67, 3),
            (72, 4),
            (70, 2),
            (67, 3),
        ],
    ),
    (
        "verse",
        "Bb F/A",
        66,
        None,
        [
            (65, 3),
            (67, 3),
            (70, 4),
            (69, 2),
            (67, 4),
            (65, 4),
            (64, 2),
            (65, 2),
            (69, 6),
        ],
    ),
    (
        "lift",
        "Gm Dm/F",
        76,
        None,
        [
            (67, 4),
            (70, 2),
            (74, 4),
            (72, 2),
            (70, 4),
            (69, 4),
            (74, 4),
            (72, 2),
            (69, 4),
        ],
    ),
    (
        "lift",
        "Bb A7",
        82,
        None,
        [
            (70, 2),
            (69, 2),
            (67, 2),
            (65, 2),
            (67, 4),
            (70, 4),
            (69, 3),
            (73, 3),
            (76, 4),
            (73, 4),
        ],
    ),
    (
        "chorus",
        "Dm Bb",
        97,
        None,
        [
            (74, 6),
            (69, 2),
            (74, 3),
            (76, 3),
            (77, 2),
            (77, 4),
            (76, 2),
            (74, 4),
            (72, 2),
            (70, 3),
        ],
    ),
    (
        "chorus",
        "F C",
        92,
        None,
        [
            (69, 4),
            (72, 4),
            (77, 4),
            (76, 2),
            (74, 2),
            (72, 6),
            (67, 2),
            (72, 4),
            (76, 2),
        ],
    ),
    ("break", "Gm A7", 69, "", []),
    (
        "bridge",
        "Bb F/A",
        68,
        None,
        [(70, 6), (72, 2), (74, 6), (69, 2), (69, 6), (65, 4), (64, 2), (65, 4)],
    ),
    (
        "lift",
        "Gm A7",
        80,
        None,
        [
            (67, 3),
            (69, 3),
            (70, 2),
            (74, 6),
            (72, 2),
            (73, 4),
            (69, 2),
            (73, 2),
            (76, 4),
            (79, 2),
        ],
    ),
    (
        "chorus",
        "Dm Bb",
        100,
        None,
        [
            (74, 6),
            (69, 2),
            (74, 3),
            (76, 3),
            (77, 2),
            (77, 4),
            (79, 2),
            (81, 3),
            (79, 3),
            (77, 4),
        ],
    ),
    (
        "chorus",
        "Gm A7",
        96,
        None,
        [
            (79, 4),
            (77, 2),
            (74, 4),
            (70, 2),
            (67, 4),
            (69, 4),
            (73, 4),
            (76, 4),
            (73, 2),
        ],
    ),
    (
        "chorus",
        "Bb Dm",
        91,
        None,
        [(74, 4), (72, 2), (70, 4), (69, 2), (65, 4), (62, 4), (69, 4), (74, 8)],
    ),
    ("outro", "Gm Dmadd9", 58, "", []),
]
SCORES = {
    "dawn": (
        {"title": "파란 새벽", "key": 2, "tempo": 106, "style": "film", "space": 48},
        DAWN,
    ),
    "umbrella": (
        {
            "title": "골목의 우산",
            "key": 4,
            "minor": True,
            "tempo": 82,
            "meter": 3,
            "style": "chamber",
            "harmony": False,
            "space": 39,
        },
        UMBRELLA,
    ),
    "current": (
        {
            "title": "해류 지도",
            "key": 2,
            "minor": True,
            "tempo": 144,
            "style": "motion",
            "lead": "violin",
            "space": 55,
        },
        CURRENT,
    ),
}


def example(name):
    if name == "empty":
        return Song(
            **settings({}),
            bars=tuple(Bar(c, "verse", 60) for c in ("C", "G", "Am", "F")),
            notes=(),
        )
    if name not in SCORES:
        raise ScoreError("예제 곡을 찾지 못했어요.")
    cfg, rows = SCORES[name]
    config = settings(cfg)
    bars = []
    notes = []
    for section, chords, energy, words, melody in rows:
        at = len(bars) * config["meter"] * 4
        bars.extend(Bar(c, section, energy) for c in chords.split())
        letters = (
            lyrics_lines(words)[0]
            if words
            else [("라", j == 0) for j in range(len(melody))]
        )
        for j, ((pitch, length), (letter, word)) in enumerate(
            zip(melody, letters, strict=True)
        ):
            velocity = round(55 + energy * 0.43 + (5 if at % 4 == 0 else -2))
            notes.append(
                Note(
                    at,
                    length,
                    pitch,
                    velocity,
                    letter,
                    word,
                    vibrato=46 if length >= 5 else 16,
                    slide=-24 if j == 0 else 0,
                )
            )
            at += length
    return Song(**config, bars=tuple(bars), notes=tuple(notes)).check(True)
