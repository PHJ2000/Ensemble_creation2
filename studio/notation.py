"""MusicXML 4.0 lead sheet and concert-pitch conductor score."""

from __future__ import annotations

from collections import defaultdict
from xml.etree import ElementTree as ET

from .arrange import DRUMS, PATCHES
from .interchange import part_name, parts
from .score import SECTIONS, Chord
from .vocal import CREDIT, TERMS

# Key signatures for the enharmonic spelling used by the MIDI export.
FIFTHS = (
    (0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5),
    (-3, 4, -1, -6, 1, -4, 3, -2, 5, 0, -5, 2),
)
SHARP = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
FLAT = ("C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B")
LENGTHS = {
    16: "whole",
    12: "half",
    8: "half",
    6: "quarter",
    4: "quarter",
    3: "eighth",
    2: "eighth",
    1: "16th",
}
KINDS = {
    "": "major",
    "m": "minor",
    "dim": "diminished",
    "aug": "augmented",
    "sus2": "suspended-second",
    "sus4": "suspended-fourth",
    "7": "dominant",
    "maj7": "major-seventh",
    "m7": "minor-seventh",
    "m7b5": "half-diminished",
    "6": "major-sixth",
    "m6": "minor-sixth",
    "add9": "major",
    "madd9": "minor",
    "9": "dominant-ninth",
    "maj9": "major-ninth",
    "m9": "minor-ninth",
}


def tag(parent, name, value=None, **attrs):
    node = ET.SubElement(parent, name, {key: str(v) for key, v in attrs.items()})
    if value is not None:
        node.text = str(value)
    return node


def spelling(n, fifths):
    pc = n % 12
    name = (FLAT if fifths < 0 else SHARP)[pc]
    if fifths == 6 and pc == 5:
        name = "E#"
    if fifths == -6 and pc == 11:
        name = "Cb"
    return name


def tone(parent, pitch, fifths, prefix=""):
    name = spelling(pitch, fifths)
    tag(parent, prefix + "step", name[0])
    if len(name) > 1:
        tag(parent, prefix + "alter", 1 if name[1] == "#" else -1)
    if not prefix:
        tag(parent, "octave", pitch // 12 - 1 + int(name == "Cb"))


def harmony(measure, text, fifths):
    c = Chord.parse(text)
    node = tag(measure, "harmony")
    tone(tag(node, "root"), c.root, fifths, "root-")
    tag(node, "kind", KINDS[c.quality], text=c.quality)
    if c.root != c.bass:
        tone(tag(node, "bass"), c.bass, fifths, "bass-")
    if c.quality.endswith("add9"):
        d = tag(node, "degree")
        tag(d, "degree-value", 9)
        tag(d, "degree-alter", 0)
        tag(d, "degree-type", "add")


def split(at, span):
    """Break awkward and syncopated values into readable tied notes."""
    while span:
        limit = span if at % 4 == 0 else min(span, 4 - at % 4)
        size = next(k for k in LENGTHS if k <= limit)
        yield at, size
        at += size
        span -= size


def rests(measure, at, length, voice, width):
    for _, size in split(at, length):
        note = tag(measure, "note")
        tag(note, "rest", **({"measure": "yes"} if size == width else {}))
        tag(note, "duration", size)
        tag(note, "voice", voice)
        if size != width:
            tag(note, "type", LENGTHS[size])
            if size in (3, 6, 12):
                tag(note, "dot")


def lanes(events):
    """Give overlapping different durations their own voice. Group exact chords."""
    grouped = defaultdict(list)
    for e in events:
        grouped[e.at, e.end].append(e)
    rows = []
    for (start, end), notes in sorted(grouped.items()):
        for row in rows:
            if row[-1][1] <= start:
                break
        else:
            row = []
            rows.append(row)
        row.append((start, end, notes))
    return rows


def write_group(measure, events, start, stop, bar, voice, fifths, lyrics):
    for at, size in split(start - bar, stop - start):
        for i, event in enumerate(events):
            current = bar + at
            before = current > event.at
            after = current + size < event.end
            node = tag(measure, "note")
            if i:
                tag(node, "chord")
            if event.patch in DRUMS:
                percussion = tag(node, "unpitched")
                tag(percussion, "display-step", "C")
                tag(percussion, "display-octave", "5")
            else:
                tone(tag(node, "pitch"), event.pitch, fifths)
            tag(node, "duration", size)
            tied = (["stop"] if before else []) + (["start"] if after else [])
            for kind in tied:
                tag(node, "tie", type=kind)
            tag(node, "voice", voice)
            tag(node, "type", LENGTHS[size])
            if size in (3, 6, 12):
                tag(node, "dot")
            if tied or event.patch == "spiccato":
                notation = tag(node, "notations")
                for kind in tied:
                    tag(notation, "tied", type=kind)
                if event.patch == "spiccato":
                    tag(tag(notation, "articulations"), "staccato")
            if lyrics and event.note and not before:
                lyric = tag(node, "lyric", number=1)
                if event.note.lyric == "+":
                    tag(lyric, "extend")
                else:
                    tag(lyric, "syllabic", "single")
                    tag(lyric, "text", event.note.lyric)


def attributes(measure, song, fifths, patch, events):
    node = tag(measure, "attributes")
    tag(node, "divisions", 4)
    key = tag(node, "key")
    tag(key, "fifths", fifths)
    tag(key, "mode", "minor" if song.minor else "major")
    time = tag(node, "time")
    tag(time, "beats", song.meter)
    tag(time, "beat-type", 4)
    clef = tag(node, "clef")
    if patch in DRUMS:
        tag(clef, "sign", "percussion")
    elif patch in ("viola", "viola-pizz") and events[0].bus != "lead":
        tag(clef, "sign", "C")
        tag(clef, "line", 3)
    elif sum(e.pitch for e in events) / len(events) < 57:
        tag(clef, "sign", "F")
        tag(clef, "line", 4)
    else:
        tag(clef, "sign", "G")
        tag(clef, "line", 2)


def musicxml(song, full=True):
    root = ET.Element("score-partwise", version="4.0")
    tag(tag(root, "work"), "work-title", song.title)
    tag(root, "movement-title", song.title)
    info = tag(root, "identification")
    if song.lead == "singer":
        tag(info, "creator", CREDIT, type="performer")
    tag(tag(info, "encoding"), "software", "소리이음")
    if song.lead == "singer":
        tag(info, "source", TERMS)
    header = tag(root, "part-list")
    fifths = FIFTHS[song.minor][song.key]
    number = 0
    for k, (name, events) in enumerate(parts(song).items()):
        if not full and name != "lead":
            continue
        patch = events[0].patch
        pid = "P" + str(k + 1)
        descriptor = tag(header, "score-part", id=pid)
        tag(descriptor, "part-name", part_name(name, events))
        tag(
            tag(descriptor, "score-instrument", id=pid + "-I1"),
            "instrument-name",
            PATCHES[patch][1],
        )
        midi = tag(descriptor, "midi-instrument", id=pid + "-I1")
        if patch in DRUMS:
            tag(midi, "midi-channel", 10)
            tag(midi, "midi-unpitched", (49 if patch == "swell" else DRUMS[patch]) + 1)
        else:
            ch = number % 15 + 1
            tag(midi, "midi-channel", ch if ch < 10 else ch + 1)
            tag(midi, "midi-program", PATCHES[patch][2] + 1)
            number += 1
        part = tag(root, "part", id=pid)
        rows = lanes(events)
        for i, b in enumerate(song.bars):
            measure = tag(part, "measure", number=i + 1)
            if not i:
                attributes(measure, song, fifths, patch, events)
            if name == "lead":
                if not i or song.bars[i - 1].section != b.section:
                    direction = tag(measure, "direction", placement="above")
                    tag(
                        tag(direction, "direction-type"),
                        "rehearsal",
                        SECTIONS[b.section],
                    )
                if not i:
                    direction = tag(measure, "direction", placement="above")
                    metro = tag(tag(direction, "direction-type"), "metronome")
                    tag(metro, "beat-unit", "quarter")
                    tag(metro, "per-minute", song.tempo)
                    tag(direction, "sound", tempo=song.tempo)
                harmony(measure, b.chord, fifths)
            first = i * song.width
            last = first + song.width
            for voice, row in enumerate(rows, 1):
                if voice > 1:
                    tag(tag(measure, "backup"), "duration", song.width)
                cursor = first
                for at, end, group in row:
                    if at >= last:
                        break
                    if end <= first:
                        continue
                    onset = max(at, first)
                    rests(measure, cursor - first, onset - cursor, voice, song.width)
                    cursor = min(end, last)
                    write_group(
                        measure,
                        group,
                        onset,
                        cursor,
                        first,
                        voice,
                        fifths,
                        song.lead == "singer",
                    )
                rests(measure, cursor - first, last - cursor, voice, song.width)
            if last == song.end:
                tag(
                    tag(measure, "barline", location="right"),
                    "bar-style",
                    "light-heavy",
                )
    ET.indent(root, space="  ")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)
