"""One lead, separate recorded takes and linked parts on a shared millisecond clock."""

from __future__ import annotations

from dataclasses import asdict, dataclass, replace

from studio.patches import DRUMS as KIT
from studio.patches import PATCHES
from studio.patches import RANGES as REGISTERS
from studio.render import Renderer
from studio.score import ScoreError, choice, flag, integer, obj, text

from .balance import seat_level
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
    "empty": "허밍 대기",
    "take": "별도 허밍",
    "mirror": "같은 가락",
    "reply": "응답",
    "base": "저음 받침",
    "held": "긴 음",
    "short": "짧은 음",
    "share": "구간 분담",
    "beat": "장단",
}
SYNC = ("raw", "first", "tempo", "fit", "follow")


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
    # Original zero-based section and partition count for a shared phrase.
    section: tuple[int, int] | None = None
    # Opt in per row. Unmarked sessions, including old saved projects,
    # always retain the user's stored gain and stereo position.
    auto_mix: bool = False

    @classmethod
    def parse(cls, row, index):
        raw = obj(row)
        key = choice(raw.get("patch"), INSTRUMENTS, "악기")
        role = choice(raw.get("role"), ROLES, "트랙 역할")
        if role != "empty" and (index == 0) != (role == "lead"):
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
        section = None
        if role == "share" and raw.get("section") is not None:
            part = raw["section"]
            if not isinstance(part, (list, tuple)) or len(part) != 2:
                raise ScoreError("구간 분담 위치를 확인하세요.")
            count = integer(part[1], 1, MAX_LAYERS - 1, "분담 구간 수")
            section = (integer(part[0], 0, count - 1, "분담 위치"), count)
        offset = integer(raw.get("offset", 0), -5000, 5000, "시작 이동")
        sync = choice(raw.get("sync", "raw"), SYNC, "시간 맞춤")
        if (offset and (not index or role == "empty")) or (
            role != "take" and sync != "raw"
        ):
            raise ScoreError("시간 맞춤은 별도 허밍 트랙에서만 사용할 수 있어요.")
        if role == "empty" and (
            raw.get("solo") or raw.get("mute") or raw.get("locked")
        ):
            raise ScoreError(
                "빈 트랙에는 허밍을 넣은 뒤 음소거와 고정을 사용할 수 있어요."
            )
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
            section,
            flag(raw.get("auto_mix", False)),
        )

    @property
    def label(self):
        return INSTRUMENTS[self.patch] + " · " + ROLES[self.role]

    def audible(self, solo):
        return not self.mute and self.gain > 0 and (not solo or self.solo)

    def align(self, events, main, alignment=None):
        """Leave stored takes untouched, even after repeated tempo changes."""
        own = self.score
        factor = 1
        shift = self.offset
        if self.sync not in ("raw", "follow") and own is not None:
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
            if alignment:
                at = round(alignment.at(e.start)) + shift
                end = round(alignment.at(e.end)) + shift
            else:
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
    accompany: bool = True
    blend: bool = False
    # Explicitly preserve manual time choices, including "none". Older
    # projects only stored the result, so never infer intent from it.
    auto_rhythm: bool = False

    def balanced(self):
        return replace(
            self,
            layers=tuple(seat_level(p, self.blend) for p in self.layers),
        )

    @property
    def lead(self):
        return self.layers[0].score

    @property
    def reference(self):
        # Recording can start on any row, even a drum. Keep its slot number
        # and use its clock for export until a real melody arrives on row 1.
        return next((layer.score for layer in self.layers if layer.score), None)

    def enabled(self, layer):
        return layer.role != "empty" and (self.accompany or layer.score is not None)

    @property
    def audible(self):
        solo = any(self.enabled(p) and p.solo and not p.mute for p in self.layers)
        return [
            i for i, p in enumerate(self.layers) if self.enabled(p) and p.audible(solo)
        ]

    def partition(self):
        """Keep each player's existing slice when a neighbour is replaced.

        Repartition only when assigning a new shared role (including older
        projects with no section metadata). Removing a player leaves a gap.
        """
        shared = [p for p in self.layers if p.role == "share"]
        if all(p.section is not None for p in shared):
            return self
        parts = iter((i, len(shared)) for i in range(len(shared)))
        layers = tuple(
            replace(p, section=next(parts)) if p.role == "share" else p
            for p in self.layers
        )
        return replace(self, layers=layers)

    def data(self):
        raw = asdict(self)
        raw["layers"] = list(raw["layers"])
        for layer in raw["layers"]:
            if layer["section"] is None:
                del layer["section"]
            else:
                layer["section"] = list(layer["section"])
        return raw

    @classmethod
    def parse(cls, value):
        raw = obj(value)
        if raw.get("version") != VERSION:
            raise ScoreError("소리이음 합주 프로젝트를 선택해 주세요.")
        rows = raw.get("layers")
        if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_LAYERS:
            raise ScoreError(f"합주 트랙은 1~{MAX_LAYERS}개까지 사용할 수 있어요.")
        layers = tuple(Layer.parse(row, i) for i, row in enumerate(rows))
        if not layers[0].score and any(
            p.role not in ("empty", "take") or p.sync not in ("raw", "follow")
            for p in layers
        ):
            raise ScoreError(
                "주선율을 먼저 넣어야 반주와 시간 맞춤을 사용할 수 있어요."
            )
        return cls(
            text(raw.get("title", "나의 합주"), 64, "합주 제목") or "나의 합주",
            layers,
            integer(raw.get("space", 24), 0, 100, "울림"),
            flag(raw.get("foreground", True)),
            accompany=flag(raw.get("accompany", True)),
            blend=flag(raw.get("blend", False)),
            auto_rhythm=flag(raw.get("auto_rhythm", False)),
        )

    @classmethod
    def from_score(cls, score, *, blend=False):
        return cls(
            score.title,
            (Layer(score.instrument, "lead", score, gain=96, auto_mix=blend),),
            score.space,
            blend=blend,
            auto_rhythm=blend and score.rhythm == "none",
        )
