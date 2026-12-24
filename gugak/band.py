"""One lead, separate recorded takes and linked parts on a shared millisecond clock."""

from __future__ import annotations

from dataclasses import asdict, dataclass, replace

from studio.patches import DRUMS as KIT
from studio.patches import PATCHES
from studio.patches import RANGES as REGISTERS
from studio.render import Renderer
from studio.score import ScoreError, choice, flag, integer, obj, text

from .catalog import INDEX
from .score import DRUMS, Score

VERSION = "sorieum-band-1"
MAX_LAYERS = 12
MAX_SPAN = 35_000
PITCHED = tuple(k for k in REGISTERS if k not in KIT)
PERCUSSION = DRUMS | KIT.keys()
INSTRUMENTS = {
    **{k: v["name"] for k, v in INDEX.items()},
    **{k: v[1] for k, v in PATCHES.items() if k != "singer" and k not in INDEX},
}
ROLES = {
    "lead": "주선율",
    "take": "별도 허밍",
    "mirror": "같은 가락",
    "reply": "응답",
    "base": "저음 받침",
    "held": "긴 음",
    "short": "짧은 음",
    "share": "구간 분담",
    "beat": "장단",
}
SYNC = ("raw", "first", "tempo", "fit")


def bus(index):
    return f"t{index}" if index else "lead"


def options():
    available = Renderer().status()["orchestra"]
    return {
        "limit": MAX_LAYERS,
        "roles": ROLES,
        "orchestra": available,
        "instruments": {
            key: {
                "name": label,
                "drum": key in PERCUSSION,
                "group": "국악" if key in INDEX else "관현악",
                "ready": key in INDEX or available,
                "range": list(REGISTERS[key]) if key in PITCHED else None,
            }
            for key, label in INSTRUMENTS.items()
        },
    }


@dataclass(frozen=True)
class Layer:
    patch: str
    role: str
    score: Score | None = None
    gain: int = 68
    pan: int = 0
    mute: bool = False
    solo: bool = False
    locked: bool = False
    offset: int = 0
    sync: str = "raw"

    @classmethod
    def parse(cls, row, index):
        raw = obj(row)
        key = choice(raw.get("patch"), INSTRUMENTS, "악기")
        role = choice(raw.get("role"), ROLES, "트랙 역할")
        if (index == 0) != (role == "lead"):
            raise ScoreError("첫 트랙만 주선율로 지정하세요.")
        if key in PERCUSSION and not index:
            raise ScoreError("주선율에는 음높이가 있는 악기를 골라 주세요.")
        if role == "beat" and key not in PERCUSSION:
            raise ScoreError("장단에는 타악기를 골라 주세요.")
        score = raw.get("score")
        if role in ("lead", "take"):
            score = Score.parse(score)
        elif score is not None:
            raise ScoreError("직접 녹음한 트랙은 별도 허밍으로 보관하세요.")
        offset = integer(raw.get("offset", 0), -5000, 5000, "시작 이동")
        sync = choice(raw.get("sync", "raw"), SYNC, "시간 맞춤")
        if (not index and offset) or (role != "take" and sync != "raw"):
            raise ScoreError("시간 맞춤은 별도 허밍 트랙에서만 사용할 수 있어요.")
        return cls(
            key,
            role,
            score,
            integer(raw.get("gain", 95 if not index else 68), 0, 120, "트랙 음량"),
            integer(raw.get("pan", 0), -100, 100, "좌우 위치"),
            flag(raw.get("mute", False)),
            flag(raw.get("solo", False)),
            flag(raw.get("locked", False)),
            offset,
            sync,
        )

    @property
    def label(self):
        return INSTRUMENTS[self.patch] + " · " + ROLES[self.role]

    def audible(self, solo):
        return not self.mute and self.gain > 0 and (not solo or self.solo)

    def align(self, events, main):
        """Leave stored takes untouched, even after repeated tempo changes."""
        own = self.score
        factor = 1
        shift = self.offset
        if self.sync != "raw" and own is not None:
            local, reference = own.timed(), main.timed()
            first, last = local[0], local[-1]
            target, tail = reference[0], reference[-1]
            if self.sync == "tempo":
                factor = own.bpm / main.bpm
            elif self.sync == "fit":
                factor = (tail.start + tail.duration - target.start) / (
                    last.start + last.duration - first.start
                )
            if not 0.25 <= factor <= 4:
                raise ScoreError(
                    "두 허밍의 길이나 빠르기 차이가 커요. 첫 음 맞춤을 사용해 주세요."
                )
            shift += target.start - first.start * factor
        result = []
        for e in events:
            at = round(e.start * factor + shift)
            end = round(e.end * factor + shift)
            # Trim the portion crossing the left boundary. Drum attacks
            # starting before the project are already over, so skip those.
            if at < 0 and (self.patch in PERCUSSION or end <= 0):
                continue
            at = max(0, at)
            duration = max(1, end - at)
            if at >= MAX_SPAN or (
                at + duration > MAX_SPAN and self.patch not in PERCUSSION
            ):
                raise ScoreError(
                    "트랙이 35초를 넘어요. 시작 이동이나 시간 맞춤을 줄여 주세요."
                )
            result.append(replace(e, start=at, duration=duration))
        if events and not result:
            raise ScoreError("시작 이동으로 트랙 전체가 잘려요. 이동 값을 늘려 주세요.")
        return result


@dataclass(frozen=True)
class Band:
    title: str
    layers: tuple[Layer, ...]
    space: int = 24
    foreground: bool = True
    version: str = VERSION

    @property
    def lead(self):
        return self.layers[0].score

    @property
    def audible(self):
        solo = any(p.solo and not p.mute for p in self.layers)
        return [i for i, p in enumerate(self.layers) if p.audible(solo)]

    def data(self):
        raw = asdict(self)
        raw["layers"] = list(raw["layers"])
        return raw

    @classmethod
    def parse(cls, value):
        raw = obj(value)
        if raw.get("version") != VERSION:
            raise ScoreError("소리이음 합주 프로젝트를 선택해 주세요.")
        rows = raw.get("layers")
        if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_LAYERS:
            raise ScoreError(f"합주 트랙은 1~{MAX_LAYERS}개까지 사용할 수 있어요.")
        return cls(
            text(raw.get("title", "나의 합주"), 64, "합주 제목") or "나의 합주",
            tuple(Layer.parse(row, i) for i, row in enumerate(rows)),
            integer(raw.get("space", 24), 0, 100, "울림"),
            flag(raw.get("foreground", True)),
        )

    @classmethod
    def from_score(cls, score):
        return cls(
            score.title, (Layer(score.instrument, "lead", score, gain=96),), score.space
        )
