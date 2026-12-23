"""Multi-section performances share the existing renderer, score and MIDI codec."""

import contextlib
import io
import json
import struct
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

import numpy as np
import soundfile as sf

from app import app
from gugak.__main__ import main
from gugak.catalog import INDEX, PROGRAM
from gugak.export import midi
from gugak.listen import Tone
from gugak.play import TAIL, perform
from gugak.score import Score
from gugak.song import VERSION, Song
from studio.midi_io import decode_midi
from studio.score import SR, ScoreError

HEAD = {"Origin": "http://localhost", "X-Sorieum": "1"}


def score():
    return Score(
        1611,
        [
            Tone(90, 620, 61, 85, [-31, 0, 25], [], 90),
            Tone(824, 763, 65, 82, [], [], 95),
        ],
        92,
        title="첫 소절",
    )


def parts(*scores, gap=370):
    return {
        "version": VERSION,
        "title": "이어서",
        "sections": [{"score": s.data(), "gap": gap} for s in scores],
    }


class SongTests(unittest.TestCase):
    def setUp(self):
        self.a = score()
        self.b = replace(
            self.a,
            title="다음 소절",
            instrument="haegeum",
            bpm=124,
            rhythm="semachi",
            ensemble="group",
        )
        self.song = Song.parse(parts(self.a, self.b))

    def test_gap_and_final_tail_are_counted_once(self):
        self.assertEqual(self.song.duration, 1611 * 2 + 370)
        result, events = self.song.render()
        self.assertEqual(
            result.shape, (round((self.song.duration + TAIL) * SR / 1000), 2)
        )
        self.assertTrue(np.isfinite(result).all())
        self.assertGreater(len(events), 4)
        self.assertLessEqual(float(abs(result).max()), 0.981)
        for start in [0, 1981]:
            self.assertGreater(
                abs(
                    result[
                        round(SR * (start + 100) / 1000) : round(
                            SR * (start + 710) / 1000
                        )
                    ]
                ).max(),
                0.07,
            )

    def test_one_section_renders_identically(self):
        actual, _ = Song.parse(parts(self.b)).render()
        np.testing.assert_array_equal(actual, perform(self.b).mix())

    def test_gap_longer_than_reverb_is_quiet(self):
        data, _ = Song.parse(parts(self.a, self.b, gap=3000)).render()
        self.assertFalse(np.any(data[round(SR * 3.4) : round(SR * 4.5)]))

    def test_project_keeps_expression_but_no_recording_or_unknown_fields(self):
        raw = parts(self.a, self.b)
        raw["unrelated"] = "discard"
        raw["sections"][0]["source"] = "voice"
        song = Song.parse(raw)
        document = json.loads(song.export("project"))
        self.assertEqual(document, self.song.data())
        self.assertEqual(Song.parse(document), self.song)
        raw["sections"][1]["score"]["audio"] = "do not include"
        with self.assertRaisesRegex(ScoreError, "2번째"):
            Song.parse(raw)

    def test_limits_and_invalid_late_sections(self):
        invalid = parts(self.a, self.b)
        invalid["sections"][1]["score"]["notes"][0]["start"] = 2000
        for raw in [
            {},
            parts(),
            invalid,
            parts(*[self.a] * 9),
            parts(self.a, gap=True),
            parts(self.a, gap=4001),
            parts(self.a, gap=-1),
            parts(*[replace(self.a, duration=30000)] * 6, gap=1),
            parts(
                *[
                    replace(
                        self.a,
                        duration=30000,
                        notes=[
                            replace(self.a.notes[0], start=i * 100, duration=60)
                            for i in range(201)
                        ],
                    )
                ]
                * 6,
                gap=0,
            ),
        ]:
            with self.assertRaises(ScoreError):
                Song.parse(raw)
        song = Song.parse(parts(*[replace(self.a, duration=30000)] * 6, gap=0))
        self.assertEqual(song.duration, 180000)
        self.assertEqual(len(Song.parse(parts(*[self.a] * 8)).sections), 8)

    def test_silent_section_reports_its_position(self):
        off = replace(self.a, mix={"lead": 0})
        with self.assertRaisesRegex(ScoreError, "2번째"):
            Song.parse(parts(self.a, off)).render()

    def test_all_audio_formats_keep_title_and_credits(self):
        for ext in ["wav", "flac", "mp3"]:
            blob = self.song.export(ext)
            with sf.SoundFile(io.BytesIO(blob)) as reader:
                self.assertEqual(reader.channels, 2)
                self.assertEqual(reader.samplerate, SR)
                self.assertAlmostEqual(
                    len(reader) / SR, (self.song.duration + TAIL) / 1000, places=3
                )
                if ext != "mp3":
                    self.assertEqual(reader.title, self.song.title)
                    for key in ["gayageum", "haegeum", "janggu"]:
                        self.assertIn(INDEX[key]["url"], reader.comment)
                else:
                    self.assertTrue(blob.startswith(b"ID3"))

    def test_midi_marks_tempo_patch_and_section_boundaries(self):
        f = decode_midi(self.song.export("mid"))
        self.assertAlmostEqual(f.length, self.song.duration / 1000, delta=0.002)
        at = 0
        markers = []
        programs = []
        tempos = []
        sounding = {}
        for m in f:
            at += m.time
            if m.type == "marker":
                markers.append((round(at, 3), m.text))
            if m.type == "program_change" and m.channel == 0:
                programs.append((round(at, 3), m.program))
            if m.type == "set_tempo":
                tempos.append(m.tempo)
            if m.type in ("note_on", "note_off"):
                key = (m.channel, m.note)
                sounding[key] = sounding.get(key, 0) + (
                    1 if m.type == "note_on" else -1
                )
                self.assertGreaterEqual(sounding[key], 0)
        self.assertEqual(markers, [(0, "1. 첫 소절"), (1.981, "2. 다음 소절")])
        self.assertEqual(
            programs, [(0, PROGRAM["gayageum"]), (1.981, PROGRAM["haegeum"])]
        )
        self.assertEqual(tempos, [round(60000000 / 92), round(60000000 / 124 * 2 / 3)])
        self.assertFalse(any(sounding.values()))
        self.assertFalse(any(m.type == "marker" for m in decode_midi(midi(self.a))))

    def test_api_checks_every_section_before_export(self):
        c = app.test_client()
        raw = self.song.data()

        def post(kind, data=raw):
            return c.post("/api/hum/song/" + kind, headers=HEAD, json=data)

        self.assertEqual(c.post("/api/hum/song/check", json=raw).status_code, 403)
        check = post("check").get_json()
        self.assertEqual(check["duration"], self.song.duration)
        self.assertIn("국립국악원", check["credit"])
        self.assertEqual(check["song"], raw)
        self.assertEqual(post("project").get_json(), raw)
        with post("play") as response:
            data = response.data
            size = struct.unpack("<I", data[:4])[0]
            meta = json.loads(data[4 : 4 + size])
            self.assertTrue(meta["song"])
            self.assertEqual(meta["buses"], ["lead"])
            self.assertEqual(len(data), 4 + size + 4 * meta["frames"])
        self.assertEqual(post("wav").mimetype, "audio/wav")
        self.assertEqual(post("mid").data[:4], b"MThd")
        self.assertEqual(post("pack").status_code, 404)
        raw["sections"][-1]["score"]["instrument"] = "?"
        self.assertEqual(post("wav").status_code, 422)

    def test_cli_reopens_a_project_preserves_inputs_and_never_copies_audio(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        files = [tmp / "처음.hum.json", tmp / "끝.hum.json"]
        for f, s in zip(files, [self.a, self.b], strict=True):
            f.write_text(json.dumps({**s.data(), "audio": "omitted"}))
        inputs = [p.read_bytes() for p in files]
        out = tmp / "연주.song.json"
        args = ["--join", *map(str, files), "--gap", "370", "--title", "이어서", "-o"]
        with (
            contextlib.redirect_stdout(io.StringIO()),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            main(args + [str(out)])
            self.assertEqual(json.loads(out.read_bytes()), self.song.data())
            main(["--song", str(out), "-o", str(tmp / "mix.flac")])
            self.assertEqual((tmp / "mix.flac").read_bytes()[:4], b"fLaC")
            for options in [
                args + [str(files[1]), "--force"],
                args + [str(out), "--with-hum", "--force"],
                ["--song", str(out), "-o", str(out), "--force"],
                ["--song", str(out), "-o", str(tmp / "bad.zip")],
            ]:
                with self.assertRaises(SystemExit):
                    main(options)
        self.assertEqual(inputs, [p.read_bytes() for p in files])
