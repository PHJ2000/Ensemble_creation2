"""Rehearsal timing, recording isolation and export checks with synthetic audio."""

import base64
import hashlib
import io
import json
import unittest
import wave
import zipfile
from dataclasses import replace

import mido
import numpy as np
from test_music import settings
from test_web import HEADERS

from app import app
from demo import example
from g_midi import PPQ, Practice, Project, arrange, bundle, midi, practice_wav, render
from process_audio import RATE, AudioError, write_audio


def samples(data):
    with wave.open(io.BytesIO(data), "rb") as wav:
        assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (
            2,
            2,
            RATE,
        )
        return np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").reshape(
            -1, 2
        )


def onsets(track):
    at = 0
    notes = []
    active = set()
    for msg in track:
        at += msg.time
        if msg.type == "note_on" and msg.velocity:
            assert msg.note not in active
            active.add(msg.note)
            notes.append(at)
        if msg.type == "note_off":
            active.remove(msg.note)
    assert not active
    return notes


class Rehearsal(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.x = example("melody")
        cls.options = settings(cls.x)
        cls.project = Project.parse(cls.options, cls.x)
        cls.body = {
            "project": cls.options,
            "audio": base64.b64encode(write_audio(cls.x)).decode(),
        }

    def post(self, kind, **changes):
        return app.test_client().post(
            "/api/render/" + kind, json=self.body | changes, headers=HEADERS
        )

    def test_count_at_extreme_and_fractional_tempos(self):
        for bpm in (50, 137, 200):
            for beats in (4, 8):
                with self.subTest(bpm=bpm, beats=beats):
                    p = replace(self.project, bpm=bpm)
                    opts = Practice(beats)
                    tracks = arrange(p)
                    audio = samples(practice_wav(p, tracks, len(self.x), opts))
                    lead = round(beats * 60 * RATE / bpm)
                    start = round(p.notes[0].start * RATE / 1000)
                    self.assertEqual(len(audio), lead + len(self.x) - start)
                    self.assertLessEqual(int(np.max(np.abs(audio))), 31130)
                    for i in range(beats):
                        a = round(i * 60 * RATE / bpm)
                        b = round((i + 1) * 60 * RATE / bpm)
                        self.assertGreater(np.max(np.abs(audio[a : a + 200])), 5000)
                        self.assertFalse(np.any(audio[a + 1300 : b]))
                    self.assertTrue(np.any(audio[lead : lead + 200]))
                    score = mido.MidiFile(file=io.BytesIO(midi(p, tracks, opts)))
                    entries = {track.name: onsets(track) for track in score.tracks}
                    self.assertNotIn("source", entries)
                    self.assertEqual(
                        entries["count-in"], list(range(0, beats * PPQ, PPQ))
                    )
                    self.assertEqual(entries["guitar"][0], beats * PPQ)
                    self.assertAlmostEqual(score.length, len(audio) / RATE, delta=0.002)
                    self.assertEqual(
                        len({sum(m.time for m in t) for t in score.tracks}), 1
                    )

    def test_click_continues_only_when_requested(self):
        tracks = arrange(self.project)
        raw = midi(self.project, tracks, Practice(4, True))
        score = mido.MidiFile(file=io.BytesIO(raw))
        beats = onsets(score.tracks[1])
        self.assertGreater(len(beats), 4)
        self.assertEqual(beats, list(range(0, len(beats) * PPQ, PPQ)))

    def test_backing_independent_of_recording_and_source_gain(self):
        # Keep the edited score fixed and completely replace the waveform.
        signal = example("rhythm")
        encoded = base64.b64encode(write_audio(signal)).decode()
        changed = self.options | {"levels": self.options["levels"] | {"source": 0}}
        for kind in ("practice", "practice-midi", "mix"):
            base = self.post(kind)
            altered = self.post(kind, audio=encoded, project=changed)
            self.assertEqual((base.status_code, altered.status_code), (200, 200))
            self.assertEqual(base.data == altered.data, kind != "mix")

    def test_zip_stable_matches_http_and_hashes(self):
        options = {"beats": 8, "click": True}
        data = self.post("pack", practice=options).data
        self.assertEqual(data, self.post("pack", practice=options).data)
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            self.assertIsNone(z.testzip())
            names = []
            for line in z.read("SHA256SUMS.txt").decode().splitlines():
                digest, name = line.split("  ")
                self.assertEqual(hashlib.sha256(z.read(name)).hexdigest(), digest)
                names.append(name)
            self.assertCountEqual(names + ["SHA256SUMS.txt"], z.namelist())
            for suffix, kind in (("wav", "practice"), ("mid", "practice-midi")):
                self.assertEqual(
                    z.read("practice/backing." + suffix),
                    self.post(kind, practice=options).data,
                )
            timing = json.loads(z.read("settings.json"))["practice"]
            self.assertEqual(timing["downbeat_frame"], 4 * RATE)
            self.assertEqual(timing["downbeat_tick"], 8 * PPQ)
            self.assertTrue(timing["click"])
            mix = samples(z.read("mix.wav")).astype(np.int32)
            stems = [
                samples(z.read(n)).astype(np.int32)
                for n in names
                if n.startswith("stems/")
            ]
            self.assertLessEqual(np.max(np.abs(sum(stems) - mix)), len(stems) // 2 + 1)

    def test_source_only_has_no_phantom_practice_track(self):
        p = replace(
            self.project, levels=dict.fromkeys(self.project.levels, 0) | {"source": 80}
        )
        tracks = arrange(p)
        with self.assertRaisesRegex(AudioError, "noBacking"):
            practice_wav(p, tracks, len(self.x))
        with self.assertRaisesRegex(AudioError, "noBacking"):
            midi(p, tracks, Practice())
        mix, stems = render(p, tracks, self.x, True)
        with zipfile.ZipFile(io.BytesIO(bundle(p, tracks, mix, stems))) as z:
            self.assertIsNone(json.loads(z.read("settings.json"))["practice"])
            self.assertFalse(any(n.startswith("practice/") for n in z.namelist()))

    def test_invalid_options(self):
        for value in (
            None,
            [],
            {"beats": True},
            {"beats": 6},
            {"beats": 4.0},
            {"click": 1},
            {"click": "false"},
            {"other": 1},
        ):
            response = self.post("practice", practice=value)
            self.assertEqual(response.status_code, 422)
            self.assertEqual(response.json["error"], "settings")
        self.assertEqual(self.post("practice").status_code, 200)
