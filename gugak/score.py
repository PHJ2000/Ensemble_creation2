"""A performance keeps the original time axis, including rests and pickups."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field, replace

from process_audio import MAX_EVENTS, MAX_SECONDS
from studio.score import ScoreError, choice, flag, integer, obj, text

from .catalog import RANGES
from .listen import Tone
from .pulse import Pulse

VERSION = "sorieum-hum-1"
DRUMS = {"janggu", "jing", "kkwaenggwari", "jwago"}
RHYTHMS = {"none": 0, "free": 0, "semachi": 3, "gutgeori": 4, "jajinmori": 4}
DEFAULT_MIX = {"lead": 95, "reply": 67, "base": 72, "drums": 74, "metal": 58, "hum": 76}
MAX_SHAPE = 1050


def tone(raw):
    item = obj(raw)
    duration = integer(item.get("duration"), 40, 30000, "음 길이")

    def points(key, lo, hi):
        values = item.get(key, [])
        if not isinstance(values, list) or len(values) > min(
            MAX_SHAPE, 4 + duration // 10
        ):
            raise ScoreError("음표의 표현 데이터를 확인해 주세요.")
        return [integer(v, lo, hi, "음표 표현") for v in values]

    return Tone(
        integer(item.get("start"), 0, 30000, "음 시작"),
        duration,
        integer(item.get("pitch"), 36, 84, "음높이"),
        integer(item.get("velocity", 86), 1, 127, "음 세기"),
        points("curve", -200, 200),
        points("levels", 0, 140),
        integer(item.get("certainty", 100), 0, 100, "선명도"),
        choice(item.get("style", "auto"), ("auto", "plain", "bend", "slide"), "주법"),
    )


@dataclass(frozen=True)
class Score:
    duration: int
    notes: list[Tone]
    bpm: int
    title: str = "나의 허밍"
    instrument: str = "gayageum"
    register: str = "auto"
    expression: int = 78
    space: int = 28
    rhythm: str = "none"
    ensemble: str = "solo"
    snap: int = 0
    beat: int = 0
    mix: dict = field(default_factory=lambda: DEFAULT_MIX.copy())
    follow: bool = False
    version: str = VERSION

    def data(self):
        return asdict(self)

    @classmethod
    def parse(cls, value):
        raw = obj(value)
        if raw.get("version") != VERSION:
            raise ScoreError("소리이음 허밍 프로젝트를 선택해 주세요.")
        duration = integer(raw.get("duration"), 300, 1000 * MAX_SECONDS, "전체 길이")
        events = raw.get("notes")
        if not isinstance(events, list) or not 1 <= len(events) <= MAX_EVENTS:
            raise ScoreError(f"선율에 1~{MAX_EVENTS}개의 음이 필요해요.")
        notes = [tone(t) for t in events]
        prev = 0
        for n in notes:
            if n.start < prev or n.start + n.duration > duration:
                raise ScoreError("겹치거나 녹음 끝을 벗어난 음이 있어요.")
            prev = n.start + n.duration
        mix = obj(raw.get("mix", {}))
        return cls(
            duration,
            notes,
            integer(raw.get("bpm"), 45, 204, "빠르기"),
            text(raw.get("title", "나의 허밍"), 64, "제목") or "나의 허밍",
            choice(raw.get("instrument", "gayageum"), RANGES, "악기"),
            choice(raw.get("register", "auto"), ("auto", "same", "up", "down"), "음역"),
            integer(raw.get("expression", 78), 0, 100, "허밍 표현"),
            integer(raw.get("space", 28), 0, 100, "울림"),
            choice(raw.get("rhythm", "none"), RHYTHMS, "장단"),
            choice(raw.get("ensemble", "solo"), ("solo", "pair", "group"), "편성"),
            integer(raw.get("snap", 0), 0, 100, "박자 보정"),
            integer(raw.get("beat", 0), -2000, 2000, "첫 박자"),
            {
                key: integer(mix.get(key, default), 0, 100, "음량")
                for key, default in DEFAULT_MIX.items()
            },
            flag(raw.get("follow", False)),
        )

    @property
    def pulse(self):
        return 60000 / self.bpm

    @property
    def anchor(self):
        return self.notes[0].start + self.beat

    def shift(self, patch=None, *, bounds=None):
        """Transpose a whole phrase, never isolated low or high notes."""
        if patch is None and self.register != "auto":
            return {"same": 0, "down": -12, "up": 12}[self.register]
        lo, hi = bounds or RANGES[patch or self.instrument]

        def cost(k):
            outside = sum(
                min(1200, n.duration) * max(0, lo - n.pitch - k, n.pitch + k - hi) ** 2
                for n in self.notes
            )
            return (
                outside / sum(min(1200, n.duration) for n in self.notes) + abs(k) * 0.32
            )

        return min((0, 12, -12, 24, -24, 36), key=cost)

    def clock(self):
        return Pulse(self, self.follow and bool(RHYTHMS[self.rhythm]))

    def timed(self, clock=None):
        if not self.snap:
            return self.notes
        result = []
        division = 3 if RHYTHMS[self.rhythm] else 2
        clock = clock or self.clock()

        def fit(t):
            closest = clock.nearest(t, division)
            return round(t + (closest - t) * self.snap * 0.01)

        # Reserve 40 ms for every later note even in a very fast run.
        left = 0
        for i, n in enumerate(self.notes):
            end = self.duration - 40 * (len(self.notes) - i - 1)
            start = min(end - 40, max(left, fit(n.start)))
            next_at = fit(self.notes[i + 1].start) if i + 1 < len(self.notes) else end
            left = max(start + 40, min(end, next_at, fit(n.start + n.duration)))
            result.append(replace(n, start=start, duration=left - start))
        return result
