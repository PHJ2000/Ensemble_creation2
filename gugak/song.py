"""Join independent humming scores without retaining any singer audio."""

from __future__ import annotations

import json
from dataclasses import dataclass

import numpy as np

from studio.dsp import protect
from studio.score import SR, ScoreError, integer, obj, text

from .arrange import arrange
from .catalog import attribution
from .export import audio, timeline_midi
from .play import TAIL, perform
from .score import Score

VERSION = "sorieum-song-1"
MAX_PARTS = 8
MAX_DURATION = 180_000
MAX_NOTES = 1_200
FORMATS = ("project", "wav", "flac", "mp3", "mid")


@dataclass(frozen=True)
class Section:
    score: Score
    gap: int = 0

    @classmethod
    def parse(cls, value):
        raw = obj(value)
        score = obj(raw.get("score"))
        if "audio" in score:
            raise ScoreError("전체 곡에는 허밍 원음을 넣지 않습니다.")
        return cls(
            Score.parse(score), integer(raw.get("gap", 0), 0, 4000, "구절 사이 쉼")
        )


@dataclass(frozen=True)
class Song:
    title: str
    sections: tuple[Section, ...]

    @property
    def duration(self):
        return (
            sum(s.score.duration + s.gap for s in self.sections) - self.sections[-1].gap
        )

    @classmethod
    def parse(cls, value):
        raw = obj(value)
        if raw.get("version") != VERSION:
            raise ScoreError("소리이음 전체 곡 파일를 선택해 주세요.")
        parts = raw.get("sections")
        if not isinstance(parts, list) or not 1 <= len(parts) <= MAX_PARTS:
            raise ScoreError(f"구절은 1~{MAX_PARTS}개로 구성해 주세요.")
        sections = []
        for i, part in enumerate(parts, 1):
            try:
                sections.append(Section.parse(part))
            except ScoreError as exc:
                raise ScoreError(f"{i}번째 구절 · {exc}") from exc
        title = text(raw.get("title", ""), 64, "곡 제목") or "나의 곡"
        song = cls(title, tuple(sections))
        if song.duration > MAX_DURATION:
            raise ScoreError("구절 사이의 쉼을 포함해 3분까지 이을 수 있어요.")
        if sum(len(s.score.notes) for s in sections) > MAX_NOTES:
            raise ScoreError(f"전체 곡의 음표를 {MAX_NOTES:,}개 이하로 줄여 주세요.")
        return song

    def data(self):
        return {
            "version": VERSION,
            "title": self.title,
            "sections": [
                {"score": part.score.data(), "gap": part.gap} for part in self.sections
            ],
        }

    def describe(self):
        events = (e for part in self.sections for e in arrange(part.score))
        return {
            "song": self.data(),
            "credit": attribution(events, True),
            "duration": self.duration,
        }

    def render(self):
        """Overlap natural releases with the next section, never its downbeat."""
        result = np.zeros(
            (round(SR * (self.duration + TAIL) / 1000), 2), dtype=np.float32
        )
        events = []
        start = 0
        for i, part in enumerate(self.sections, 1):
            take = perform(part.score)
            try:
                mix = take.mix()
            except ScoreError as exc:
                raise ScoreError(f"{i}번째 구절 · {exc}") from exc
            at = round(SR * start / 1000)
            end = min(len(result), at + len(mix))
            result[at:end] += mix[: end - at]
            events.extend(take.events)
            start += part.score.duration + part.gap
            del take, mix
        if np.max(np.abs(result)) > 0.98:
            protect(result)
        return result, events

    def export(self, kind):
        if kind not in FORMATS:
            raise ScoreError(
                "전체 곡은 프로젝트, WAV, FLAC, MP3, MIDI로 저장할 수 있어요."
            )
        if kind == "project":
            return (
                json.dumps(self.data(), ensure_ascii=False, separators=(",", ":"))
                + "\n"
            ).encode()
        if kind == "mid":
            parts = [(part.score, part.gap) for part in self.sections]
            return timeline_midi(self.title, parts, markers=True)
        stereo, events = self.render()
        return audio(stereo, self, events, kind)
