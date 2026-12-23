"""Exercise the actual transcription and recorded instruments. No network or mic."""

from __future__ import annotations

import base64
import contextlib
import io
import json
import struct
import tempfile
import unittest
import zipfile
from dataclasses import replace
from pathlib import Path

import mido
import numpy as np
import soundfile as sf

from app import app
from gugak.__main__ import main, read_file
from gugak.arrange import Event, arrange
from gugak.catalog import INDEX, LICENSE, RANGES
from gugak.example import TUNES, example
from gugak.export import archive, audio, midi, preview, project
from gugak.listen import Tone, transcribe
from gugak.play import TAIL, perform
from gugak.sampler import monitor_bank, source, voice
from gugak.score import DRUMS, Score
from gugak.service import SLOTS
from process_audio import RATE, AudioError
from studio.score import SR, ScoreError

HEAD = {"Origin": "http://localhost", "X-Sorieum": "1"}


def sine(hz, seconds=0.45, level=0.32):
    x = np.arange(round(seconds * RATE)) / RATE
    return (np.sin(2 * np.pi * hz * x) * level).astype("f")


def excerpt():
    return Score(
        2150,
        [
            Tone(90, 600, 55, 82, [-52, 0, 7, 19, -13], [42, 90, 110, 96, 48], 89),
            Tone(710, 310, 60, 90, [], [], 96),
            Tone(1130, 800, 62, 92, [-47, 12, -21, 14, 1], [], 90),
        ],
        96,
        title="처마 끝",
    )


def packet(data):
    n = struct.unpack("<I", data[:4])[0]
    return json.loads(data[4 : 4 + n]), np.frombuffer(data[4 + n :], dtype="<i2")


class Humming(unittest.TestCase):
    def test_three_full_exercises_are_recovered_from_audio(self):
        for key, (_, speed, notes) in TUNES.items():
            with self.subTest(tune=key):
                heard = transcribe(example(key))
                self.assertEqual(
                    [n.pitch for n in heard.notes], [p for p, _ in notes if p]
                )
                if key != "ripple":
                    self.assertEqual(heard.bpm, speed)
                self.assertGreater(heard.notes[0].start, 280)
                self.assertFalse(heard.clipped)
                score = Score(heard.duration, heard.notes, heard.bpm)
                self.assertEqual(Score.parse(json.loads(project(score))), score)

    def test_low_and_high_voice_octaves_noise_and_repeated_articulation(self):
        gap = sine(0, 0.14)
        x = np.concatenate([gap, sine(110), gap, sine(110), gap, sine(880), gap])
        x += np.random.default_rng(984).normal(0, 0.009, len(x))
        heard = transcribe(x)
        self.assertEqual([n.pitch for n in heard.notes], [45, 45, 81])
        for n, ms in zip(heard.notes, [140, 730, 1320]):
            self.assertAlmostEqual(n.start, ms, delta=32)
            self.assertAlmostEqual(n.duration, 450, delta=55)
            self.assertGreater(n.certainty, 90)

    def test_slowly_changing_motor_tone_does_not_split_the_example(self):
        tune = example("wind")
        t = np.arange(len(tune)) / RATE
        hiss = np.random.default_rng(128).standard_normal(len(t))
        expected = [p for p, _ in TUNES["wind"][2] if p]
        for hz in (81, 98, 115, 140, 210):
            with self.subTest(hz=hz):
                fan = np.cos(2 * np.pi * (hz * t + 1.35 * t**2))
                noisy = (tune + np.std(tune) * (0.34 * fan + 0.12 * hiss)).astype("f")
                original = noisy.copy()
                heard = transcribe(noisy)
                self.assertEqual([note.pitch for note in heard.notes], expected)
                np.testing.assert_array_equal(noisy, original)

    def test_a_sustained_low_hum_survives_the_moving_noise_floor(self):
        gap = sine(0, 1.0)
        voice = np.concatenate([gap, sine(110, 6.0), gap])
        voice += sine(169, 8.0, 0.035)
        notes = transcribe(voice).notes
        self.assertEqual([note.pitch for note in notes], [45])
        self.assertAlmostEqual(notes[0].start, 1000, delta=35)
        self.assertAlmostEqual(notes[0].duration, 6000, delta=65)

    def test_loud_second_harmonic_preserves_the_quiet_fundamental(self):
        for key in (49, 57, 60, 64, 67):
            hz = 440 * 2 ** ((key - 69) / 12)
            voice = sine(hz, level=0.07) + sine(hz * 2, level=0.37)
            original = voice.copy()
            notes = transcribe(voice).notes
            self.assertEqual([n.pitch for n in notes], [key])
            self.assertEqual(notes[0].duration, 450)
            np.testing.assert_array_equal(voice, original)

    def test_real_octave_leaps_are_not_pulled_towards_a_previous_note(self):
        gap = sine(0, 0.12)
        high = sine(880)
        low = sine(440, level=0.09) + sine(880, level=0.46)
        take = np.concatenate([low, gap, high, gap, low, gap, high])
        self.assertEqual([n.pitch for n in transcribe(take).notes], [69, 81, 69, 81])

    def test_asymmetric_vibrato_retains_the_note_centre_and_the_bend(self):
        t = np.arange(RATE) / RATE
        offset = 0.58 * np.exp(-(((t - 0.52) / 0.32) ** 4))
        frequency = 220 * 2 ** (offset / 12)
        take = np.sin(np.cumsum(frequency) * 2 * np.pi / RATE).astype("f") * 0.3
        (note,) = transcribe(take).notes
        self.assertEqual(note.pitch, round(57 + float(np.median(offset))))
        self.assertGreater(max(note.curve) - min(note.curve), 20)

    def test_30_seconds_with_vibrato_keeps_contour_and_expression(self):
        t = np.arange(30 * RATE) / RATE
        hz = 220 * 2 ** (0.42 * np.sin(2 * np.pi * 5 * t) / 12)
        x = (0.35 + 0.09 * np.sin(t * 4)) * np.sin(np.cumsum(hz) * (2 * np.pi / RATE))
        heard = transcribe(x.astype("f"))
        self.assertEqual(heard.duration, 30000)
        self.assertEqual(len(heard.notes), 1)
        n = heard.notes[0]
        self.assertEqual(n.pitch, 57)
        self.assertLess(min(n.curve), -25)
        self.assertGreater(max(n.curve), 25)
        self.assertGreater(max(n.levels) - min(n.levels), 20)
        self.assertEqual(
            Score.parse(Score(heard.duration, heard.notes, 90).data()).notes,
            heard.notes,
        )

    def test_performance_keeps_its_pitches_on_quiet_input_and_low_rumble(self):
        x = example("spring")
        t = np.arange(len(x)) / RATE
        interference = (
            np.sin(t * 60 * 2 * np.pi)
            + 0.68 * np.sin(t * 120 * 2 * np.pi)
            + 0.4 * np.sin(t * 180 * 2 * np.pi)
        )
        for signal in (
            x * 0.012,
            x + x.std() * 0.32 * interference / interference.std(),
        ):
            self.assertEqual(
                [n.pitch for n in transcribe(signal.astype("f")).notes],
                [pitch for pitch, _ in TUNES["spring"][2] if pitch],
            )

    def test_room_option_limits_reflections_without_mutating_the_recording(self):
        from scipy.signal import oaconvolve

        signal = example("spring")
        ir = np.random.default_rng(4820).normal(size=RATE) * np.exp(
            -np.arange(RATE) * 13 / RATE
        )
        ir *= 0.53 / np.linalg.norm(ir)
        ir[:116] = 0
        ir[0] = 1
        take = oaconvolve(signal, ir)[: len(signal)].astype("f")
        before = take.copy()
        expected = [p for p, _ in TUNES["spring"][2] if p]
        self.assertEqual([n.pitch for n in transcribe(take, room=True).notes], expected)
        np.testing.assert_array_equal(take, before)
        self.assertEqual(transcribe(take), transcribe(take, room=False))

    def test_room_keeps_repeated_attacks_with_real_rests(self):
        gap = sine(0, 0.14)
        signal = np.concatenate([gap, sine(110), gap, sine(110), gap, sine(262), gap])
        self.assertEqual(
            [n.pitch for n in transcribe(signal, room=True).notes], [45, 45, 60]
        )
        with self.assertRaises(AudioError):
            transcribe(np.zeros(RATE), room=True)

    def test_silence_noise_and_clipping(self):
        for x in (
            np.zeros(RATE),
            np.random.default_rng(109).normal(0, 0.05, RATE),
            sine(60),
        ):
            with self.assertRaises(AudioError):
                transcribe(x)
        self.assertTrue(transcribe(np.clip(sine(330, 1, 2), -1, 1)).clipped)

    def test_long_audio_needs_selection_and_stereo_is_resampled(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "long.wav"
            x = np.zeros((48000 * 32, 2), "f")
            x[-48000:, 1] = np.sin(2 * np.pi * 440 * np.arange(48000) / 48000)
            sf.write(path, x, 48000)
            with self.assertRaises(ScoreError):
                read_file(path)
            for a, b in ((-1, 1), (31, 31), (32, 1), (30, 0.1)):
                with self.assertRaises(ScoreError):
                    read_file(path, a, b)
            taken = read_file(path, 31, 1)
            self.assertEqual(len(taken), RATE)
            self.assertEqual(transcribe(taken).notes[0].pitch, 69)


class KoreanScore(unittest.TestCase):
    def test_invalid_shape_timing_range_and_choices(self):
        for change in [
            {"duration": 30001},
            {"version": 1},
            {"bpm": True},
            {"notes": []},
            {"instrument": "piano"},
            {"rhythm": ["free"]},
            {"mix": {"lead": 101}},
            {"beat": 2500},
            {"notes": [None]},
        ]:
            with self.assertRaises(ScoreError):
                Score.parse({**excerpt().data(), **change})
        for field, value in [
            ("pitch", 35),
            ("duration", 39),
            ("start", 900),
            ("style", "open"),
            ("curve", [201]),
            ("levels", [56] * 100),
            ("certainty", 1.0),
        ]:
            raw = excerpt().data()
            raw["notes"][0][field] = value
            with self.assertRaises(ScoreError):
                Score.parse(raw)

    def test_shift_moves_a_whole_phrase_and_preserves_personal_timing(self):
        s = replace(excerpt(), instrument="danso")
        self.assertGreaterEqual(s.shift(), 12)
        events = arrange(s)
        self.assertEqual(
            {e.pitch - n.pitch for n, e in zip(s.notes, events)}, {s.shift()}
        )
        self.assertEqual([e.start for e in events], [90, 710, 1130])
        self.assertTrue(events[0].curve)
        self.assertEqual(arrange(replace(s, register="same"))[0].pitch, 55)
        self.assertFalse(arrange(replace(s, expression=0))[0].curve)
        self.assertFalse(
            arrange(replace(s, notes=[replace(s.notes[0], style="plain")]))[0].curve
        )

    def test_snap_reserves_room_even_for_fast_passages(self):
        notes = [Tone(i * 40, 40, 56 + i % 3, 77, [], [], 80) for i in range(240)]
        for bpm in [45, 204]:
            for rhythm in ("semachi", "none"):
                s = Score(9600, notes, bpm, beat=-1720, snap=100, rhythm=rhythm)
                fixed = s.timed()
                self.assertEqual(len(fixed), 240)
                self.assertEqual([n.start for n in fixed], list(range(0, 9600, 40)))
                self.assertTrue(all(t.duration >= 40 for t in fixed))

    def test_jangdan_first_beat_and_response(self):
        plain = excerpt()
        self.assertEqual({e.bus for e in arrange(plain)}, {"lead"})
        both = arrange(replace(plain, ensemble="pair"))
        self.assertEqual({e.bus for e in both}, {"lead", "reply"})
        for rhythm, beats in (("semachi", 3), ("gutgeori", 4), ("jajinmori", 4)):
            s = replace(plain, ensemble="group", rhythm=rhythm, beat=210)
            e = arrange(s)
            self.assertEqual(
                {a.bus for a in e}, {"lead", "reply", "base", "drums", "metal"}
            )
            self.assertEqual(min(a.start for a in e if a.patch == "janggu"), 300)
            file = mido.MidiFile(file=io.BytesIO(midi(s)), charset="utf8")
            meter = next(m for m in file.tracks[0] if m.type == "time_signature")
            self.assertEqual((meter.numerator, meter.denominator), (beats * 3, 8))
        free = arrange(replace(plain, rhythm="free"))
        self.assertEqual(next(e.start for e in free if e.bus == "drums"), 90)

    def test_early_anchor_keeps_the_remaining_strokes_of_the_first_cycle(self):
        s = replace(excerpt(), beat=-210, rhythm="semachi", ensemble="group")
        events = arrange(s)
        self.assertGreaterEqual(min(e.start for e in events), 0)
        self.assertEqual(next(e.start for e in events if e.patch == "janggu"), 505)

    def test_beat_tracker_locks_to_a_moving_pulse_but_preserves_the_take(self):
        periods = 600 * (1 + 0.11 * np.cos(np.arange(25) * 0.63))
        onset = np.rint(np.r_[0, np.cumsum(periods)] + 320).astype(int)
        notes = [Tone(int(t), 400, 62, 85, [], [], 100) for t in onset]
        song = Score(
            int(onset[-1]) + 450, notes, 100, rhythm="gutgeori", ensemble="group"
        )
        moving = replace(song, follow=True)

        def downbeats(s):
            return np.array([e.start for e in arrange(s) if e.patch == "jwago"])

        ref = onset[::4]
        self.assertLess(np.mean(abs(downbeats(moving) - ref)), 20)
        self.assertGreater(np.mean(abs(downbeats(song) - ref)), 35)
        self.assertEqual(
            [e.start for e in arrange(moving) if e.bus == "lead"], onset.tolist()
        )
        self.assertEqual(downbeats(moving)[0], onset[0])
        self.assertEqual(Score.parse(moving.data()), moving)
        ticks = replace(moving, snap=100).timed()
        self.assertTrue(all(abs(n.start - t) < 35 for n, t in zip(ticks, onset)))
        fixed = replace(moving, notes=notes[:3])
        self.assertEqual(fixed.clock().at(2), fixed.anchor + 2 * fixed.pulse)

    def test_midi_notes_pitch_bends_and_reset(self):
        score = excerpt()
        file = mido.MidiFile(file=io.BytesIO(midi(score)), charset="utf8")
        time = 0
        played = []
        wheels = []
        for msg in file:
            time += msg.time
            if msg.type == "note_on":
                played.append((msg.note, round(1000 * time)))
            if msg.type == "pitchwheel":
                wheels.append(msg.pitch)
        self.assertEqual(played, [(55, 90), (60, 710), (62, 1130)])
        self.assertLess(min(wheels), 0)
        self.assertGreater(max(wheels), 0)
        self.assertEqual(wheels[-1], 0)
        self.assertAlmostEqual(time, score.duration * 0.001, delta=0.002)


class RecordedSamples(unittest.TestCase):
    def test_integrity_offsets_labels_and_all_monitor_banks(self):
        self.assertEqual(set(INDEX), set(RANGES) | DRUMS)
        for key, meta in INDEX.items():
            data = source(key)
            self.assertFalse(data.flags.writeable)
            self.assertEqual(sum(row[3] for row in meta["slices"]), len(data))
            self.assertIn("gugak.go.kr", meta["url"])
            if key in RANGES:
                bank, pcm = packet(monitor_bank(key))
                self.assertEqual(bank["rate"], 32000)
                self.assertEqual(sum(n for _, n, _ in bank["notes"]), len(pcm))
                self.assertTrue(
                    all(0 <= loop < count for _, count, loop in bank["notes"])
                )

    def test_real_note_centres_agree_with_the_played_semitone(self):
        # Independent harmonic summation on the sounding portion of each patch.
        for key, (low, high) in RANGES.items():
            for pitch in (low, (low + high) // 2, high):
                wave, pre = voice(Event("lead", key, 0, 750, pitch, 86))
                x = wave[pre + round(SR * 0.06) : pre + round(SR * 0.42)]
                spectrum = abs(np.fft.rfft(x * np.hanning(len(x)), n=SR))
                cents = np.arange(-200, 201)
                hz = 440 * 2 ** ((pitch - 69) / 12)
                partial = hz * 2.0 ** (cents[:, None] / 1200) * np.arange(1, 17)
                harmonics = np.interp(
                    partial, np.arange(len(spectrum)), spectrum, left=0, right=0
                )
                error = cents[np.argmax((harmonics**1.5).sum(axis=1))]
                self.assertLess(abs(error), 30, (key, pitch, error))

    def test_held_wind_and_bowed_loops_dont_decay_to_silence(self):
        for key in ("danso", "haegeum", "ajaeng", "piri", "daegeum"):
            y, start = voice(
                Event("lead", key, 0, 6100, RANGES[key][1], 88, "slide", (-120, 0, 10))
            )
            self.assertGreater(len(y), SR * 6)
            self.assertGreater(float(np.std(y[5 * SR : 6 * SR])), 0.008)
            self.assertLess(abs(y[-1]), 1e-5)
            self.assertGreater(start, 0)

    def test_ensemble_is_stereo_reproducible_and_independent_of_optional_assets(self):
        s = replace(excerpt(), ensemble="group", rhythm="gutgeori")
        take = perform(s)
        y = take.mix()
        self.assertEqual(y.shape, (round(SR * (s.duration + TAIL) / 1000), 2))
        self.assertTrue(np.isfinite(y).all())
        self.assertLessEqual(abs(y).max(), 0.981)
        self.assertGreater(np.std(y[:, 0] - y[:, 1]), 1e-3)
        np.testing.assert_allclose(perform(s).mix(), y, atol=1e-6)
        with self.assertRaises(ScoreError):
            take.mix(sine(220))
        with self.assertRaises(ScoreError):
            perform(replace(s, mix=dict.fromkeys(s.mix, 0))).mix()
        self.assertGreater(np.std(take.mix(sine(220, 2.15)) - y), 0.01)

    def test_planar_preview_and_export_formats_have_source_information(self):
        s = replace(excerpt(), instrument="haegeum")
        take = perform(s)
        h, pcm = packet(b"".join(preview(take)))
        self.assertEqual(h["buses"], ["lead"])
        self.assertIn(LICENSE, h["credit"])
        self.assertEqual(h["rate"], SR)
        self.assertEqual(len(pcm), 2 * h["frames"])
        np.testing.assert_allclose(
            pcm[: h["frames"]] / 32767, take.stems["lead"][:, 0], atol=2e-5
        )
        for fmt in ("wav", "mp3", "flac"):
            data = audio(take.mix(), s, take.events, fmt)
            if fmt == "mp3":
                self.assertIn("국립국악원".encode("utf-16-le"), data[:4096])
            with sf.SoundFile(io.BytesIO(data)) as f:
                self.assertEqual(f.channels, 2)
                self.assertEqual(f.samplerate, SR)
                if fmt != "mp3":
                    self.assertEqual(f.subtype, "PCM_24")
                    self.assertIn("해금", f.comment)

    def test_zip_contains_aligned_dry_mixer_stems_without_a_voice_file(self):
        s = replace(excerpt(), ensemble="group", rhythm="semachi")
        take = perform(s)
        with zipfile.ZipFile(io.BytesIO(b"".join(archive(take)))) as z:
            self.assertIsNone(z.testzip())
            self.assertIn("국립국악원", z.read("README.txt").decode())
            self.assertNotIn("audio", json.loads(z.read("project.hum.json")))
            self.assertEqual(Score.parse(json.loads(z.read("project.hum.json"))), s)
            self.assertEqual(
                {n for n in z.namelist() if n.endswith(".wav")},
                {"mix.wav", *(f"stems/{k}.wav" for k in take.stems)},
            )
            for name in z.namelist():
                if name.endswith(".wav"):
                    self.assertEqual(
                        sf.info(io.BytesIO(z.read(name))).frames,
                        len(take.stems["lead"]),
                    )


class HumService(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def test_end_to_end_local_api(self):
        data = self.client.get("/api/hum/example/ripple").data
        payload = {"audio": base64.b64encode(data).decode()}
        response = self.client.post("/api/hum/listen", headers=HEAD, json=payload)
        self.assertEqual(response.status_code, 200)
        score = response.json["score"]
        self.assertEqual(len(score["notes"]), 15)
        self.assertNotIn("audio", score)
        result = self.client.post("/api/hum/play", headers=HEAD, json={"score": score})
        info, _ = packet(result.data)
        self.assertEqual(len(info["notes"]), 15)
        result.close()
        for kind in ["project", "mid", "wav"]:
            out = self.client.post(
                "/api/hum/file/" + kind, headers=HEAD, json={"score": score}
            )
            self.assertEqual(out.status_code, 200)
            self.assertIn("attachment", out.headers["Content-Disposition"])
            self.assertNotIn(payload["audio"][:100].encode(), out.data)

    def test_room_is_optional_strict_and_not_part_of_the_saved_score(self):
        wav = self.client.get("/api/hum/example/wind").data
        payload = {"audio": base64.b64encode(wav).decode()}
        for value, expected in ((False, 200), (True, 200), (1, 422), ("yes", 422)):
            response = self.client.post(
                "/api/hum/listen", headers=HEAD, json={**payload, "room": value}
            )
            self.assertEqual(response.status_code, expected)
            if expected == 200:
                self.assertNotIn("room", response.json["score"])
                self.assertEqual(len(response.json["score"]["notes"]), 37)

    def test_origin_rejected_before_audio_processing(self):
        for url in ("listen", "check", "monitor", "play", "file/mid"):
            for headers in ({}, {**HEAD, "Origin": "https://example.org"}):
                self.assertEqual(
                    self.client.post(
                        "/api/hum/" + url, json={}, headers=headers
                    ).status_code,
                    403,
                )
        for path, body in (
            ("listen", {"audio": "!"}),
            ("monitor", {"instrument": "singer"}),
            ("check", {"score": {}}),
        ):
            self.assertEqual(
                self.client.post(
                    "/api/hum/" + path, headers=HEAD, json=body
                ).status_code,
                422,
            )

    def test_abandoned_stream_releases_its_slot(self):
        def play():
            return self.client.post(
                "/api/hum/play",
                headers=HEAD,
                json={"score": excerpt().data()},
                buffered=False,
            )

        a = play()
        b = play()
        try:
            self.assertEqual(a.status_code, 200)
            self.assertEqual(b.status_code, 200)
            self.assertEqual(play().status_code, 429)
        finally:
            a.close()
            b.close()
        self.assertTrue(SLOTS.acquire(blocking=False))
        SLOTS.release()

    def test_command_line_refuses_overwrite_and_mixes_only_on_request(self):
        with (
            tempfile.TemporaryDirectory() as d,
            contextlib.redirect_stdout(io.StringIO()),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            path = Path(d) / "연주.hum.json"
            main(["--example", "spring", "--instrument", "geomungo", "-o", str(path)])
            self.assertNotIn("audio", json.loads(path.read_text(encoding="utf-8")))
            with self.assertRaises(SystemExit):
                main(["--example", "wind", "-o", str(path)])
            self.assertEqual(
                json.loads(path.read_text(encoding="utf-8"))["instrument"], "geomungo"
            )
            dest = Path(d) / "듣기.mp3"
            with self.assertRaises(SystemExit):
                main(["--project", str(path), "--with-hum", "-o", str(dest)])
            self.assertFalse(dest.exists())
            main(["--project", str(path), "-o", str(dest)])
            self.assertTrue(dest.read_bytes().startswith(b"ID3"))
