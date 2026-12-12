from __future__ import annotations

import csv
import io
import unittest
import wave
import zipfile
from dataclasses import replace

import mido
import numpy as np

from demo import example
from g_midi import VOICES, Project, arrange, bundle, midi, render
from process_audio import (
    LIMIT,
    RATE,
    AudioError,
    Note,
    analyze,
    detect_melody,
    read_audio,
    reduce_noise,
    write_audio,
)


def settings(x, style="folk"):
    return dict(
        analyze(x).data(),
        style=style,
        snap=60,
        strength=45,
        levels={k: 80 for k in VOICES},
    )


class AnalysisTests(unittest.TestCase):
    def test_melody_recognized_and_key_inferred(self):
        a = analyze(example("melody"))
        self.assertEqual((a.mode, a.tonic, a.scale, a.bpm), ("melody", 0, "major", 120))
        self.assertEqual(
            [n.pitch for n in a.notes],
            [60, 64, 67, 69, 72, 69, 67, 64, 62, 64, 67, 69, 67, 64, 62, 60],
        )
        self.assertGreater(a.confidence, 0.87)
        self.assertTrue(
            all(abs(n.start - (i * 500 + 30)) < 35 for i, n in enumerate(a.notes))
        )

    def test_rhythm_recognized_and_hits_timed(self):
        a = analyze(example("rhythm"))
        self.assertEqual((a.mode, a.bpm, len(a.notes)), ("rhythm", 120, 23))
        self.assertLess(abs(a.notes[-1].start - 7770), 30)

    def test_different_registers_and_tuning(self):
        for pitch in [41, 48, 57, 65, 69, 74, 81]:
            t = np.arange(RATE) / RATE
            wave = np.sin(2 * np.pi * t * 440 * 2 ** ((pitch - 69 + 0.12) / 12))
            notes, score = detect_melody(wave)
            self.assertIn(pitch, [n.pitch for n in notes])
            self.assertGreater(score, 0.9)

    def test_gate_reduces_background_without_losing_pitch(self):
        x = example("melody")
        x[:RATE] = 0
        x += np.random.default_rng(8).normal(0, 0.004, len(x))
        clean = reduce_noise(x, 100)
        self.assertLess(np.std(clean[: RATE // 2]), np.std(x[: RATE // 2]) * 0.80)
        self.assertGreater(np.std(clean[2 * RATE :]), np.std(x[2 * RATE :]) * 0.72)
        np.testing.assert_array_equal(reduce_noise(x, 0), x)

    def test_silence_dc_unsupported_mode(self):
        for x in [np.zeros(RATE), np.ones(RATE) * 0.05]:
            with self.assertRaisesRegex(AudioError, "silent"):
                analyze(x)
        with self.assertRaisesRegex(AudioError, "mode"):
            analyze(example("melody"), "bad")

    def test_stereo_resampling_and_clamping(self):
        source = io.BytesIO()
        with wave.open(source, "wb") as f:
            f.setsampwidth(2)
            f.setnchannels(2)
            f.setframerate(48000)
            f.writeframes(
                np.tile(np.array([8192, 16384], dtype="<i2"), 48000).tobytes()
            )
        x = read_audio(source.getvalue())
        self.assertEqual(len(x), RATE)
        np.testing.assert_allclose(x, 0.375)
        x[0] = 3
        self.assertAlmostEqual(read_audio(write_audio(x))[0], 1, places=4)

    def test_wav_boundaries_and_malformed_headers(self):
        for payload in (
            b"",
            b"OggS",
            b"RIFFxxxxWAVE",
            write_audio(np.zeros(120)),
            write_audio(np.zeros(LIMIT + 1)),
            write_audio(np.zeros(RATE))[:-24],
        ):
            with self.assertRaises(AudioError):
                read_audio(payload)
        self.assertEqual(len(read_audio(write_audio(np.zeros(LIMIT)))), LIMIT)

    def test_sustain_and_short_tail(self):
        for length in (6615, 22051, 88203):
            x = np.zeros(length, dtype=np.float32)
            x[-100:] = np.linspace(0, 0.65, 100)
            data = analyze(x, "rhythm").data()
            p = Project.parse(
                dict(
                    data,
                    style="air",
                    snap=0,
                    strength=0,
                    levels={k: 100 for k in VOICES},
                ),
                x,
            )
            self.assertLess(p.notes[-1].start, p.duration)
            self.assertEqual(len(reduce_noise(x)), length)


class ScoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.x = example("melody")
        cls.options = settings(cls.x)
        cls.p = Project.parse(cls.options, cls.x)
        cls.parts = arrange(cls.p)

    def test_validation_checks_list_bounds_types_and_timing(self):
        note = {"start": 0, "duration": 50, "pitch": 65, "velocity": 96}
        for key, value in [
            ("notes", [note, note]),
            ("notes", []),
            ("notes", [note] * 241),
            ("notes", [dict(note, pitch=144)]),
            ("notes", [dict(note, start=8000)]),
            ("notes", [dict(note, duration=-1)]),
            ("notes", [dict(note, velocity=False)]),
            ("scale", []),
            ("snap", 1.5),
            ("tonic", 24),
            ("strength", True),
            ("style", {}),
            ("levels", {}),
            ("bpm", 300),
        ]:
            with self.subTest(key=key), self.assertRaises(AudioError):
                Project.parse({**self.options, key: value}, self.x)

    def test_every_enabled_part_contributes(self):
        self.assertEqual(set(self.parts), set(VOICES))
        for k, notes in self.parts.items():
            self.assertTrue(notes, k)
            self.assertTrue(
                all(n.start >= 0 and n.start + n.duration <= 8000 for n in notes)
            )
        off = replace(self.p, levels={k: 100 if k == "cello" else 0 for k in VOICES})
        self.assertEqual(list(arrange(off)), ["cello"])

    def test_snap_moves_backing_but_never_source(self):
        notes = [Note(0, 190, 60, 100), Note(519, 120, 64, 100)]
        exact = replace(self.p, notes=notes, bpm=120, snap=100)
        parts = arrange(exact)
        self.assertEqual(parts["drum"][1].start, 500)
        self.assertEqual(parts["source"][1].start, 519)
        self.assertEqual(arrange(replace(exact, snap=0))["drum"][1].start, 519)

    def test_styles_and_harmony_change_the_arrangement(self):
        self.assertNotEqual(
            arrange(replace(self.p, tonic=8))["guitar"], self.parts["guitar"]
        )
        self.assertNotEqual(
            arrange(replace(self.p, style="pulse"))["drum"], self.parts["drum"]
        )
        self.assertNotEqual(
            arrange(replace(self.p, style="air"))["flute"], self.parts["flute"]
        )

    def test_midi_has_matching_multitrack_timing_and_no_stuck_notes(self):
        f = mido.MidiFile(file=io.BytesIO(midi(self.p, self.parts)))
        self.assertEqual(f.type, 1)
        self.assertAlmostEqual(f.length, 8, places=3)
        self.assertEqual([t.name for t in f.tracks[1:]], list(VOICES))
        for t in f.tracks:
            playing = set()
            for msg in t:
                if msg.type == "note_on":
                    self.assertNotIn(msg.note, playing)
                    playing.add(msg.note)
                if msg.type == "note_off":
                    playing.remove(msg.note)
            self.assertFalse(playing)

    def test_mix_matches_stem_sum_and_preview(self):
        y, stems = render(self.p, self.parts, self.x, True)
        preview, _ = render(self.p, self.parts, self.x, False)
        self.assertLessEqual(float(np.abs(y).max()), 0.931)
        np.testing.assert_allclose(sum(stems.values()), y, atol=1e-6)
        np.testing.assert_array_equal(preview, y)

    def test_muted_recording_never_exported(self):
        project = replace(self.p, levels={**self.p.levels, "source": 0})
        parts = arrange(project)
        y, stems = render(project, parts, self.x, True)
        with zipfile.ZipFile(io.BytesIO(bundle(project, parts, y, stems))) as z:
            self.assertNotIn("stems/source.wav", z.namelist())
            self.assertEqual(z.read("mix.wav"), write_audio(y))
            self.assertTrue(z.read("arrangement.mid").startswith(b"MThd"))
            self.assertNotIn(
                "source",
                {
                    row[0]
                    for row in csv.reader(z.read("parts.csv").decode().splitlines())
                },
            )
            self.assertIsNone(z.testzip())
