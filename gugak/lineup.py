"""Assign the available parts to an explicit instrument selection."""

from __future__ import annotations

from itertools import pairwise

from studio.patches import RANGES as REGISTERS
from studio.score import ScoreError, choice

from .band import INSTRUMENTS, MAX_LAYERS, PERCUSSION, Layer, options
from .catalog import INDEX, PLUCKED

SHORT = PLUCKED | {
    "violin-pizz",
    "viola-pizz",
    "cello-pizz",
    "spiccato",
    "harp",
    "piano",
    "glock",
    "timpani",
}
# Route existing rhythm tracks to their installed counterparts.
SOURCES = {"snare": "janggu", "kick": "jwago", "crash": "kkwaenggwari", "swell": "jing"}


def excerpts(lead, count):
    """Divide the performed notes at nearby rests, with no overlaps or repeats."""
    if not count:
        return iter(())
    count = min(count, len(lead))
    cuts = [0]
    for step in range(1, count):
        ideal = len(lead) * step / count
        # Prefer a breath near the split point. Reserve at least one note
        # for every remaining player whenever the supplied take allows it.
        radius = max(1, round(0.4 * len(lead) / count))
        left = max(cuts[-1] + 1, round(ideal) - radius)
        right = min(len(lead) - (count - step), round(ideal) + radius)
        cuts.append(
            max(
                range(left, right + 1),
                key=lambda i: (
                    lead[i].start - lead[i - 1].end,
                    -abs(i - ideal),
                ),
            )
        )
    cuts.append(len(lead))
    return (lead[i:j] for i, j in pairwise(cuts))


def assign(keys, keep, sources):
    """Keep user takes intact. Rank by register and attack, not selection order."""
    if not isinstance(keys, list) or not 1 <= len(keys) <= MAX_LAYERS - len(keep):
        raise ScoreError("현재 편성에 맞게 추가할 악기 수를 확인해 주세요.")
    for key in keys:
        choice(key, INSTRUMENTS, "편성 악기")
    if len(set(keys)) != len(keys):
        raise ScoreError("같은 악기는 편성 후 트랙 복제로 추가하세요.")
    if any(k not in INDEX for k in keys) and not options()["orchestra"]:
        raise ScoreError("관현악 음원을 설치하거나 국악기를 골라 주세요.")
    pitched = set(keys) - PERCUSSION
    existing = {p.role for p in keep}
    lead = keep[0].patch
    picked = {}

    def take(role, priority):
        if pitched and role not in existing and sources[role]:
            instrument = min(pitched, key=lambda k: (priority(k), k))
            pitched.remove(instrument)
            picked[instrument] = role

    if len(pitched) > 1 or any(REGISTERS[k][0] <= 47 for k in pitched):
        take("base", lambda k: (sum(REGISTERS[k]), REGISTERS[k][0]))
    take("reply", lambda k: (k == lead, (k in SHORT) == (lead in SHORT)))
    take("held", lambda k: (k in SHORT, k == lead))
    take("short", lambda k: (k not in SHORT, k == lead))
    additions = []
    for i, key in enumerate(keys):
        role = picked.get(key, "share")
        if key in PERCUSSION:
            # Without a matching rhythm, use attacks from the recording.
            role = (
                "beat"
                if sources[SOURCES.get(key, key)]
                else ("short" if sources["short"] else "held")
            )
        gain = {
            "reply": 55,
            "base": 53,
            "held": 33,
            "short": 37,
            "beat": 38,
            "share": 34,
        }[role]
        pan = (1 if i % 2 else -1) * (17 + (i // 2) * 8)
        additions.append(Layer(key, role, gain=gain, pan=pan))
    return additions
