"""Studio integration tests, including offline notation and a local sound check."""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import tempfile
import threading
import unittest
import zipfile
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch
from xml.etree.ElementTree import fromstring

import mido
import numpy as np
import soundfile as sf
from ruamel.yaml import YAML

from app import app
from gugak.listen import Tone
from gugak.score import Score
from studio.__main__ import main
from studio.arrange import arrange
from studio.compose import apply_lyrics, compose, fit_chords
from studio.examples import SCORES, example
from studio.export import archive, audio, export_take, notation, srt
from studio.interchange import from_hum, from_take, import_track, midi, ustx
from studio.korean import Syllable, pronunciation
from studio.notation import musicxml
from studio.patches import RANGES
from studio.render import Renderer, Take
from studio.score import SR, Bar, Chord, Level, Note, ScoreError, Song, settings
from studio.service import Studio
from studio.vocal import CREDIT, phone_times, phrases, split_phones, words

HEAD = {"Origin": "http://localhost", "X-Sorieum": "1"}


def mini(**opts):
    return Song(
        **settings({"tempo": 110, "title": "새벽길", **opts}),
        bars=(Bar("Cmaj7", "verse", 75),),
        notes=(
            Note(1, 4, 60, lyric="푸", word=True),
            Note(5, 3, 62, lyric="른"),
            Note(8, 6, 64, lyric="빛", word=True),
        ),
    )


def project(song):
    return json.loads(notation(song, "project"))


def sounds(song):
    t = np.arange(SR * 2) / SR
    signal = np.tile(np.sin(t * 440 * 2 * np.pi)[:, None], (1, 2)).astype("f")
    return Take(
        song, {"lead": 0.4 * signal, "piano": 0.12 * signal, "strings": 0.1 * signal}
    )


def hum():
    return Score(
        1610,
        [
            Tone(55, 550, 53, 85, [10, 15, -35], [60, 100, 70], 92),
            Tone(720, 480, 57, 71, [], [], 89),
        ],
        94,
        instrument="daegeum",
        rhythm="semachi",
    )


class Composition(unittest.TestCase):
    def test_all_examples_round_trip_the_entire_lead_through_midi(self):
        for name in SCORES:
            song = example(name)
            self.assertEqual(Song.parse(project(song), True), song)
            self.assertEqual(Song.parse(song.data(), True), song)
            data = midi(song)
            preview = import_track(data, None)
            self.assertEqual(preview["meter"], song.meter)
            self.assertEqual(preview["tempo"], song.tempo)
            self.assertIn("주선율", preview["tracks"][0]["title"])
            result = import_track(data, preview["tracks"][0]["id"])

            def line(s):
                return [(n.at, n.pitch, n.length, n.velocity) for n in s.notes]

            self.assertEqual(line(result), line(song))
            if song.lead == "singer":
                self.assertEqual(
                    [n.lyric for n in result.notes], [n.lyric for n in song.notes]
                )

    def test_korean_lyrics_meter_variations_and_transposition(self):
        raw = {
            "title": "여름",
            "lyrics": "[절]\n달이 떠오르면\n[후렴]\n바다를 건너+",
            "seed": 150,
            "meter": 3,
            "minor": True,
            "key": 4,
        }
        song = compose(raw)
        self.assertEqual(song, compose(raw))
        self.assertNotEqual(song.notes, compose({**raw, "seed": 19}).notes)
        self.assertEqual(len(song.bars), 8)
        self.assertEqual(song.notes[-1].lyric, "+")
        self.assertTrue(any(e.bus == "harmony" for e in arrange(song)))
        up = song.transpose(3)
        self.assertEqual(up.key, 7)
        self.assertEqual([n.pitch + 3 for n in song.notes], [n.pitch for n in up.notes])
        self.assertEqual(up.transpose(-3), song)
        self.assertEqual(song.notes, fit_chords(song).notes)

    def test_invalid_or_overly_fast_song_rejected_before_render(self):
        for raw in (
            {"lyrics": ""},
            {"lyrics": "라라" + "+" * 50},
            {"lyrics": "123가"},
            {"lyrics": "+우리"},
            {"lyrics": "가\n" * 25},
        ):
            with self.assertRaises(ScoreError):
                compose(raw)
        for changes in (
            {"tempo": True},
            {"lead": "banjo"},
            {"version": 42},
            {"meter": 2},
            {"mix": {"lead": {"level": 222}}},
        ):
            with self.assertRaises(ScoreError):
                Song.parse({**project(mini()), **changes})
        for changes in (
            {"lyric": "+"},
            {"lyric": "우산"},
            {"phonetic": "12"},
            {"length": 5},
            {"pitch": 44},
            {"curve": [-201]},
            {"vibrato": 200},
        ):
            data = project(mini())
            data["notes"][0].update(changes)
            with self.assertRaises(ScoreError):
                Song.parse(data, True)
        s = mini(tempo=192)
        with self.assertRaises(ScoreError):
            replace(s, notes=(Note(1, 1, 60),)).check(True)

    def test_singer_dictionary_rules_preserve_spelling_and_overrides(self):
        for code in range(0xAC00, 0xD7A4):
            self.assertEqual(Syllable.split(chr(code)).join(), chr(code))
        for word, sound in (
            ("국물", "궁물"),
            ("같이", "가치"),
            ("노을이", "노으리"),
            ("빛을", "비츨"),
            ("좋아", "조아"),
        ):
            notes = [Note(i, 1, 60, lyric=c) for i, c in enumerate(word)]
            self.assertEqual("".join(pronunciation(notes)), sound)
            self.assertEqual("".join(n.lyric for n in notes), word)
        song = apply_lyrics(mini(), "빛을 봐")
        self.assertEqual([n.pitch for n in song.notes], [60, 62, 64])
        self.assertEqual(
            pronunciation([replace(song.notes[0], phonetic="빈"), *song.notes[1:]])[0],
            "빈",
        )
        with self.assertRaises(ScoreError):
            apply_lyrics(song, "빛")

    def test_phone_lengths_and_syllable_sustain(self):
        lex = {"강": ("g", "a", "NG"), "가": ("g", "a")}
        notes = [
            Note(0, 4, 60, lyric="강"),
            Note(4, 2, 62, lyric="+"),
            Note(6, 3, 64, lyric="가"),
        ]
        self.assertEqual(
            split_phones(notes, lex), [("g", "a"), ("a", "NG"), ("g", "a")]
        )
        units = words(notes, 0.15, lex)
        times = phone_times(units, np.ones(sum(len(x.phones) for x in units)) * 15)
        self.assertEqual(sum(times), sum(u.frames for u in units))
        self.assertGreater(min(times), 0)
        grouped = list(phrases(notes, 0.15, max_seconds=0.65))
        self.assertEqual([a for a, n in grouped], [0, 4, 6])
        self.assertTrue(all(ns[0].at == 0 and ns[0].lyric != "+" for a, ns in grouped))

    def test_chord_inversions_and_optional_manual_tracks(self):
        self.assertEqual(Chord.parse("D♭maj7/F").name(), "C#maj7/F")
        raw = project(mini())
        bar = raw["bars"][0]
        manual = {"at": 2, "pitch": 67, "length": 6, "velocity": 78}
        bar["parts"] = {"piano": [], "haegeum": [manual]}
        song = Song.parse(raw)
        events = arrange(song)
        self.assertFalse(any(e.patch == "piano" for e in events))
        self.assertEqual(
            [
                (e.at, e.length, e.velocity, e.bus)
                for e in events
                if e.patch == "haegeum"
            ],
            [(2, 6, 78, "gugak")],
        )
        self.assertEqual(song.transpose(2).bars[0].parts["haegeum"][0].pitch, 69)
        for bad in (
            {"at": 6},
            {"at": 15},
            {"at": 0, "pitch": 20},
            {"at": 11, "length": 0},
        ):
            bar["parts"]["haegeum"] = [manual, {**manual, **bad}]
            with self.assertRaises(ScoreError):
                Song.parse(raw)

    def test_editable_desk_for_every_patch_and_valid_channel_pairs(self):
        raw = project(mini(lead="danso"))
        raw["bars"][0]["parts"] = {
            k: [{"at": 1, "length": 2, "pitch": (lo + hi) // 2, "velocity": 66}]
            for k, (lo, hi) in RANGES.items()
        }
        s = Song.parse(raw, True)
        self.assertEqual({e.patch for e in arrange(s) if e.bus != "lead"}, set(RANGES))
        pairs = set()
        file = mido.MidiFile(file=io.BytesIO(midi(s)), charset="utf-8")
        for tr in file.tracks[1:]:
            port = next(m.port for m in tr if m.type == "midi_port")
            channel = next(m.channel for m in tr if m.type == "note_on")
            if channel != 9:
                self.assertNotIn((port, channel), pairs)
                pairs.add((port, channel))
        self.assertGreater(len(pairs), 15)
        self.assertEqual(len(fromstring(musicxml(s)).findall("part")), len(RANGES) + 1)


class Interchange(unittest.TestCase):
    def test_score_imports_do_not_include_source_audio(self):
        s = from_hum({"score": {**hum().data(), "audio": "private"}})
        self.assertEqual((s.meter, s.lead), (3, "daegeum"))
        self.assertEqual([n.pitch for n in s.notes], [65, 69])
        self.assertEqual(s.notes[0].curve, (8, 12, -27))
        self.assertNotIn(b"private", notation(s, "project"))
        self.assertEqual(s, Song.parse(project(s)))
        old = from_take(
            {
                "mode": "melody",
                "notes": [{"start": 550, "duration": 250, "pitch": 68, "velocity": 94}],
            }
        )
        self.assertEqual(old.notes[0].pitch, 68)
        with self.assertRaises(ScoreError):
            from_take({"mode": "rhythm", "notes": [{}]})

    def test_long_unicode_name_and_malformed_midi(self):
        title = "샘물이흐르는골짜기" * 8
        self.assertEqual(import_track(midi(mini(title=title)), 1).notes[0].pitch, 60)
        broken = b"MThd\x00\x00\x00\x06\x00\x01\x00\x01\x01\xe0MTrk"
        for data in (
            b"sound",
            broken,
            broken + b"\x00\x00\x00\x01\x9f",
            broken + b"\xff" * 2000,
        ):
            with self.assertRaises(ScoreError):
                import_track(data, None)

    def test_ustx_timing_and_subtitles(self):
        s = mini()
        score = YAML(typ="safe", pure=True).load(ustx(s, 2250))
        self.assertIn(CREDIT, score["comment"])
        self.assertEqual(score["wave_parts"][0]["relative_path"], "backing.wav")
        self.assertEqual(
            [n["position"] for n in score["voice_parts"][0]["notes"]], [120, 600, 960]
        )
        self.assertIn("푸른 빛", srt(s).decode())
        for fn in (ustx, srt):
            with self.assertRaises(ScoreError):
                fn(mini(lead="violin"))

    def test_musicxml_crossbar_ties_and_voice_lengths(self):
        s = replace(
            mini(),
            bars=(Bar("A7/C#", "verse", 40), Bar("Dm", "chorus", 76)),
            notes=(Note(14, 7, 62, lyric="강"),),
        )
        sheet = fromstring(musicxml(s, False))
        self.assertEqual(len(sheet.findall("part")), 1)
        self.assertEqual(len(sheet.findall(".//lyric/text")), 1)
        self.assertTrue(sheet.findall(".//tie[@type='start']"))
        self.assertTrue(sheet.findall(".//tie[@type='stop']"))
        for m in sheet.findall("part/measure"):
            self.assertEqual(sum(int(n.text) for n in m.findall("note/duration")), 16)

    def test_cli_import_preserves_input_and_writes_musicxml(self):
        with (
            tempfile.TemporaryDirectory() as folder,
            contextlib.redirect_stdout(io.StringIO()),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            src = Path(folder) / "비.hum.json"
            src.write_text(json.dumps(hum().data()), encoding="utf-8")
            with self.assertRaises(SystemExit):
                main(["--project", str(src), "-o", str(src), "--force"])
            target = src.with_suffix(".musicxml")
            main(["--project", str(src), "-o", str(target)])
            self.assertIn("산조대금", target.read_text(encoding="utf-8"))


class Mixing(unittest.TestCase):
    def test_solo_does_not_silence_backing_and_offsets_remain_aligned(self):
        s = mini()
        take = sounds(s)
        levels = {**s.mix, "lead": Level(100, -100, False, True)}
        out = take.mix(levels)
        np.testing.assert_allclose(out[:, 0], take.stems["lead"][:, 0])
        self.assertFalse(out[:, 1].any())
        backing = take.stems["piano"] + take.stems["strings"]
        np.testing.assert_allclose(take.mix(levels, True), backing)
        with self.assertRaises(ScoreError):
            take.mix({name: Level(mute=True) for name in s.mix})

    def test_credit_only_lists_the_corresponding_tracks(self):
        raw = project(mini(lead="haegeum"))
        raw["bars"][0]["parts"]["danso"] = [
            {"at": 5, "pitch": 74, "length": 4, "velocity": 89}
        ]
        s = Song.parse(raw)
        take = sounds(s)
        for bus, keys in (
            (None, ("해금", "단소")),
            ("lead", ("해금",)),
            ("backing", ("단소",)),
            ("strings", ()),
        ):
            for fmt in ("flac", "wav"):
                with sf.SoundFile(io.BytesIO(audio(take.mix(), s, fmt, bus=bus))) as f:
                    for key in ("해금", "단소"):
                        self.assertEqual(key in f.comment, key in keys)
                    self.assertEqual("공공누리" in f.comment, bool(keys))
        data = export_take(take, s, "mp3")
        self.assertTrue(data.startswith(b"ID3"))
        self.assertIn("국립국악원".encode("utf-16-le"), data[:6000])

    def test_zip_singer_credits_timing_and_no_phantom_backing(self):
        s = mini()
        take = sounds(s)
        for only_lead in (False, True):
            if only_lead:
                take = Take(s, {"lead": take.stems["lead"]})
            data = b"".join(archive(take, s))
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                self.assertIsNone(z.testzip())
                self.assertIn(CREDIT, z.read("README.txt").decode())
                self.assertEqual(
                    Song.parse(json.loads(z.read("project.sorieum.json"))), s
                )
                self.assertEqual("backing.wav" in z.namelist(), not only_lead)
                self.assertEqual(b"backing.wav" in z.read("vocals.ustx"), not only_lead)
                with sf.SoundFile(io.BytesIO(z.read("stems/01-lead.wav"))) as f:
                    self.assertEqual(f.artist, CREDIT)
                    self.assertEqual(f.frames, take.count)
                    self.assertEqual(f.subtype, "PCM_24")

    def test_unavailable_optional_assets_leave_sheet_export_operational(self):
        with tempfile.TemporaryDirectory() as folder:
            renderer = Renderer(Path(folder))
            self.assertFalse(any(renderer.status().values()))
            with self.assertRaises(ScoreError):
                renderer.render(mini())
            self.assertTrue(notation(mini(), "mid").startswith(b"MThd"))

    @unittest.skipUnless(
        os.environ.get("TEST_STUDIO_ASSETS") == "1", "Optional sound libraries"
    )
    def test_local_assets_dispatch_real_singer_korean_and_orchestral_parts(self):
        r = Renderer()
        stages = set()
        for song in (mini(), from_hum({"score": hum().data()})):
            take = r.render(song, lambda name, *_: stages.add(name))
            self.assertGreater(np.std(take.stems["lead"]), 0.005)
            self.assertGreater(np.std(take.mix(exclude_vocal=True)), 0.002)
            self.assertTrue(np.isfinite(take.mix()).all())
            self.assertEqual({len(a) for a in take.stems.values()}, {take.count})
            self.assertLessEqual(np.max(abs(take.mix())), 0.981)
        self.assertEqual(stages, {"orchestra", "mix", "vocal"})
        self.assertGreater(r.singer.cached.cache_info().currsize, 0)
        r.clear()
        self.assertEqual(r.singer.cached.cache_info().currsize, 0)


class HeldRenderer:
    def __init__(self):
        self.open = threading.Event()
        self.ready = threading.Event()
        self.cleared = threading.Event()
        self.worker = None

    def check(self, song):
        song.check(True)

    def clear(self):
        self.cleared.set()

    def render(self, song, report, check):
        self.worker = threading.current_thread()
        report("orchestra", 1, 4)
        self.ready.set()
        if not self.open.wait(3):
            raise AssertionError("test stalled")
        check()
        return sounds(song)


class Service(unittest.TestCase):
    def setUp(self):
        self.r = HeldRenderer()
        self.studio = Studio(self.r, 60)
        self.client = app.test_client()
        hook = patch("studio.service.studio", self.studio)
        hook.start()
        self.addCleanup(hook.stop)

    def tearDown(self):
        self.r.open.set()
        if self.r.worker:
            self.r.worker.join(3)
        if self.studio.timer:
            self.studio.timer.cancel()

    def post(self, url, **data):
        return self.client.post(
            "/api/studio/" + url, json=data, headers=HEAD, buffered=True
        )

    def start(self):
        result = self.post("render", song=project(mini()))
        self.assertEqual(result.status_code, 202)
        self.assertTrue(self.r.ready.wait(3))
        return result.json["token"]

    def release(self):
        self.r.open.set()
        self.r.worker.join(3)
        self.assertFalse(self.r.worker.is_alive())

    def test_only_one_job_can_render_cancel_and_restart(self):
        token = self.start()
        self.assertEqual(self.post("render", song=project(mini())).status_code, 429)
        self.assertEqual(self.post("status", token="missing").status_code, 422)
        self.assertEqual(self.post("status", token="가").status_code, 422)
        self.assertEqual(
            self.post("status", token=token).json["stages"]["orchestra"], [1, 4]
        )
        self.assertEqual(self.post("listen/lead", token=token).status_code, 422)
        self.post("cancel", token=token)
        self.release()
        self.assertEqual(self.post("status", token=token).json["state"], "cancelled")
        self.assertEqual(self.post("listen/lead", token=token).status_code, 422)
        self.r.ready.clear()
        next_token = self.start()
        self.release()
        self.assertNotEqual(token, next_token)
        self.assertEqual(self.post("status", token=token).status_code, 422)
        self.assertEqual(self.post("status", token=next_token).json["state"], "done")

    def test_expiry_forgets_audio(self):
        self.studio.lifetime = 0.08
        token = self.start()
        self.release()
        self.assertTrue(self.r.cleared.wait(2))
        self.assertEqual(self.post("status", token=token).status_code, 422)

    def test_stale_files_rejected_but_rename_and_levels_preserve_render(self):
        token = self.start()
        self.release()
        self.assertEqual(self.post("listen/piano", token=token).data[:4], b"RIFF")
        self.assertEqual(self.post("listen/bass", token=token).status_code, 422)
        raw = project(mini())
        raw["title"] = "가는 길"
        raw["mix"]["strings"]["mute"] = True
        self.assertEqual(
            self.post("file/flac", song=raw, token=token).data[:4], b"fLaC"
        )
        raw["tempo"] += 1
        self.assertEqual(self.post("file/wav", song=raw, token=token).status_code, 422)
        self.assertEqual(self.post("file/xml", song=raw).status_code, 200)

    def test_origin_and_malformed_input(self):
        for path in ("edit/example", "render", "cancel", "file/wav"):
            self.assertEqual(
                self.client.post(
                    "/api/studio/" + path,
                    json={},
                    headers={**HEAD, "Origin": "https://example.org"},
                ).status_code,
                403,
            )
        self.assertEqual(self.post("edit/midi", data="!").status_code, 422)
        self.assertEqual(
            self.post(
                "edit/midi", data=base64.b64encode(b"Not a MIDI file").decode()
            ).status_code,
            422,
        )
        self.assertEqual(self.post("edit/example", name=[]).status_code, 422)
        self.assertEqual(self.post("edit/hum", score=hum().data()).status_code, 200)
        self.assertEqual(
            self.post("render", song=project(example("empty"))).status_code, 422
        )


class SingAlong(unittest.TestCase):
    def test_legato_at_micro_releases_and_rests_between_words(self):
        tune = Score(
            2150,
            [
                Tone(130, 260, 55, 81, [5, 9, 15], [], 95),
                Tone(465, 625, 59, 90, [], [], 100),
                Tone(1550, 440, 64, 90, [], [], 90),
            ],
            100,
        )
        song = from_hum({"score": tune.data()})
        self.assertEqual(len(song.notes), 3)
        self.assertEqual(song.notes[0].end, song.notes[1].at)
        self.assertLess(song.notes[1].end, song.notes[2].at)
        from studio.songwriting import sing_along

        result = sing_along(song, "우리", True)
        self.assertEqual([n.lyric for n in result.notes], ["우", "+", "리"])
        self.assertEqual(result.notes[0].curve, song.notes[0].curve)
        self.assertEqual(result.lead, "singer")
        self.assertIn("gayageum", result.bars[0].parts)
        self.assertEqual(Song.parse(project(result)), result)
        self.assertEqual(Song.parse(result.data()), result)
        with self.assertRaises(ScoreError):
            sing_along(song, "나", False)
        with self.assertRaises(ScoreError):
            sing_along(song, "안녕하세요", False)

    def test_fitting_preserves_an_edited_desk_and_splits_at_barlines(self):
        from studio.songwriting import sing_along

        s = replace(
            mini(lead="geomungo"),
            bars=(Bar("C", "verse", 60), Bar("G", "verse", 67)),
            notes=(Note(14, 5, 40), Note(19, 3, 45)),
        )
        song = sing_along(s, "너와", True)
        self.assertEqual([n.pitch for n in song.notes], [52, 57])
        self.assertEqual(song.bars[0].parts["geomungo"][0].length, 2)
        self.assertEqual(song.bars[1].parts["geomungo"][0].length, 3)
        self.assertEqual(song.bars[0].parts["geomungo"][0].pitch, 40)
        self.assertEqual(song.notes[1].at, s.notes[1].at)
        again = replace(song, lead="geomungo")
        with self.assertRaises(ScoreError):
            sing_along(again, "우리", True)
        self.assertEqual(sing_along(again, "우리", False).bars, song.bars)

    def test_imported_high_melody_moves_as_a_whole(self):
        s = Score(
            1440,
            [Tone(110, 500, 71, 82, [], [], 98), Tone(620, 420, 78, 90, [], [], 93)],
            110,
            instrument="danso",
            register="up",
        )
        song = from_hum({"score": s.data()})
        self.assertEqual([n.pitch for n in song.notes], [71, 78])
