"""Instrument assignments, balances and concert-pitch ranges for manual parts."""

from gugak.catalog import INDEX, PROGRAM
from gugak.catalog import RANGES as KOREAN

# Logical desk, Korean label, GM program, stereo seat, starting balance.
# The lead has a separate trim so it stays in front of the ensemble.
PATCHES = {
    "singer": ("lead", "노래", 53, 0, 1.0),
    "violin": ("strings", "바이올린", 40, -0.46, 0.58),
    "violin-pizz": ("strings", "바이올린 피치카토", 45, -0.42, 0.57),
    "spiccato": ("strings", "바이올린 스피카토", 48, -0.34, 0.56),
    "viola": ("strings", "비올라", 41, -0.12, 0.55),
    "viola-pizz": ("strings", "비올라 피치카토", 45, -0.12, 0.65),
    "cello": ("bass", "첼로", 42, 0.29, 0.71),
    "cello-pizz": ("bass", "첼로 피치카토", 45, 0.3, 0.89),
    "contrabass": ("bass", "콘트라베이스", 43, 0.07, 0.86),
    "flute": ("winds", "플루트", 73, -0.23, 0.48),
    "oboe": ("winds", "오보에", 68, 0.24, 0.53),
    "clarinet": ("winds", "클라리넷", 71, -0.18, 0.54),
    "bassoon": ("winds", "바순", 70, 0.16, 0.58),
    "horn": ("brass", "호른", 60, -0.22, 0.61),
    "trumpet": ("brass", "트럼펫", 56, 0.37, 0.47),
    "piano": ("piano", "피아노", 0, -0.11, 0.75),
    "harp": ("harp", "하프", 46, 0.38, 0.74),
    "glock": ("harp", "글로켄슈필", 10, 0.24, 0.39),
    "timpani": ("drums", "팀파니", 47, -0.05, 0.94),
    "snare": ("drums", "작은북", None, 0.21, 0.46),
    "kick": ("drums", "큰북", None, 0, 1.15),
    "crash": ("drums", "심벌", None, 0.25, 0.41),
    "swell": ("drums", "서스펜디드 심벌", None, 0.18, 0.41),
}
# Pitched percussion is kept separate from GM channel 10.
DRUMS = {"snare": 38, "kick": 36, "crash": 49, "swell": 55}


# A few semitones of transposition around the sampled range are allowed.
RANGES = {
    "violin": (55, 90),
    "violin-pizz": (55, 90),
    "spiccato": (55, 90),
    "viola": (48, 86),
    "viola-pizz": (48, 86),
    "cello": (36, 79),
    "cello-pizz": (36, 79),
    "contrabass": (28, 61),
    "flute": (60, 96),
    "oboe": (58, 89),
    "clarinet": (50, 89),
    "bassoon": (34, 75),
    "horn": (33, 78),
    "trumpet": (53, 84),
    "piano": (24, 103),
    "harp": (28, 101),
    "glock": (79, 104),
    "timpani": (36, 60),
    **{k: (n, n) for k, n in DRUMS.items()},
}


for code, bounds in KOREAN.items():
    PATCHES[code] = ("gugak", INDEX[code]["name"], PROGRAM[code], 0.22, 0.85)
    RANGES[code] = bounds
