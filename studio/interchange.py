"""Read melody tracks, export multi-track MIDI and an editable OpenUtau score."""

from __future__ import annotations

import io
import math
import re
from collections import defaultdict
from dataclasses import replace
from threading import RLock

import mido
from ruamel.yaml import YAML

from .arrange import PATCHES, arrange
from .compose import fit_chords
from .score import (
    HANGUL,
    KEYS,
    MAX_BARS,
    MAX_NOTES,
    SECTIONS,
    Bar,
    Note,
    ScoreError,
    Song,
    integer,
    obj,
    settings,
    text,
)
from .vocal import CREDIT, TERMS

PPQ = 480
TICK = PPQ // 4
# mido temporarily changes its text codec during file reads and writes.
CODEC = RLock()
KEY_NAMES = (
    ("C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"),
    ("Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m", "Am", "Bbm", "Bm"),
)
LEAD_NAMES = ("주선율", "화음")


def parts(song):
    grouped = defaultdict(list)
    for e in arrange(song):
        grouped[e.part].append(e)
    return {
        name: grouped[name] for name in ("lead", "harmony", *PATCHES) if name in grouped
    }


def part_name(name, events):
    patch = PATCHES[events[0].patch][1]
    if name in ("lead", "harmony"):
        return LEAD_NAMES[name == "harmony"] + " · " + patch
    return patch


def midi(song):
    file = mido.MidiFile(type=1, ticks_per_beat=PPQ, charset="utf8")
    meta = mido.MetaMessage
    msg = mido.Message

    def track(items):
        lane = mido.MidiTrack()
        last = 0
        for pos, priority, command in sorted(items, key=lambda x: x[:2]):
            lane.append(command.copy(time=pos - last))
            last = pos
        lane.append(meta("end_of_track", time=song.end * TICK - last))
        file.tracks.append(lane)

    header = [
        (0, 0, meta("track_name", name=song.title)),
        (0, 0, meta("time_signature", numerator=song.meter, denominator=4)),
        (0, 0, meta("key_signature", key=KEY_NAMES[song.minor][song.key])),
        (0, 0, meta("set_tempo", tempo=mido.bpm2tempo(song.tempo))),
    ]
    if song.lead == "singer":
        header.append((0, 0, meta("text", text=CREDIT)))
    for i, b in enumerate(song.bars):
        pos = i * song.width * TICK
        if not i or b.section != song.bars[i - 1].section:
            header.append((pos, 1, meta("marker", text=SECTIONS[b.section])))
        header.append((pos, 2, meta("text", text="Chord " + b.chord)))
    track(header)
    channels = [n for n in range(16) if n != 9]
    used = 0
    for name, events in parts(song).items():
        patch = events[0].patch
        program = PATCHES[patch][2]
        channel = 9 if program is None else channels[used % 15]
        port = 0 if program is None else used // 15
        items = [
            (0, 0, meta("track_name", name=part_name(name, events))),
            (0, 0, meta("midi_port", port=port)),
        ]
        if program is not None:
            used += 1
            items.append(
                (0, 0, msg("program_change", channel=channel, program=program))
            )
            pan = 0 if name == "lead" else PATCHES[patch][3]
            items.append(
                (
                    0,
                    0,
                    msg(
                        "control_change",
                        channel=channel,
                        control=10,
                        value=round(64 + pan * 62),
                    ),
                )
            )
        for e in events:
            if e.note and song.lead == "singer":
                lyric = (" " if e.note.word else "") + e.note.lyric
                items.append((e.at * TICK, 2, meta("lyrics", text=lyric)))
            items.append(
                (
                    e.at * TICK,
                    3,
                    msg("note_on", channel=channel, note=e.pitch, velocity=e.velocity),
                )
            )
            items.append(
                (
                    e.end * TICK,
                    1,
                    msg("note_off", channel=channel, note=e.pitch, velocity=0),
                )
            )
        track(items)
    stream = io.BytesIO()
    with CODEC:
        file.save(file=stream)
    return stream.getvalue()


def ustx(song, backing_ms=None):
    """The optional relative wave part points only to our own backing mix in a ZIP."""
    if song.lead != "singer":
        raise ScoreError("주선율을 노래로 바꿔 주세요.")
    tracks, voices, waves = [], [], []
    for name, events in parts(song).items():
        if name not in ("lead", "harmony"):
            continue
        index = len(tracks)
        label = part_name(name, events)
        tracks.append(
            {
                "singer": "Chiaki",
                "phonemizer": "OpenUtau.Core.DiffSinger.DiffSingerKoreanPhonemizer",
                "track_name": label,
                "track_color": "Blue",
                "volume": -8 if index else 0,
                "mute": False,
                "solo": False,
            }
        )
        notes = []
        for e in events:
            n = e.note
            notes.append(
                {
                    "position": n.at * TICK,
                    "duration": n.length * TICK,
                    "tone": n.pitch,
                    "lyric": n.phonetic or n.lyric,
                    "pitch": {
                        "data": [
                            {"x": -28, "y": n.slide / 10, "shape": "io"},
                            {"x": 54, "y": 0, "shape": "io"},
                        ],
                        "snap_first": not n.slide,
                    },
                    "vibrato": {
                        "length": 50
                        if n.vibrato and n.length * song.step > 0.38
                        else 0,
                        "period": 189,
                        "depth": max(5, round(0.38 * n.vibrato)),
                        "in": 35,
                        "out": 18,
                        "shift": 0,
                        "drift": 0,
                    },
                    "phoneme_expressions": [],
                    "phoneme_overrides": [],
                }
            )
        voices.append(
            {
                "name": label,
                "position": 0,
                "track_no": index,
                "duration": song.end * TICK,
                "notes": notes,
                "curves": [],
            }
        )
    if backing_ms:
        waves.append(
            {
                "name": "반주",
                "position": 0,
                "track_no": len(tracks),
                "relative_path": "backing.wav",
                "file_duration_ms": backing_ms,
            }
        )
        tracks.append(
            {
                "track_name": "반주",
                "track_color": "Green",
                "volume": 0,
                "mute": False,
                "solo": False,
            }
        )
    result = {
        "name": song.title,
        "comment": CREDIT + " · " + TERMS,
        "ustx_version": "0.6",
        "key": (song.key + (3 if song.minor else 0)) % 12,
        "resolution": PPQ,
        "time_signatures": [
            {"bar_position": 0, "beat_per_bar": song.meter, "beat_unit": 4}
        ],
        "tempos": [{"position": 0, "bpm": song.tempo}],
        "tracks": tracks,
        "voice_parts": voices,
        "wave_parts": waves,
    }
    stream = io.StringIO()
    writer = YAML(typ="safe", pure=True)
    writer.default_flow_style = False
    writer.allow_unicode = True
    writer.dump(result, stream)
    return stream.getvalue().encode("utf-8")


def quantized(cfg, events):
    """Choose the highest simultaneous note. Clip overlaps, preserve rests."""
    grid = 4 * cfg["meter"]
    grouped = {}
    for start, end, pitch, velocity, lyric, word, *shapes in events:
        at = round(start)
        span = max(1, min(grid, round(end) - at))
        while pitch < 36:
            pitch += 12
        while pitch > 88:
            pitch -= 12
        if at not in grouped or pitch > grouped[at].pitch:
            grouped[at] = Note(
                at,
                span,
                pitch,
                velocity,
                lyric,
                word,
                curve=shapes[0] if shapes else (),
            )
    result = []
    for at, n in sorted(grouped.items()):
        if result and result[-1].end > at:
            result[-1] = replace(result[-1], length=at - result[-1].at)
        if n.lyric == "+" and (not result or result[-1].end != at):
            n = replace(n, lyric="라")
        result.append(n)
    if not result:
        raise ScoreError("읽을 수 있는 멜로디 음표가 없어요.")
    count = math.ceil(result[-1].end / grid)
    if count > MAX_BARS or len(result) > MAX_NOTES:
        raise ScoreError(
            f"한 번에 {MAX_BARS}마디, {MAX_NOTES}개 음표까지만 가져올 수 있어요."
        )
    bars = tuple(
        Bar(
            KEYS[cfg["key"]],
            "verse" if j < count // 2 else "chorus",
            60 if j < count // 2 else 80,
        )
        for j in range(count)
    )
    return fit_chords(Song(**cfg, bars=bars, notes=tuple(result)).check())


def from_hum(raw):
    """Bring the performed lead to the studio grid. No recording is needed."""
    from gugak.arrange import arrange as performance
    from gugak.score import Score
    from process_audio import key_for

    score = Score.parse(raw.get("score"))
    key, scale = key_for(score.notes)
    cfg = settings(
        {
            "title": score.title,
            "key": key,
            "minor": scale == "minor",
            "tempo": min(192, max(52, score.bpm)),
            "meter": 3 if score.rhythm == "semachi" else 4,
            "lead": score.instrument,
            "harmony": False,
            "style": "chamber",
            "space": score.space,
        }
    )
    ratio = cfg["tempo"] / 15000
    events = []
    lead = [n for n in performance(score) if n.bus == "lead"]
    lo = min(n.pitch for n in lead)
    hi = max(n.pitch for n in lead)
    # Fold the whole phrase into the editable range. Folding individual
    # notes could turn a step into a conspicuous octave jump.
    transpose = next(
        k for k in (0, -12, 12, -24, 24, -36, 36) if lo + k >= 36 and hi + k <= 88
    )
    for i, n in enumerate(lead):
        pitch = n.pitch + transpose
        points = tuple(max(-200, min(200, v)) for v in n.curve)
        if len(points) > 192:
            points = tuple(
                points[round(i * (len(points) - 1) / 191)] for i in range(192)
            )
        stop = n.end
        if i + 1 < len(lead) and lead[i + 1].start - stop < min(110, 0.70 / ratio):
            # Rounding two edges independently can turn a tiny release into
            # a full sixteenth rest and split a sung word in two.
            stop = lead[i + 1].start
        events.append(
            (n.start * ratio, stop * ratio, pitch, n.velocity, "라", True, points)
        )
    return quantized(cfg, events)


def from_take(raw):
    """Only accept edited note data from the original recorder, never its audio."""
    obj(raw)
    notes = raw.get("notes")
    if (
        not isinstance(notes, list)
        or not 1 <= len(notes) <= MAX_NOTES
        or raw.get("mode") != "melody"
    ):
        raise ScoreError("먼저 녹음실에서 멜로디를 채보해 주세요.")
    cfg = settings(
        {
            "title": raw.get("title", "녹음에서 가져온 곡"),
            "key": raw.get("tonic", 0),
            "minor": raw.get("scale") == "minor",
            "tempo": raw.get("bpm", 100),
            "lead": "piano",
            "harmony": False,
        }
    )
    scale = cfg["tempo"] / 15000
    events = []
    for n in notes:
        start = integer(obj(n).get("start"), 0, 31000, "음표 위치")
        end = start + integer(n.get("duration"), 1, 31000, "음표 길이")
        events.append(
            (
                start * scale,
                end * scale,
                integer(n.get("pitch"), 36, 96, "음높이"),
                integer(n.get("velocity"), 1, 127, "세기"),
                "라",
                True,
            )
        )
    return quantized(cfg, events)


def read_midi(data):
    """Bounded SMF import. Read a single constant meter and the first tempo."""
    # Allow long Korean UTF-8 track titles. Still cap runs of continuation
    # bytes so corrupt variable-length integers are cheap for mido to read.
    if (
        not data.startswith(b"MThd")
        or len(data) > 1024 * 1024
        or len(data) < 14
        or int.from_bytes(data[10:12], "big") > 128
        or re.search(rb"[\x80-\xff]{1025}", data)
    ):
        raise ScoreError("표준 MIDI 파일을 확인해 주세요. 최대 1MB, 128트랙이에요.")
    try:
        with CODEC:
            try:
                file = mido.MidiFile(file=io.BytesIO(data), charset="utf8")
            except UnicodeError:
                file = mido.MidiFile(file=io.BytesIO(data), charset="latin1")
        if file.type == 2 or file.ticks_per_beat <= 0:
            raise ValueError
    except (
        EOFError,
        ValueError,
        TypeError,
        OSError,
        IndexError,
        KeyError,
        OverflowError,
        ZeroDivisionError,
    ) as exc:
        raise ScoreError(
            "이 MIDI 파일을 읽을 수 없어요. 0 또는 1 형식의 박자 기반 MIDI를 사용해 주세요."
        ) from exc
    tempo, key, meter = None, None, None
    result = []
    for index, track in enumerate(file.tracks):
        events = []
        active = {}
        offset = 0
        lyrics = {}
        for m in track:
            offset += m.time
            if m.type == "set_tempo" and tempo is None and m.tempo:
                tempo = round(mido.tempo2bpm(m.tempo))
            if m.type == "time_signature" and meter is None:
                meter = (
                    m.numerator if m.denominator == 4 and m.numerator in (3, 4) else 4
                )
            if m.type == "key_signature" and key is None:
                key = m.key
            if m.type == "lyrics":
                lyrics[offset] = m.text
            if m.type not in ("note_on", "note_off") or m.channel == 9:
                continue
            k = m.channel, m.note
            if m.type == "note_on" and m.velocity:
                active[k] = (offset, m.velocity)
            elif k in active:
                start, velocity = active.pop(k)
                lyric = lyrics.get(start, "").strip()
                if not HANGUL.fullmatch(lyric) and lyric != "+":
                    lyric = "라"
                events.append(
                    (
                        start * 4 / file.ticks_per_beat,
                        offset * 4 / file.ticks_per_beat,
                        m.note,
                        velocity,
                        lyric,
                        lyrics.get(start, " ").startswith(" "),
                    )
                )
        if events:
            title = re.sub(r"[\x00-\x1f\x7f]", "", track.name).strip()[:70]
            result.append((index, title or f"트랙 {index + 1}", events))
    if not result:
        raise ScoreError("멜로디 트랙이 비어 있거나 타악기만 있는 파일이에요.")
    minor = bool(key and key.endswith("m"))
    tonic = key_index(key, minor)
    return (
        settings(
            {
                "tempo": min(192, max(52, tempo or 120)),
                "meter": meter or 4,
                "key": tonic,
                "minor": minor,
                "lead": "piano",
                "harmony": False,
            }
        ),
        result,
    )


def key_index(name, minor):
    if name is None:
        return 0
    from .score import pc

    return pc(name[:-1] if minor else name)


def import_track(data, index):
    cfg, tracks = read_midi(data)
    if index is None:
        return {
            "tracks": [
                {"id": i, "title": s, "count": len(events)} for i, s, events in tracks
            ],
            "tempo": cfg["tempo"],
            "meter": cfg["meter"],
        }
    index = integer(index, 0, 127, "트랙")
    for i, name, events in tracks:
        if index == i:
            cfg["title"] = text(name, 80, "트랙 이름")
            return quantized(cfg, events)
    raise ScoreError("가져올 트랙을 선택해 주세요.")
