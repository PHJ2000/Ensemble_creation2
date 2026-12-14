"""Portable studio projects. All note positions are integer sixteenths."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import asdict, dataclass, field, replace

from .patches import DRUMS, KOREAN, PATCHES, RANGES

VERSION = "sorieum-studio-1"
SR = 44100
MAX_BARS = 48
MAX_SECONDS = 168
MAX_NOTES = 512
CHANNELS = {
    "lead": "주선율",
    "harmony": "화음",
    "strings": "바이올린 · 비올라",
    "bass": "첼로 · 베이스",
    "winds": "목관",
    "brass": "금관",
    "piano": "피아노",
    "harp": "하프 · 글로켄",
    "drums": "타악",
    "gugak": "국악기",
}
LEADS = ("singer", "violin", "flute", "oboe", "cello", "piano", "horn", *KOREAN)
STYLES = ("film", "chamber", "motion")
SECTIONS = {
    "intro": "전주",
    "verse": "절",
    "lift": "프리코러스",
    "chorus": "후렴",
    "break": "간주",
    "bridge": "브리지",
    "outro": "마무리",
}
KEYS = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")
SCALES = ((0, 2, 4, 5, 7, 9, 11), (0, 2, 3, 5, 7, 8, 10))
CHORDS = {
    "": (0, 4, 7),
    "m": (0, 3, 7),
    "dim": (0, 3, 6),
    "aug": (0, 4, 8),
    "sus2": (0, 2, 7),
    "sus4": (0, 5, 7),
    "7": (0, 4, 7, 10),
    "maj7": (0, 4, 7, 11),
    "m7": (0, 3, 7, 10),
    "m7b5": (0, 3, 6, 10),
    "6": (0, 4, 7, 9),
    "m6": (0, 3, 7, 9),
    "add9": (0, 4, 7, 14),
    "madd9": (0, 3, 7, 14),
    "9": (0, 4, 7, 10, 14),
    "maj9": (0, 4, 7, 11, 14),
    "m9": (0, 3, 7, 10, 14),
}
HANGUL = re.compile("[가-힣]")


class ScoreError(ValueError):
    """A user-correctable error, safe to show inside the editor."""


def integer(value, low, high, label):
    if type(value) is not int or not low <= value <= high:
        raise ScoreError(f"{label} 범위는 {low}~{high} 사이의 정수예요.")
    return value


def flag(value):
    if type(value) is not bool:
        raise ScoreError("켜기와 끄기 설정을 확인해 주세요.")
    return value


def choice(value, allowed, label):
    if not isinstance(value, str) or value not in allowed:
        raise ScoreError(f"{label} 설정을 확인해 주세요.")
    return value


def text(value, size, label):
    if not isinstance(value, str) or len(value) > size * 3:
        raise ScoreError(f"{label} 길이는 {size}자까지 가능해요.")
    value = unicodedata.normalize("NFC", value).strip()
    if len(value) > size or any(unicodedata.category(c)[0] == "C" for c in value):
        raise ScoreError(f"{label}의 길이나 특수 문자를 확인해 주세요.")
    return value


def obj(value):
    if not isinstance(value, dict):
        raise ScoreError("프로젝트 항목을 읽을 수 없어요.")
    return value


def pc(name):
    return (KEYS.index(name[0]) + {"": 0, "b": -1, "#": 1}[name[1:]]) % 12


@dataclass(frozen=True)
class Chord:
    root: int
    quality: str
    bass: int

    @property
    def tones(self):
        return tuple((self.root + d) % 12 for d in CHORDS[self.quality])

    def name(self, transpose=0):
        base = KEYS[(self.root + transpose) % 12] + self.quality
        return (
            base
            if self.bass == self.root
            else base + "/" + KEYS[(self.bass + transpose) % 12]
        )

    @classmethod
    def parse(cls, name):
        name = text(name, 16, "코드").replace("♭", "b").replace("♯", "#")
        match = re.fullmatch(r"([A-G][#b]?)([^/]*)(?:/([A-G][#b]?))?", name)
        if not match or match[2] not in CHORDS:
            raise ScoreError(
                "지원하지 않는 코드예요. C, Am7, G/B, Dsus4처럼 입력해 주세요."
            )
        return cls(pc(match[1]), match[2], pc(match[3] or match[1]))


@dataclass(frozen=True)
class PartNote:
    """Bar-relative orchestral note, independent of the vocal lyrics."""

    at: int
    length: int
    pitch: int
    velocity: int

    @classmethod
    def parse(cls, raw, name, width):
        obj(raw)
        lo, hi = RANGES[name]
        n = cls(
            integer(raw.get("at"), 0, width - 1, "마디 안 위치"),
            integer(raw.get("length"), 1, width, "음표 길이"),
            integer(raw.get("pitch"), lo, hi, PATCHES[name][1] + " 음역"),
            integer(raw.get("velocity"), 1, 127, "세기"),
        )
        if n.at + n.length > width:
            raise ScoreError("반주 음표는 마디 끝까지만 늘릴 수 있어요.")
        return n

    def transpose(self, name, delta):
        if name in DRUMS:
            return self
        pitch = self.pitch + delta
        lo, hi = RANGES[name]
        if pitch < lo or pitch > hi:
            raise ScoreError(
                f"{PATCHES[name][1]}의 음역을 벗어나요. 이조 간격을 줄여 주세요."
            )
        return replace(self, pitch=pitch)


def parse_parts(raw, width):
    result = {}
    for name, items in obj(raw).items():
        choice(name, RANGES, "반주 악기")
        if not isinstance(items, (list, tuple)) or len(items) > 64:
            raise ScoreError("한 마디에 악기별로 최대 64음을 넣을 수 있어요.")
        line = sorted(
            (PartNote.parse(obj(n), name, width) for n in items),
            key=lambda n: (n.at, n.pitch),
        )
        ends = {}
        for n in line:
            if ends.get(n.pitch, 0) > n.at:
                raise ScoreError("같은 악기에서 같은 높이의 음표가 겹쳐요.")
            ends[n.pitch] = n.at + n.length
        result[name] = tuple(line)
    return result


@dataclass(frozen=True)
class Bar:
    chord: str
    section: str
    energy: int
    parts: dict[str, tuple[PartNote, ...]] = field(default_factory=dict)

    def transpose(self, delta):
        return replace(
            self,
            chord=Chord.parse(self.chord).name(delta),
            parts={
                p: tuple(n.transpose(p, delta) for n in ns)
                for p, ns in self.parts.items()
            },
        )

    @classmethod
    def parse(cls, raw, width):
        return cls(
            Chord.parse(raw.get("chord")).name(),
            choice(raw.get("section"), SECTIONS, "곡 구성"),
            integer(raw.get("energy", 70), 10, 100, "마디 강도"),
            parse_parts(raw.get("parts", {}), width),
        )


@dataclass(frozen=True)
class Note:
    at: int
    length: int
    pitch: int
    velocity: int = 86
    lyric: str = "라"
    word: bool = False
    phonetic: str = ""
    vibrato: int = 25
    slide: int = 0
    curve: tuple[int, ...] = ()

    @property
    def end(self):
        return self.at + self.length

    @classmethod
    def parse(cls, raw, end, bar):
        curve = raw.get("curve", [])
        if not isinstance(curve, (list, tuple)) or len(curve) > 192:
            raise ScoreError("허밍 음정 곡선을 확인해 주세요.")
        lyric = text(raw.get("lyric", "라"), 1, "가사")
        phonetic = text(raw.get("phonetic", ""), 1, "발음")
        if (not HANGUL.fullmatch(lyric) and lyric != "+") or (
            phonetic and (not HANGUL.fullmatch(phonetic) or lyric == "+")
        ):
            raise ScoreError(
                "음표 하나에는 한글 한 글자나 앞 음을 잇는 +를 넣어 주세요."
            )
        return cls(
            integer(raw.get("at"), 0, end - 1, "음표 위치"),
            integer(raw.get("length"), 1, bar, "음표 길이"),
            integer(raw.get("pitch"), 36, 88, "음높이"),
            integer(raw.get("velocity", 86), 1, 127, "음표 세기"),
            lyric,
            flag(raw.get("word", False)),
            phonetic,
            integer(raw.get("vibrato", 25), 0, 100, "비브라토"),
            integer(raw.get("slide", 0), -100, 100, "음 시작 굴림"),
            tuple(integer(c, -200, 200, "허밍 음정") for c in curve),
        )


@dataclass(frozen=True)
class Level:
    level: int = 100
    pan: int = 0
    mute: bool = False
    solo: bool = False

    @classmethod
    def parse(cls, raw):
        return cls(
            integer(raw.get("level", 100), 0, 150, "트랙 음량"),
            integer(raw.get("pan", 0), -100, 100, "좌우 위치"),
            flag(raw.get("mute", False)),
            flag(raw.get("solo", False)),
        )


def levels(raw):
    obj(raw)
    return {name: Level.parse(obj(raw.get(name, {}))) for name in CHANNELS}


def settings(raw):
    obj(raw)
    return {
        "title": text(raw.get("title", ""), 80, "제목") or "제목 없는 곡",
        "key": integer(raw.get("key", 0), 0, 11, "으뜸음"),
        "minor": flag(raw.get("minor", False)),
        "tempo": integer(raw.get("tempo", 100), 52, 192, "빠르기"),
        "meter": integer(raw.get("meter", 4), 3, 4, "박자"),
        "style": choice(raw.get("style", "film"), STYLES, "편곡"),
        "lead": choice(raw.get("lead", "singer"), LEADS, "주선율 악기"),
        "seed": integer(raw.get("seed", 0), 0, 999999, "변주 번호"),
        "harmony": flag(raw.get("harmony", True)),
        "space": integer(raw.get("space", 45), 0, 100, "잔향"),
        "mix": levels(raw.get("mix", {})),
    }


@dataclass(frozen=True)
class Song:
    title: str
    key: int
    minor: bool
    tempo: int
    meter: int
    style: str
    lead: str
    seed: int
    harmony: bool
    space: int
    mix: dict[str, Level]
    bars: tuple[Bar, ...]
    notes: tuple[Note, ...]

    @property
    def step(self):
        return 15 / self.tempo

    @property
    def width(self):
        return self.meter * 4

    @property
    def end(self):
        return len(self.bars) * self.width

    @property
    def scale(self):
        return tuple((self.key + d) % 12 for d in SCALES[self.minor])

    def data(self):
        return {"version": VERSION, **asdict(self)}

    def check(self, ready=False):
        if not 1 <= len(self.bars) <= MAX_BARS:
            raise ScoreError(f"한 곡은 {MAX_BARS}마디까지 만들 수 있어요.")
        if self.end * self.step > MAX_SECONDS:
            raise ScoreError(
                f"최대 {MAX_SECONDS}초를 넘었어요. 마디를 줄이거나 BPM을 높여 주세요."
            )
        if len(self.notes) > MAX_NOTES:
            raise ScoreError(f"음표는 {MAX_NOTES}개까지 넣을 수 있어요.")
        if sum(len(items) for b in self.bars for items in b.parts.values()) > 2048:
            raise ScoreError(
                "직접 편집한 반주 음표는 한 곡에 최대 2,048개까지 담을 수 있어요."
            )
        prev_end = 0
        if ready and not self.notes:
            raise ScoreError("연주할 음표를 하나 이상 그려 주세요.")
        for i, n in enumerate(self.notes):
            pos = f"{n.at // self.width + 1}마디"
            if n.at < prev_end or n.end > self.end:
                raise ScoreError(f"{pos}에서 음표가 겹치거나 곡의 끝을 넘어가요.")
            if n.lyric == "+" and (not i or prev_end != n.at):
                raise ScoreError(f"{pos}의 +는 앞 음표와 붙여 주세요.")
            if ready and self.lead == "singer":
                if not 45 <= n.pitch <= 81:
                    raise ScoreError(f"{pos}의 보컬 음역을 A2~A5 안으로 옮겨 주세요.")
                if n.length * self.step < 0.11 and n.lyric != "+":
                    raise ScoreError(
                        f"{pos}의 가사가 너무 빨라요. 음표를 늘리거나 BPM을 낮춰 주세요."
                    )
            prev_end = n.end
        return self

    @classmethod
    def parse(cls, raw, ready=False):
        if obj(raw).get("version") != VERSION:
            raise ScoreError("소리이음 스튜디오 프로젝트 파일을 선택해 주세요.")
        cfg = settings(raw)
        bars, notes = raw.get("bars"), raw.get("notes")
        if (
            not isinstance(bars, (list, tuple))
            or len(bars) > MAX_BARS
            or not isinstance(notes, (list, tuple))
            or len(notes) > MAX_NOTES
        ):
            raise ScoreError(
                f"{MAX_BARS}마디, 음표 {MAX_NOTES}개까지 불러올 수 있어요."
            )
        w = 4 * cfg["meter"]
        return cls(
            **cfg,
            bars=tuple(Bar.parse(obj(b), w) for b in bars),
            notes=tuple(
                sorted(
                    (Note.parse(obj(n), len(bars) * w, w) for n in notes),
                    key=lambda x: x.at,
                )
            ),
        ).check(ready)

    def transpose(self, semitones):
        notes = tuple(replace(n, pitch=n.pitch + semitones) for n in self.notes)
        if any(not 36 <= n.pitch <= 88 for n in notes):
            raise ScoreError("음역을 벗어났어요. 이동할 반음 수를 줄여 주세요.")
        return replace(
            self,
            key=(self.key + semitones) % 12,
            notes=notes,
            bars=tuple(b.transpose(semitones) for b in self.bars),
        )
