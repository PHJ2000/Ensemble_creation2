"""Arrangement, MIDI and stereo rendering. Everything belongs to a single request."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import zipfile
from dataclasses import dataclass

import mido
import numpy as np

from process_audio import (
    MAX_EVENTS,
    RATE,
    SCALES,
    AudioError,
    Note,
    reduce_noise,
    write_audio,
)

# Key, channel, MIDI program (zero based), stereo position, relative trim
VOICES = {
    "source": (0, 107, 0, 0.92),
    "guitar": (1, 24, -0.30, 0.56),
    "violin": (2, 40, 0.23, 0.27),
    "drum": (9, None, -0.04, 0.78),
    "pad": (3, 89, 0.06, 0.21),
    "cello": (4, 42, -0.10, 0.42),
    "flute": (5, 73, 0.34, 0.34),
    "oboe": (6, 68, -0.26, 0.25),
}
STYLES = ("folk", "pulse", "air")
PPQ = 480


def integer(value, lo, hi):
    if type(value) is not int or not lo <= value <= hi:
        raise AudioError("settings")
    return value


@dataclass
class Project:
    notes: list[Note]
    mode: str
    bpm: int
    tonic: int
    scale: str
    style: str
    snap: int
    strength: int
    levels: dict[str, int]
    duration: int

    @classmethod
    def parse(cls, body, samples):
        if not isinstance(body, dict):
            raise AudioError("settings")
        total = round(len(samples) * 1000 / RATE)
        if (
            body.get("mode") not in ("rhythm", "melody")
            or body.get("style") not in STYLES
            or body.get("scale") not in ("major", "minor")
        ):
            raise AudioError("settings")
        incoming = body.get("notes")
        if not isinstance(incoming, list) or not 1 <= len(incoming) <= MAX_EVENTS:
            raise AudioError("noNotes")
        notes = []
        for raw in incoming:
            if not isinstance(raw, dict):
                raise AudioError("settings")
            start = integer(raw.get("start"), 0, total - 1)
            if notes and start <= notes[-1].start:
                raise AudioError("order")
            notes.append(
                Note(
                    start,
                    integer(raw.get("duration"), 1, 31000),
                    integer(raw.get("pitch"), 36, 96),
                    integer(raw.get("velocity"), 1, 127),
                )
            )
        levels = body.get("levels")
        if not isinstance(levels, dict) or set(levels) != set(VOICES):
            raise AudioError("settings")
        levels = {k: integer(levels[k], 0, 100) for k in VOICES}
        return cls(
            notes,
            body["mode"],
            integer(body.get("bpm"), 50, 200),
            integer(body.get("tonic"), 0, 11),
            body["scale"],
            body["style"],
            integer(body.get("snap"), 0, 100),
            integer(body.get("strength"), 0, 100),
            levels,
            total,
        )


def chords(project):
    beat = 60000 / project.bpm
    first = project.notes[0].start
    degrees = SCALES[project.scale]

    def note(step):
        return 48 + project.tonic + degrees[step % 7] + 12 * (step // 7)

    main = (
        [0, 3, 4, 0]
        if project.style == "folk"
        else [0, 5, 3, 4]
        if project.style == "pulse"
        else [0, 2, 5, 3]
    )
    result = []
    for bar in range(math.ceil((project.duration - first) / (beat * 4))):
        suggested = main[bar % 4]
        melody = [
            n
            for n in project.notes
            if first + bar * beat * 4 <= n.start < first + (bar + 1) * beat * 4
        ]

        def fit(root, melody=melody, suggested=suggested):
            pcs = {note(root + i) % 12 for i in (0, 2, 4)}
            matched = sum(n.duration for n in melody if n.pitch % 12 in pcs)
            return (
                matched / max(1, sum(n.duration for n in melody))
                + 0.21 * (root == suggested)
                + 0.04 * (root == 0)
            )

        root = (
            max((0, 1, 2, 3, 4, 5), key=fit) if project.mode == "melody" else suggested
        )
        trio = [note(root + i) for i in (0, 2, 4)]
        if trio[0] > 58:
            trio = [pitch - 12 for pitch in trio]
        result.append(trio)
    return result


def arrange(project: Project):
    beat = 60000 / project.bpm
    anchor = project.notes[0].start
    voiced = project.mode == "melody"
    tracks = {k: [] for k in VOICES if project.levels[k]}
    bars = chords(project)

    def put(lane, start, length, pitch, velocity):
        if lane not in tracks:
            return
        start = round(start)
        duration = min(project.duration - start, max(1, round(length)))
        if duration < 8 or start < 0:
            return
        tracks[lane].append(
            Note(start, duration, int(pitch), min(127, max(1, round(velocity))))
        )

    # The source track in MIDI is the editable transcription. In WAV it is the recording.
    for j, n in enumerate(project.notes):
        put(
            "source",
            n.start,
            n.duration if voiced else 90,
            n.pitch if voiced else 60,
            n.velocity,
        )
        grid = beat / 4
        target = anchor + round((n.start - anchor) / grid) * grid
        onset = n.start + (target - n.start) * project.snap / 100
        ix = min(len(bars) - 1, max(0, int((onset - anchor + 8) // (4 * beat))))
        trio = bars[ix]
        degree = (0, 1, 2, 1, 0, 2, 1, 2)[j % 8]
        lead = n.pitch if voiced else trio[degree] + 12
        if project.style == "folk":
            put("guitar", onset, beat * 0.95, trio[degree] + 12, n.velocity)
            if j % 4 == 0:
                put("guitar", onset + 20, beat * 1.1, trio[0], n.velocity * 0.88)
        elif project.style == "pulse":
            for k, note in enumerate(trio):
                put("guitar", onset + k * 12, beat * 0.4, note + 12, n.velocity * 0.84)
        else:
            put("guitar", onset, beat * 1.55, trio[degree] + 12, n.velocity * 0.7)
        put(
            "drum",
            onset,
            165,
            36 if j % 4 == 0 else 38 if j % 2 == 0 else 42,
            n.velocity * (0.68 if project.style == "air" else 0.93),
        )
        if j % 2 == 0 or project.style == "pulse":
            put(
                "flute",
                onset + beat * 0.5,
                min(n.duration, beat * 0.69) if voiced else beat * 0.5,
                min(89, lead + 12 if lead < 67 else lead),
                n.velocity * 0.81,
            )
        if j % 2 == 1 or len(project.notes) == 1:
            harmony = min(
                [p + k for p in trio for k in (0, 12, 24)],
                key=lambda p: abs(p - lead + 4),
            )
            put(
                "oboe",
                onset,
                min(beat * 0.69, max(120, n.duration)),
                harmony,
                n.velocity * 0.79,
            )
    for bar, trio in enumerate(bars):
        base = anchor + bar * beat * 4
        for note in trio:
            put("pad", base, beat * 3.95, note + 12, 79)
        for j in range(4):
            time = base + j * beat
            if j % 2 == 0 or project.style == "pulse":
                put(
                    "cello",
                    time,
                    beat * (0.87 if project.style == "pulse" else 1.85),
                    trio[(0, 0, 2, 1)[j]] - 12,
                    96 - j * 4,
                )
            if j % 2 == 0:
                put("violin", time, beat * 1.94, trio[1 + j // 2] + 12, 84)
            if project.style == "pulse":
                put("drum", time + 0.5 * beat, 100, 42, 53)
            if project.style == "air" and j in (1, 3):
                put("flute", time, beat * 1.26, trio[2] + 12, 59)

    # End a previous occurrence before an overlapping note-on of the same pitch.
    for key, notes in tracks.items():
        grouped = {}
        for n in notes:
            prev = grouped.get((n.start, n.pitch))
            if not prev or prev.velocity < n.velocity:
                grouped[(n.start, n.pitch)] = n
        future = {}
        clean = []
        for n in sorted(grouped.values(), key=lambda a: a.start, reverse=True):
            duration = min(n.duration, future.get(n.pitch, project.duration) - n.start)
            if duration < 8:
                continue
            clean.append(Note(n.start, duration, n.pitch, n.velocity))
            future[n.pitch] = n.start
        tracks[key] = list(reversed(clean))
    return tracks


@dataclass(frozen=True)
class Practice:
    beats: int = 4
    click: bool = False

    @classmethod
    def parse(cls, raw):
        if not isinstance(raw, dict) or set(raw) - {"beats", "click"}:
            raise AudioError("settings")
        beats = integer(raw.get("beats", 4), 4, 8)
        click = raw.get("click", False)
        if beats not in (4, 8) or type(click) is not bool:
            raise AudioError("settings")
        return cls(beats, click)

    def frame(self, beat, bpm):
        # Round each absolute time. Repeated rounded intervals drift at 137 BPM.
        return round(beat * 60 * RATE / bpm)

    def timing(self, project):
        return {
            "beats": self.beats,
            "click": self.click,
            "source_offset_ms": project.notes[0].start,
            "downbeat_frame": self.frame(self.beats, project.bpm),
            "downbeat_tick": self.beats * PPQ,
            "sample_rate": RATE,
            "ticks_per_beat": PPQ,
        }


def backing_tracks(tracks):
    parts = {
        name: notes for name, notes in tracks.items() if name != "source" and notes
    }
    if not parts:
        raise AudioError("noBacking")
    return parts


def practice_wav(project, tracks, frames, options=Practice()):
    """Render a backing-only take, independent of both recording and source gain."""
    parts = backing_tracks(tracks)
    # Never pass the recording to this renderer or normalize against the full mix.
    backing, _ = render(project, parts, np.zeros(frames, dtype=np.float32))
    start = round(project.notes[0].start * RATE / 1000)
    lead = options.frame(options.beats, project.bpm)
    take = np.zeros((lead + frames - start, 2), dtype=np.float32)
    take[lead:] = backing[start:]
    clock = np.arange(round(0.055 * RATE)) / RATE
    env = np.minimum(1, clock * 600) * np.exp(-103 * clock)
    beats = options.beats + math.ceil((frames - start) * project.bpm / (60 * RATE))
    for beat in range(beats):
        pos = options.frame(beat, project.bpm)
        if pos >= len(take) or (not options.click and beat >= options.beats):
            break
        accent = beat % 4 == 0
        freq = 1430 if accent else 920
        gain = 0.44 if beat < options.beats else 0.23
        guide = (
            gain * (1 if accent else 0.78) * env * np.sin(2 * math.pi * freq * clock)
        )
        length = min(len(guide), len(take) - pos)
        take[pos : pos + length] += guide[:length, None]
    take *= min(1.0, 0.95 / float(np.max(np.abs(take))))
    return write_audio(take)


def midi(project, tracks, practice=None):
    file = mido.MidiFile(type=1, ticks_per_beat=PPQ)
    base = file.add_track("Sorieum")
    base.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(project.bpm)))
    base.append(mido.MetaMessage("time_signature", numerator=4, denominator=4))

    start_ms = project.notes[0].start if practice else 0
    offset = practice.beats * PPQ if practice else 0

    def tick(ms):
        return offset + round((ms - start_ms) * project.bpm * PPQ / 60000)

    end_tick = tick(project.duration)
    base.append(mido.MetaMessage("end_of_track", time=end_tick))
    if practice:
        tracks = backing_tracks(tracks)
        guide = file.add_track("count-in")
        previous = 0
        for at in range(0, end_tick if practice.click else offset, PPQ):
            # Separate GM woodblocks from the kit and the source percussion.
            accent = at % (4 * PPQ) == 0
            note = 76 if accent else 77
            velocity = (
                (102 if accent else 78) if at < offset else (65 if accent else 50)
            )
            guide.append(
                mido.Message(
                    "note_on",
                    time=at - previous,
                    channel=9,
                    note=note,
                    velocity=velocity,
                )
            )
            length = min(PPQ // 12, end_tick - at)
            guide.append(
                mido.Message("note_off", time=length, channel=9, note=note, velocity=0)
            )
            previous = at + length
        guide.append(mido.MetaMessage("end_of_track", time=end_tick - previous))
    for name, part in tracks.items():
        channel, program, pan, _ = VOICES[name]
        if name == "source" and project.mode == "rhythm":
            channel, program = 9, None
        track = file.add_track(name)
        if program is not None:
            track.append(
                mido.Message("program_change", program=program, channel=channel)
            )
            track.append(
                mido.Message(
                    "control_change",
                    control=10,
                    value=round((pan + 1) * 63.5),
                    channel=channel,
                )
            )
        events = []
        for n in part:
            start = tick(n.start)
            end = max(start + 1, tick(n.start + n.duration))
            args = {"channel": channel, "note": n.pitch}
            events.append(
                (
                    start,
                    1,
                    mido.Message(
                        "note_on",
                        velocity=max(1, round(n.velocity * project.levels[name] / 100)),
                        **args,
                    ),
                )
            )
            events.append((end, 0, mido.Message("note_off", velocity=0, **args)))
        last = 0
        for at, _, msg in sorted(events, key=lambda e: (e[0], e[1])):
            track.append(msg.copy(time=at - last))
            last = at
        track.append(mido.MetaMessage("end_of_track", time=max(0, end_tick - last)))
    out = io.BytesIO()
    file.save(file=out)
    return out.getvalue()


def _synth(name, pitch, length):
    t = np.arange(length, dtype=np.float32) / RATE
    remain = (length - 1) / RATE - t
    phase = 2 * np.pi * (440 * 2 ** ((pitch - 69) / 12)) * t
    # Slight vibrato for bowed and wind parts, with distinct harmonic envelopes.
    if name == "drum":
        noise = (
            np.random.default_rng(16 + pitch).uniform(-1, 1, length).astype(np.float32)
        )
        if pitch == 36:
            sound = np.sin(2 * np.pi * (53 * t + 1.7 * (1 - np.exp(-38 * t)))) * np.exp(
                -19 * t
            )
        elif pitch == 38:
            sound = (0.64 * noise + 0.34 * np.sin(2 * np.pi * 179 * t)) * np.exp(
                -23 * t
            )
        else:
            sound = 0.42 * np.diff(noise, prepend=0) * np.exp(-39 * t)
        return sound * np.clip(np.minimum(t / 0.001, remain / 0.008), 0, 1)
    if name == "guitar":
        sound = (
            np.sin(phase)
            + 0.42 * np.sin(phase * 2.001)
            + 0.26 * np.sin(phase * 3.004)
            + 0.13 * np.sin(phase * 4)
        ) * np.exp(-4.5 * t)
        attack, release = 0.005, 0.06
    elif name == "pad":
        sound = (
            np.sin(phase * 0.998)
            + 0.65 * np.sin(phase * 1.002)
            + 0.24 * np.sin(0.5 * phase)
        )
        attack, release = 0.19, 0.35
    else:
        vibrato = 0.31 * np.sin(t * 32) * np.minimum(1, t * 6)
        phi = phase + vibrato
        if name == "violin":
            sound = (
                np.sin(phi)
                + 0.44 * np.sin(2 * phi)
                + 0.33 * np.sin(3 * phi)
                + 0.19 * np.sin(5 * phi)
            )
            attack, release = 0.087, 0.16
        elif name == "cello":
            sound = np.sin(phi) + 0.38 * np.sin(2 * phi) + 0.17 * np.sin(3 * phi)
            attack, release = 0.034, 0.125
        elif name == "oboe":
            sound = np.sin(phi) + 0.58 * np.sin(3 * phi) + 0.19 * np.sin(5 * phi)
            attack, release = 0.047, 0.09
        else:
            sound = np.sin(phi) + 0.092 * np.sin(2 * phi)
            attack, release = 0.051, 0.085
    envelope = np.minimum(
        1,
        np.minimum(
            t / min(attack, length / RATE * 0.25),
            remain / min(release, length / RATE * 0.4),
        ),
    )
    return sound * np.maximum(0, envelope) * 0.72


def render(project, tracks, samples, stems=False):
    output = np.zeros((len(samples), 2), dtype=np.float32)
    parts = {}
    peak = 0.0
    for name, notes in tracks.items():
        if name == "source":
            part = reduce_noise(samples, project.strength)
        else:
            part = np.zeros(len(samples), dtype=np.float32)
            cache = {}
            for n in notes:
                start = round(n.start * RATE / 1000)
                length = min(len(samples) - start, round(n.duration * RATE / 1000))
                if length < 2:
                    continue
                key = n.pitch, length
                if key not in cache:
                    cache[key] = _synth(name, *key)
                part[start : start + length] += cache[key] * (n.velocity / 127)
        _, _, pan, trim = VOICES[name]
        gain = trim * project.levels[name] / 100
        stereo = (
            part[:, None]
            * np.array(
                [math.cos((1 + pan) * math.pi / 4), math.sin((1 + pan) * math.pi / 4)],
                dtype=np.float32,
            )
            * gain
        )
        output += stereo
        peak = max(peak, float(np.max(np.abs(stereo))))
        if stems:
            parts[name] = stereo
    # One gain for every stem so their sum recreates the mix.
    peak = max(peak, float(np.max(np.abs(output))))
    normal = 0.93 / max(1.0, peak)
    output *= normal
    for track in parts.values():
        track *= normal
    if not np.any(np.abs(output) > 0.0001):
        raise AudioError("emptyMix")
    return output, parts


def bundle(project, tracks, output, parts, options=Practice()):
    target = io.BytesIO()
    hashes = []
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_STORED) as archive:

        def put(name, data):
            encoded = data.encode("utf-8") if isinstance(data, str) else data
            # Stable ZIP metadata keeps identical exports byte-for-byte comparable.
            archive.writestr(zipfile.ZipInfo(name), encoded)
            hashes.append(f"{hashlib.sha256(encoded).hexdigest()}  {name}\n")

        put("mix.wav", write_audio(output))
        put("arrangement.mid", midi(project, tracks))
        for name, stem in parts.items():
            put(f"stems/{name}.wav", write_audio(stem))
        rehearsal = None
        if any(notes for name, notes in tracks.items() if name != "source"):
            try:
                practice = practice_wav(project, tracks, len(output), options)
            except AudioError as exc:
                if str(exc) != "emptyMix":
                    raise
            else:
                put("practice/backing.wav", practice)
                put("practice/backing.mid", midi(project, tracks, options))
                rehearsal = options.timing(project)
        csv_data = io.StringIO()
        writer = csv.writer(csv_data)
        writer.writerow(["part", "start_ms", "duration_ms", "midi_note", "velocity"])
        for name, notes in tracks.items():
            for n in notes:
                writer.writerow([name, n.start, n.duration, n.pitch, n.velocity])
        put("parts.csv", csv_data.getvalue())
        put(
            "settings.json",
            json.dumps(
                {
                    "version": 1,
                    "bpm": project.bpm,
                    "scale": project.scale,
                    "tonic": project.tonic,
                    "mode": project.mode,
                    "levels": project.levels,
                    "style": project.style,
                    "snap": project.snap,
                    "strength": project.strength,
                    "practice": rehearsal,
                },
                indent=2,
            ),
        )
        archive.writestr(zipfile.ZipInfo("SHA256SUMS.txt"), "".join(hashes))
    return target.getvalue()
