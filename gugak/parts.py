"""Route the existing hum arranger and independent transcriptions to named desks."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from statistics import median

from studio.patches import DRUMS as KIT
from studio.patches import RANGES as REGISTERS
from studio.samples import CREDIT, SOURCE
from studio.score import ScoreError, choice, flag

from .alignment import align_percussion, follow
from .arrange import arrange, hit
from .band import MAX_LAYERS, MAX_SPAN, PERCUSSION, Band, Layer, bus, options
from .catalog import INDEX, PLUCKED, RANGES, credit
from .lineup import SOURCES, assign, excerpts
from .pulse import Pulse, measured
from .score import DRUMS, RHYTHMS

ATTACKS = {"janggu": "deong", "jing": "jing", "kkwaenggwari": "gaeng", "jwago": "go"}


def attribution(events, full=False):
    keys = {e.patch for e in events}
    lines = []
    if keys.intersection(INDEX):
        lines.append(credit(keys.intersection(INDEX), full))
    if keys.difference(INDEX):
        lines.append(f"{CREDIT} · {SOURCE}")
    return "\n".join(lines)


def held(events):
    # Retain only attacks already present in the recording. In particular a
    # breath cannot become a sustain and a fast ornament is not duplicated.
    threshold = max(275, median(n.duration for n in events))
    chosen = [n for n in events if n.duration >= threshold]
    return chosen or [max(events, key=lambda n: n.duration)]


def source_events(score):
    guide = replace(score, ensemble="group")
    result = {"reply": [], "base": [], "mirror": [], **{k: [] for k in DRUMS}}
    for event in arrange(guide):
        role = (
            event.patch
            if event.patch in DRUMS
            else "mirror"
            if event.bus == "lead"
            else event.bus
        )
        result[role].append(event)
    result["held"] = held(result["mirror"])
    longs = {n.start for n in result["held"]}
    result["short"] = [n for n in result["mirror"] if n.start not in longs]
    return result


def revoice(events, key, score, role):
    if key in PERCUSSION:
        if key in KIT:
            return [
                replace(e, patch=key, pitch=KIT[key], curve=(), levels=())
                for e in events
            ]
        return [
            e if e.patch == key else hit(e.start, key, ATTACKS[key], e.velocity)
            for e in events
        ]
    if role == "base":
        # The arranger already placed this line in the bass register.
        shift = 0
        if key != events[0].patch:
            lo, hi = REGISTERS[key]
            shift = min(
                (0, 12, -12, 24, 36),
                key=lambda k: sum(
                    max(0, lo - e.pitch - k, e.pitch + k - hi) ** 2 for e in events
                ),
            )
    elif role == "reply":
        shift = score.shift(key, bounds=REGISTERS[key]) - score.shift(events[0].patch)
    else:
        shift = score.shift(bounds=REGISTERS[key]) - score.shift()
    return [
        replace(e, patch=key, pitch=max(0, min(127, e.pitch + shift))) for e in events
    ]


@dataclass
class Plan:
    band: Band
    parts: list
    duration: int
    alignment: dict = field(default_factory=dict)

    @classmethod
    def make(cls, band):
        source = source_events(band.lead) if band.lead else {"mirror": []}
        band = band.partition()
        shares = {}
        parts = []
        alignment = {}
        starts = [e.start for e in source["mirror"]]
        beat_clock = None
        follow_until = None
        duration = band.lead.duration if band.lead else 0
        for index, layer in enumerate(band.layers):
            score = layer.score or band.lead
            clock = None
            if not band.enabled(layer):
                parts.append([])
                continue
            if layer.role in ("lead", "mirror"):
                events = source["mirror"]
            elif layer.role == "take":
                # Keep this take's quantization / tempo map, discard all
                # accompaniment including its original percussion.
                events = [
                    e
                    for e in arrange(replace(score, ensemble="solo"))
                    if e.bus == "lead"
                ]
                if layer.sync == "follow":
                    clock = follow(events, source["mirror"], MAX_SPAN)
                    alignment[bus(index)] = clock.summary()
                if layer.sync == "raw" or (clock and not clock.source):
                    duration = max(duration, score.duration + layer.offset)
            elif layer.role == "share":
                position, count = layer.section
                if count not in shares:
                    shares[count] = list(excerpts(source["mirror"], count))
                events = (
                    shares[count][position] if position < len(shares[count]) else []
                )
            elif layer.role == "beat":
                events = source[SOURCES.get(layer.patch, layer.patch)]
                if band.blend and RHYTHMS[score.rhythm]:
                    if not score.follow and beat_clock is None:
                        beat_clock = Pulse(score, True)
                        if band.auto_rhythm and beat_clock.supported(
                            [n.start for n in score.notes]
                        ):
                            follow_until = source["mirror"][-1].end
                    events = align_percussion(
                        events, beat_clock, starts, follow_until=follow_until
                    )
            else:
                events = source[layer.role]
            if events:
                events = layer.align(
                    revoice(events, layer.patch, score, layer.role),
                    band.lead or score,
                    clock,
                )
            part = [replace(e, bus=bus(index)) for e in events]
            if part:
                duration = max(
                    duration,
                    max(
                        e.start + (1 if e.patch in PERCUSSION else e.duration)
                        for e in part
                    ),
                )
            parts.append(part)
        if duration > MAX_SPAN:
            raise ScoreError(
                "시작 위치를 조정해서 합주가 35초 안에 들어오도록 해 주세요."
            )
        return cls(band, parts, duration, alignment)

    def events(self, selected=None):
        return [
            e
            for i, part in enumerate(self.parts)
            if selected is None or i in selected
            for e in part
        ]

    def describe(self):
        return {
            "duration": self.duration,
            "alignment": self.alignment,
            "credit": attribution(self.events(), True),
            "tracks": [
                [[e.start, e.duration, e.pitch, e.velocity] for e in part]
                for part in self.parts
            ],
        }


def rank_instruments(score):
    """Rank melodic instruments for this performance, independent of its role."""
    long = sum(n.duration for n in score.notes if n.duration >= 450)
    sustained = long >= 0.48 * sum(n.duration for n in score.notes)
    bowed_or_wind = ("haegeum", "daegeum", "ajaeng", "danso", "piri")
    struck_or_plucked = ("gayageum", "yanggeum", "geomungo", "gayageum25")
    first, rest = (
        (bowed_or_wind, struck_or_plucked)
        if sustained
        else (struck_or_plucked, bowed_or_wind)
    )

    def cost(key):
        lo, hi = RANGES[key]
        shift = score.shift(key)
        center = (lo + hi) / 2
        return sum(
            min(n.duration, 800)
            * (
                4 * max(0, lo - n.pitch - shift, n.pitch + shift - hi)
                + abs(n.pitch + shift - center) * 0.07
                + abs(shift) * 0.1
            )
            for n in score.notes
        )

    return sorted(first, key=cost) + sorted(rest, key=cost)


def automatic_rhythm(score):
    """Select an existing pulse setting using the timing of this take."""
    if not measured(score):
        return "free"
    density = len(score.notes) * 1000 / score.duration
    return "jajinmori" if density > 4.5 else "gutgeori"


def follow_lead(band):
    """Replacement and promotion keep the desks but can change the pulse."""
    if not (band.auto_rhythm and band.accompany and band.lead):
        return band
    first, *others = band.layers
    rhythm = automatic_rhythm(band.lead)
    if rhythm == band.lead.rhythm:
        return band
    first = replace(first, score=replace(band.lead, rhythm=rhythm))
    return replace(band, layers=(first, *others))


def recommend(band, raw):
    """Replace only unlocked linked parts. A recorded part is always protected."""
    if not band.lead:
        raise ScoreError("1번 트랙에 주선율을 먼저 넣어 주세요.")
    band = replace(band, accompany=True)
    palette = choice(raw.get("palette", "korean"), ("korean", "mixed"), "편성")
    mixed = palette == "mixed"
    if mixed and not options()["orchestra"]:
        raise ScoreError("관현악 음원을 설치하거나 국악 편성을 선택하세요.")
    main, *others = band.layers
    score = band.lead
    key = (
        rank_instruments(score)[0]
        if flag(raw.get("chooseLead", False)) and not main.locked
        else main.patch
    )
    default = "auto" if band.auto_rhythm else score.rhythm
    if "fill" not in raw and default == "none":
        default = "auto"
    rhythm = choice(raw.get("rhythm", default), ("auto", *RHYTHMS), "장단")
    band = replace(band, auto_rhythm=rhythm == "auto")
    if band.auto_rhythm:
        rhythm = automatic_rhythm(score)
    score = replace(
        score, instrument=key if key in RANGES else score.instrument, rhythm=rhythm
    )
    if "fill" in raw and "rhythm" not in raw and not band.auto_rhythm:
        # Adding an instrument must not silently change an existing lead,
        # including a deliberately unmetered one.
        score = main.score
    layers = [replace(main, patch=key, score=score)]
    if "fill" in raw:
        # Reuse the existing instrument assignment, but keep the player's
        # chosen order. Only explicit empty destinations may be filled.
        indices = raw["fill"]
        if (
            not isinstance(indices, list)
            or not 1 <= len(indices) < len(band.layers)
            or any(
                type(i) is not int
                or not 1 <= i < len(band.layers)
                or band.layers[i].role != "empty"
                for i in indices
            )
            or len(set(indices)) != len(indices)
            or "lineup" in raw
            or key != main.patch
        ):
            raise ScoreError("반주를 넣을 빈 트랙을 확인하세요.")
        layers.extend(others)
        keep = [layer for i, layer in enumerate(layers) if i not in indices]
        patches = list(dict.fromkeys(layers[i].patch for i in indices))
        parts = assign(patches, keep, source_events(score))
        by_patch = {part.patch: part for part in parts}
        for i in indices:
            picked = by_patch[layers[i].patch]
            vacant = layers[i]
            layers[i] = replace(
                picked, gain=vacant.gain, pan=vacant.pan, auto_mix=vacant.auto_mix
            )
        return replace(band, layers=tuple(layers)).balanced()
    layers.extend(p for p in others if p.score or p.locked)
    roles = {(p.role, p.patch if p.role == "beat" else "") for p in layers}
    sources = source_events(score)
    if "lineup" in raw:
        chosen = assign(raw["lineup"], layers, sources)
        layers.extend(replace(p, auto_mix=band.blend) for p in chosen)
        return replace(band, layers=tuple(layers)).balanced()
    plucked = key in PLUCKED or key in {"harp", "piano"}
    reply = (
        ("flute" if plucked else "harp")
        if mixed
        else ("haegeum" if plucked else "gayageum")
    )
    low = "cello" if mixed else "geomungo" if key != "geomungo" else "gayageum25"
    color = "viola" if mixed else "daegeum" if key != "daegeum" else "danso"
    for role, patch, gain, pan in [
        ("reply", reply, 55, 29),
        ("base", low, 54, -23),
        ("held", color, 30, -44),
        ("beat", "janggu", 47, -12),
        ("beat", "jwago", 32, 13),
        ("beat", "jing", 30, 34),
        ("beat", "kkwaenggwari", 22, 52),
    ]:
        group = role, patch if role == "beat" else ""
        if (
            group in roles
            or len(layers) == MAX_LAYERS
            or not sources[patch if role == "beat" else role]
        ):
            continue
        layers.append(Layer(patch, role, gain=gain, pan=pan, auto_mix=band.blend))
    return replace(band, layers=tuple(layers)).balanced()
