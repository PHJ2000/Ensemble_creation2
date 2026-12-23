"""Read and write MIDI with one codec lock for both workspaces."""

import io
from threading import RLock

import mido

# mido temporarily changes its text codec during file reads and writes.
_CODEC = RLock()


def add_track(file, events, end_tick, *, allow_tail=False):
    """Convert absolute (tick, priority, message) events to stable MIDI deltas."""
    track = mido.MidiTrack()
    last = 0
    for tick, _, command in sorted(events, key=lambda item: item[:2]):
        track.append(command.copy(time=tick - last))
        last = tick
    # A hummed note can ring beyond the end of the recording.
    rest = end_tick - last
    track.append(
        mido.MetaMessage("end_of_track", time=max(0, rest) if allow_tail else rest)
    )
    file.tracks.append(track)


def midi_bytes(file):
    stream = io.BytesIO()
    with _CODEC:
        file.save(file=stream)
    return stream.getvalue()


def decode_midi(data):
    with _CODEC:
        try:
            return mido.MidiFile(file=io.BytesIO(data), charset="utf8")
        except UnicodeError:
            return mido.MidiFile(file=io.BytesIO(data), charset="latin1")
