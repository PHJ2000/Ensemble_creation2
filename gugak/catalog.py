"""The recorded instruments, playable ranges and their source notices."""

from __future__ import annotations

import json
from pathlib import Path

BANK = Path(__file__).with_name("bank")
INDEX = json.loads((BANK / "index.json").read_text(encoding="utf8"))

# Useful registers of these sampled patches, not limits on a live player.
RANGES = {
    "gayageum": (43, 74),
    "haegeum": (56, 79),
    "daegeum": (60, 88),
    "geomungo": (39, 67),
    "danso": (68, 89),
    "ajaeng": (44, 63),
    "piri": (57, 78),
    "yanggeum": (52, 81),
    "gayageum25": (39, 80),
}
PLUCKED = {"gayageum", "gayageum25", "geomungo", "yanggeum"}
PROGRAM = {
    "gayageum": 107,
    "gayageum25": 107,
    "geomungo": 106,
    "haegeum": 110,
    "danso": 77,
    "daegeum": 77,
    "piri": 111,
    "ajaeng": 42,
    "yanggeum": 15,
}
SOURCE = "https://www.gugak.go.kr/digitaleum/front/monotone/list.do"
LICENSE = "https://www.kogl.or.kr/info/licenseType1.do"


def attribution(events, full=False):
    return credit({e.patch for e in events}, full)


def credit(instruments, full=False):
    names = sorted(instruments)
    labels = ", ".join(INDEX[key]["name"] for key in names)
    credit = f"국립국악원 국악기 디지털 음원 · 단음 ({labels}, 2018년 개편 · 2020년 전용 누리집 공개) · 공공누리 제1유형 / KOGL Type 1 · 발췌, 음정·음량·길이 조정 및 편곡 · {SOURCE} · {LICENSE}"
    if full:
        credit += "\n" + "\n".join(
            INDEX[key]["name"] + "  " + INDEX[key]["url"] for key in names
        )
    return credit
