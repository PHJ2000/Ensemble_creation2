"""Cross-workspace contracts for MIDI timing and streamed exports."""

import io
import unittest
import zipfile
from types import SimpleNamespace
from unittest.mock import Mock

import mido

from gugak import export as hum
from studio import export as studio
from studio.media import zip_chunks
from studio.midi_io import add_track, decode_midi, midi_bytes


class MediaTests(unittest.TestCase):
    def test_ties_are_stable_and_scheduled_trailing_silence_survives(self):
        file = mido.MidiFile(type=1, ticks_per_beat=480, charset="utf8")
        stop = mido.Message("note_off", note=64)
        events = [
            (60, 3, mido.Message("note_on", note=65)),
            (0, 0, mido.MetaMessage("track_name", name="해금")),
            (60, 1, stop),
            (60, 2, mido.Message("pitchwheel", pitch=32)),
            (60, 2, mido.Message("pitchwheel", pitch=92)),
        ]
        add_track(file, events, 240)
        add_track(file, events, 50, allow_tail=True)
        first, second = decode_midi(midi_bytes(file)).tracks
        self.assertEqual(first.name, "해금")
        self.assertEqual([m.time for m in first], [0, 60, 0, 0, 0, 180])
        self.assertEqual(first[1].type, "note_off")
        self.assertEqual([m.pitch for m in first if m.type == "pitchwheel"], [32, 92])
        self.assertEqual(first[-2].type, "note_on")
        self.assertEqual(second[-1].time, 0)
        self.assertEqual(stop.time, 0)

    def test_zip_starts_before_the_second_entry_and_closes_the_directory(self):
        generated = []

        def entries():
            for name in ["장구.wav", "README.txt"]:
                generated.append(name)
                yield name, name.encode()

        chunks = zip_chunks(entries())
        self.assertFalse(generated)
        first = next(chunks)
        self.assertEqual(generated, ["장구.wav"])
        with zipfile.ZipFile(io.BytesIO(first + b"".join(chunks))) as archive:
            self.assertEqual(archive.namelist(), generated)
            self.assertEqual(archive.read("장구.wav"), "장구.wav".encode())
            self.assertIsNone(archive.testzip())

    def test_invalid_mix_fails_before_any_download_response(self):
        failed = SimpleNamespace(mix=Mock(side_effect=ValueError("mix")))
        with self.assertRaisesRegex(ValueError, "mix"):
            hum.archive(failed)
        with self.assertRaisesRegex(ValueError, "mix"):
            studio.archive(failed, SimpleNamespace(mix={}))
