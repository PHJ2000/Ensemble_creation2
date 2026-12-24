"""The multitrack desk reuses the supplied recordings and the existing arranger."""

import base64
import io
import json
import struct
import unittest
from dataclasses import replace
from functools import lru_cache
from itertools import pairwise
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

import numpy as np
import soundfile as sf

from app import app
from gugak.alignment import align_percussion, follow
from gugak.band import MAX_LAYERS, Band, Layer, bus, options
from gugak.band_export import export, midi, project
from gugak.band_play import Tracks, foreground_gain, position, preview_keys
from gugak.example import example
from gugak.lineup import excerpts
from gugak.listen import tempo, transcribe
from gugak.parts import Plan, recommend
from gugak.play import TAIL
from gugak.pulse import measured
from gugak.sampler import attack_advance, voice
from gugak.score import Score
from gugak.service import SLOTS
from process_audio import RATE, write_audio
from studio.midi_io import decode_midi
from studio.score import SR, ScoreError

HEAD = {"Origin": "http://localhost", "X-Sorieum": "1"}


@lru_cache
def recording(key="wind"):
    return example(key)[: 4 * RATE]


@lru_cache
def take(key="wind"):
    heard = transcribe(recording(key))
    return Score(heard.duration, heard.notes, heard.bpm, title=key, rhythm="gutgeori")


def arrange():
    return recommend(Band.from_score(take()), {"chooseLead": True})


def independent():
    lead = Band.from_score(take())
    return replace(
        lead,
        layers=(
            *lead.layers,
            Layer("haegeum", "take", take("spring"), pan=30),
            Layer("ajaeng", "take", take("ripple"), pan=-30),
        ),
    )


def wav(data):
    signal, rate = sf.read(io.BytesIO(data), dtype="float32")
    assert rate == SR and signal.shape[1] == 2
    return signal


class Layers(unittest.TestCase):
    def test_empty_track_is_silent_and_keeps_its_row_before_the_lead(self):
        item = Layer("haegeum", "take", take("spring"))
        rows = (Layer("gayageum", "empty"), item, Layer("jing", "empty"))
        band = Band.parse(Band("미리 녹음하기", rows).data())
        self.assertIsNone(band.lead)
        self.assertEqual(band.reference, item.score)
        self.assertEqual(band.audible, [1])
        plan = Plan.make(band)
        self.assertEqual(plan.parts[0], [])
        self.assertEqual(plan.parts[2], [])
        self.assertTrue(plan.parts[1])
        self.assertIn("02 해금".encode(), midi(plan))
        tracks = Tracks.render(plan)
        self.assertFalse(np.any(tracks.audio["lead"]))
        self.assertTrue(np.any(tracks.mix()))
        self.assertEqual(Band.parse(json.loads(project(band))), band)
        with self.assertRaises(ScoreError):
            recommend(band, {})

    def test_empty_slot_cannot_shadow_a_recording_or_mute_the_band(self):
        band = Band("대기", (Layer("gayageum", "empty"), Layer("janggu", "empty")))
        for overrides in (
            {"score": take()},
            {"solo": True},
            {"mute": True},
            {"locked": True},
            {"offset": 5},
            {"role": "beat"},
            {"sync": "first"},
        ):
            with self.subTest(overrides):
                changed = replace(band.layers[1], **overrides)
                with self.assertRaises(ScoreError):
                    Band.parse(replace(band, layers=(band.layers[0], changed)).data())

    def test_filling_one_slot_leaves_the_leads_voice_and_rhythm_alone(self):
        lead = Layer("haegeum", "lead", replace(take(), rhythm="none"))
        band = Band("기존 주선율", (lead, Layer("piri", "empty")))
        result = recommend(band, {"fill": [1]})
        self.assertEqual(result.layers[0], lead)
        self.assertEqual(Plan.make(result).parts[0], Plan.make(band).parts[0])

    def test_fill_only_user_selected_vacancies_and_keep_every_recorded_part(self):
        band = independent()
        rows = (
            band.layers[0],
            Layer("janggu", "empty"),
            band.layers[1],
            Layer("geomungo", "empty", gain=41, pan=-50),
            band.layers[2],
            Layer("geomungo", "empty"),
            Layer("jing", "empty"),
        )
        band = replace(band, layers=rows)
        result = recommend(band, {"fill": [1, 3, 5]})
        self.assertEqual([r.patch for r in rows], [r.patch for r in result.layers])
        for i in [0, 2, 4, 6]:
            self.assertEqual(result.layers[i], rows[i])
        self.assertEqual(result.layers[3].gain, 41)
        self.assertEqual(result.layers[3].pan, -50)
        self.assertEqual(result.layers[3].role, result.layers[5].role)
        self.assertEqual(result.layers[1].role, "beat")
        for invalid in (
            [],
            None,
            True,
            {},
            [0],
            [2],
            [1, 1],
            [False],
            [1, 7],
            [-1],
            [[]],
        ):
            with self.assertRaises(ScoreError):
                recommend(band, {"fill": invalid})

    def test_recommended_desks_have_distinct_clocks(self):
        plan = Plan.make(arrange())
        self.assertGreaterEqual(len(plan.parts), 5)
        self.assertTrue(all(plan.parts))
        self.assertEqual(
            [n.start for n in take().notes], [e.start for e in plan.parts[0]]
        )
        self.assertGreaterEqual(
            len({tuple(e.start for e in part) for part in plan.parts}), 4
        )
        for i, part in enumerate(plan.parts):
            self.assertEqual({e.bus for e in part}, {bus(i)})
            self.assertEqual({e.patch for e in part}, {plan.band.layers[i].patch})

    def test_toggle_backing_keeps_takes_and_ignores_solo_on_paused_parts(self):
        band = recommend(independent(), {})
        rows = list(band.layers)
        rows[3] = replace(rows[3], solo=True)
        on = replace(band, layers=tuple(rows))
        off = replace(on, accompany=False)
        self.assertEqual(on.audible, [3])
        self.assertEqual(off.audible, [0, 1, 2])
        self.assertEqual(Plan.make(on).parts[:3], Plan.make(off).parts[:3])
        self.assertFalse(any(Plan.make(off).parts[3:]))
        self.assertTrue(np.any(Tracks.render(Plan.make(off)).mix()))
        copy = Band.parse(json.loads(project(off)))
        self.assertEqual(replace(copy, accompany=True), on)
        legacy = on.data()
        del legacy["accompany"]
        self.assertEqual(Band.parse(legacy), on)
        with self.assertRaises(ScoreError):
            Band.parse(dict(legacy, accompany=1))

    def test_independent_takes_keep_their_notes_and_survive_recommendation(self):
        band = independent()
        locked = Layer("danso", "held", locked=True)
        old = replace(band, layers=(*band.layers, locked, Layer("yanggeum", "mirror")))
        result = recommend(old, {"rhythm": "free", "chooseLead": True})
        self.assertEqual(result.layers[1:4], old.layers[1:4])
        self.assertNotIn(old.layers[-1], result.layers)
        self.assertEqual(result.lead.notes, band.lead.notes)
        for layer, part in list(
            zip(result.layers, Plan.make(result).parts, strict=True)
        )[1:3]:
            self.assertEqual(
                [n.start for n in layer.score.notes], [e.start for e in part]
            )
        self.assertEqual(Band.parse(json.loads(project(result))), result)
        self.assertEqual(Band.parse(result.data()), result)

    def test_sync_is_nondestructive_and_offset_is_last(self):
        band = independent()
        layer = band.layers[1]
        for sync in ("first", "tempo", "fit"):
            other = replace(layer, sync=sync, offset=175)
            plan = Plan.make(replace(band, layers=(band.layers[0], other)))
            self.assertEqual(plan.parts[1][0].start, plan.parts[0][0].start + 175)
            if sync == "fit":
                self.assertAlmostEqual(
                    plan.parts[1][-1].end, plan.parts[0][-1].end + 175, delta=1
                )
            self.assertIs(other.score, layer.score)
        self.assertEqual(Plan.make(band).parts[1][0].start, layer.score.notes[0].start)

    def test_match_the_audible_span_after_quantizing_both_takes(self):
        main, other, _ = independent().layers
        main = replace(main, score=replace(main.score, snap=90, beat=90))
        other = replace(
            other, score=replace(other.score, snap=100, beat=-120), sync="fit"
        )
        plan = Plan.make(replace(independent(), layers=(main, other)))
        a, b = plan.parts
        self.assertEqual(len(b), len(other.score.notes))
        self.assertEqual(b[0].start, a[0].start)
        self.assertEqual(b[-1].end, a[-1].end)
        self.assertNotEqual(other.score.notes, other.score.timed())

    def test_preroll_crops_a_crossing_note_and_rejects_a_lost_track(self):
        band = independent()
        original = Plan.make(band).parts[1][0]
        delta = original.duration // 2
        layer = replace(band.layers[1], offset=-original.start - delta)
        cropped = Plan.make(replace(band, layers=(band.layers[0], layer))).parts[1]
        self.assertEqual(cropped[0].start, 0)
        self.assertEqual(cropped[0].pitch, original.pitch)
        self.assertEqual(cropped[0].duration, original.duration - delta)
        with self.assertRaises(ScoreError):
            Plan.make(
                replace(band, layers=(band.layers[0], replace(layer, offset=-5000)))
            )

    def test_focus_automates_backing_levels_without_editing_recorded_parts(self):
        original = arrange()
        band = replace(original, layers=(*original.layers, independent().layers[2]))
        plan = Plan.make(band)
        flat = Plan.make(replace(band, foreground=False))
        self.assertEqual(plan.parts, flat.parts)
        self.assertEqual(midi(plan), midi(flat))
        mixed, plain = Tracks.render(plan), Tracks.render(flat)
        keys, prior = preview_keys(plan), preview_keys(flat)
        for i, layer in enumerate(band.layers):
            a, b = mixed.audio[bus(i)], plain.audio[bus(i)]
            if layer.score:
                np.testing.assert_array_equal(a, b)
                self.assertEqual(keys[i], prior[i])
            else:
                self.assertLess(np.linalg.norm(a), np.linalg.norm(b))
                self.assertNotEqual(keys[i], prior[i])
        strength = foreground_gain(plan.parts[0], len(mixed.audio["lead"]))
        self.assertGreater(strength.max(), 0.5)
        self.assertEqual(strength[-1], 0)
        self.assertLess(np.abs(np.diff(strength)).max(), 0.01)

    def test_automatic_rhythm_reconsiders_a_previous_manual_choice(self):
        band = Band.from_score(replace(take(), rhythm="semachi"))
        self.assertEqual(recommend(band, {}).lead.rhythm, "semachi")
        self.assertNotEqual(recommend(band, {"rhythm": "auto"}).lead.rhythm, "semachi")
        self.assertEqual(recommend(band, {"rhythm": "none"}).lead.rhythm, "none")

    def test_picked_instruments_keep_order_and_use_each_line_once(self):
        band = independent()
        locked = Layer("jing", "beat", locked=True)
        band = replace(band, layers=(*band.layers, locked, Layer("piri", "mirror")))
        picked = [
            "gayageum25",
            "danso",
            "ajaeng",
            "piri",
            "haegeum",
            "daegeum",
            "yanggeum",
            "janggu",
        ]
        lineup = recommend(band, {"lineup": picked})
        self.assertEqual(lineup.layers[:4], band.layers[:4])
        self.assertEqual([p.patch for p in lineup.layers[4:]], picked)
        parts = Plan.make(lineup).parts
        for role in ("reply", "base", "held", "short", "share", "beat"):
            self.assertIn(role, [p.role for p in lineup.layers])
        for roles in (("share",), ("held", "short")):
            selected = [
                e.start
                for layer, part in zip(lineup.layers, parts, strict=True)
                if layer.role in roles
                for e in part
            ]
            self.assertEqual(sorted(selected), [e.start for e in parts[0]])
        for invalid in (
            [],
            ["unknown"],
            ["haegeum", "haegeum"],
            ["singer"],
            picked + ["jwago"],
            {},
            [3],
        ):
            with self.assertRaises(ScoreError):
                recommend(band, {"lineup": invalid})

    def test_no_repeat_or_loss_on_brief_or_irregular_phrases(self):
        lead = Plan.make(independent()).parts[0]
        for n in range(1, len(lead) + 1):
            for count in range(1, 12):
                sections = list(excerpts(lead[:n], count))
                self.assertEqual(len(sections), min(count, n))
                self.assertTrue(all(sections))
                self.assertEqual([e for part in sections for e in part], lead[:n])

    def test_muting_and_solo_leave_stems_intact(self):
        band = independent()
        layers = (
            band.layers[0],
            replace(band.layers[1], solo=True),
            replace(band.layers[2], mute=True),
        )
        take = Tracks.render(Plan.make(replace(band, layers=layers)))
        self.assertEqual(take.plan.band.audible, [1])
        self.assertEqual(len(take.audio), 3)
        np.testing.assert_allclose(take.mix(), take.layer(1), atol=0.001)
        self.assertGreater(np.max(abs(take.layer(2))), 0.001)
        self.assertEqual(len(decode_midi(midi(take.plan)).tracks), 2)
        other = replace(band, layers=tuple(replace(p, mute=True) for p in layers))
        with self.assertRaises(ScoreError):
            Tracks(Plan.make(other), take.audio).mix()
        with self.assertRaises(ScoreError):
            midi(Plan.make(other))

    def test_pan_does_not_modify_the_source(self):
        source = np.array([[0.15, 0.25]], dtype="float32")
        np.testing.assert_allclose(position(source, 100, 100), [[0, 0.4]], atol=1e-6)
        np.testing.assert_allclose(position(source, -100, 100), [[0.4, 0]], atol=1e-6)
        np.testing.assert_allclose(position(source, 0, 50), [[0.075, 0.125]])
        np.testing.assert_allclose(source, [[0.15, 0.25]])

    def test_twelve_independent_midi_channels_skip_percussion(self):
        band = Band.from_score(take())
        band = replace(
            band,
            layers=band.layers
            + tuple(
                Layer("haegeum", "mirror", offset=i * 15) for i in range(1, MAX_LAYERS)
            ),
        )
        plan = Plan.make(band)
        file = decode_midi(midi(plan))
        self.assertEqual(len(file.tracks), MAX_LAYERS + 1)
        channels = []
        for i, track in enumerate(file.tracks[1:]):
            self.assertTrue(track.name.startswith(f"{i + 1:02} "))
            notes = [m for m in track if m.type == "note_on"]
            self.assertEqual([m.note for m in notes], [e.pitch for e in plan.parts[i]])
            channels.append(notes[0].channel)
            self.assertEqual(len(notes), sum(m.type == "note_off" for m in track))
        self.assertEqual(len(set(channels)), MAX_LAYERS)
        self.assertNotIn(9, channels)

    def test_kit_is_shared_but_parts_keep_track_names(self):
        band = arrange()
        file = decode_midi(midi(Plan.make(band)))
        percs = [
            t
            for t in file.tracks
            if any(m.type == "note_on" and m.channel == 9 for m in t)
        ]
        self.assertGreaterEqual(len(percs), 2)
        self.assertEqual(len({t.name for t in percs}), len(percs))

    def test_stem_pack_is_aligned_and_has_no_input_recording(self):
        band = arrange()
        plan = Plan.make(band)
        take = Tracks.render(plan)
        package = b"".join(export(take, "pack"))
        with ZipFile(io.BytesIO(package)) as zf:
            self.assertIsNone(zf.testzip())
            self.assertEqual(
                json.loads(zf.read("project.band.json")), json.loads(project(band))
            )
            self.assertNotIn(b'"audio"', zf.read("project.band.json"))
            self.assertIn("국립국악원", zf.read("CREDITS.txt").decode())
            self.assertEqual(
                len(decode_midi(zf.read("tracks.mid")).tracks), len(band.layers) + 1
            )
            names = sorted(p for p in zf.namelist() if p.startswith("tracks/"))
            self.assertEqual(len(names), len(plan.parts))
            for i, name in enumerate(names):
                single = decode_midi(
                    zf.read(name.replace("tracks/", "midi/").replace(".wav", ".mid"))
                )
                self.assertEqual(len(single.tracks), 2)
                self.assertIn(f"{i + 1:02}", single.tracks[1].name)
                y = wav(zf.read(name))
                self.assertEqual(len(y), round((plan.duration + TAIL) * SR / 1000))
                self.assertTrue(np.any(y))
            np.testing.assert_allclose(wav(zf.read("mix.wav")), take.mix(), atol=2e-7)

    def test_optional_bank_is_never_required_for_the_base_desk(self):
        with (
            TemporaryDirectory() as home,
            patch.dict("os.environ", {"SORIEUM_ASSETS": home}),
        ):
            info = options()
            self.assertFalse(info["orchestra"])
            self.assertEqual(sum(p["ready"] for p in info["instruments"].values()), 13)
            with self.assertRaises(ScoreError):
                recommend(independent(), {"palette": "mixed"})
            self.assertGreaterEqual(len(Plan.make(arrange()).parts), 5)

    @unittest.skipUnless(options()["orchestra"], "optional local orchestra")
    def test_mixed_palette_has_credits_and_nonempty_stems(self):
        plan = Plan.make(recommend(independent(), {"palette": "mixed"}))
        self.assertIn("Versilian", plan.describe()["credit"])
        self.assertTrue(all(np.any(t) for t in Tracks.render(plan).audio.values()))


class BandAPI(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def post(self, kind, raw, headers=HEAD):
        return self.client.post("/api/hum/band/" + kind, json=raw, headers=headers)

    def test_overdubbing_one_shared_phrase_keeps_the_other_parts_unchanged(self):
        main = Band.from_score(take())
        old = replace(
            main,
            layers=(
                *main.layers,
                *(Layer(key, "share") for key in ("piri", "haegeum", "ajaeng")),
            ),
        )
        before = self.post("check", {"band": old.data()}).json
        band = before["band"]
        self.assertEqual(
            [row["section"] for row in band["layers"][1:]], [[0, 3], [1, 3], [2, 3]]
        )
        self.assertTrue(all(before["tracks"]))
        band["layers"][2].update(role="take", score=take("ripple").data())
        after = self.post("check", {"band": band}).json
        self.assertNotIn("section", after["band"]["layers"][2])
        self.assertNotEqual(after["tracks"][2], before["tracks"][2])
        saved = json.loads(self.post("project", {"band": after["band"]}).data)
        reopened = self.post("check", {"band": saved}).json
        for i in (0, 1, 3):
            self.assertEqual(before["tracks"][i], reopened["tracks"][i])
        for invalid in ([0, 0], [2, 2], [1, -1], [1, 12], [], [0, True], "x"):
            with self.subTest(invalid):
                saved["layers"][1]["section"] = invalid
                self.assertEqual(self.post("check", {"band": saved}).status_code, 422)

    def test_blank_project_saves_instruments_without_inventing_sound(self):
        band = Band("악기 먼저", (Layer("gayageum", "empty"), Layer("jing", "empty")))
        data = {"band": band.data()}
        self.assertEqual(self.post("check", data).json["tracks"], [[], []])
        self.assertEqual(json.loads(self.post("project", data).data), data["band"])
        for task in ("play", "recommend", "mid", "wav", "pack", "stem", "part"):
            with self.subTest(task):
                self.assertEqual(self.post(task, data).status_code, 422)

    def test_take_choices_match_single_lead_and_do_not_alter_the_score(self):
        uri = "/api/hum/listen"
        for key in ("spring", "ripple"):
            payload = {"audio": base64.b64encode(write_audio(recording(key))).decode()}
            original = self.client.post(uri, headers=HEAD, json=payload).json
            self.assertNotIn("suggestions", original)
            ranked = self.client.post(
                uri, headers=HEAD, json={**payload, "suggest": True}
            ).json
            self.assertEqual(ranked["score"], original["score"])
            choices = ranked["suggestions"]
            self.assertEqual(len(choices), 9)
            self.assertEqual(len(set(choices)), 9)
            self.assertEqual(
                choices[0],
                self.post(
                    "recommend", {"score": ranked["score"], "chooseLead": True}
                ).json["band"]["layers"][0]["patch"],
            )
        invalid = self.client.post(
            uri, headers=HEAD, json={**payload, "suggest": "true"}
        )
        self.assertEqual(invalid.status_code, 422)

    def test_recommend_preview_and_reopen(self):
        res = self.post("recommend", {"score": take().data()})
        self.assertEqual(res.status_code, 200)
        band = res.json["band"]
        play = self.post("play", {"band": band})
        payload = play.data
        play.close()
        (size,) = struct.unpack_from("<I", payload)
        info = json.loads(payload[4 : 4 + size])
        self.assertEqual(info["tracks"], res.json["tracks"])
        self.assertEqual(len(info["buses"]), len(band["layers"]))
        self.assertEqual(
            len(payload), 4 + size + 4 * info["frames"] * len(info["buses"])
        )
        self.assertEqual(self.post("project", {"band": band}).json, band)
        self.assertGreater(
            len(self.post("stem", {"band": band, "index": 2}).data), 1000
        )
        self.assertEqual(
            self.post("stem", {"band": band, "index": len(band["layers"])}).status_code,
            422,
        )

    def test_preview_only_transfers_changed_pcm_and_validates_reuse(self):
        def response(band, previous):
            with self.post("play", {"band": band.data(), "previous": previous}) as res:
                self.assertEqual(res.status_code, 200)
                data = res.data
                (size,) = struct.unpack_from("<I", data)
                return json.loads(data[4 : 4 + size]), data[4 + size :]

        band = independent()
        meta, full = response(band, [])
        self.assertEqual(meta["updated"], ["lead", "t1", "t2"])
        keys = meta["keys"]
        self.assertEqual(len(set(keys)), 3)
        identical, empty = response(replace(band, title="제목만 변경"), keys)
        self.assertFalse(identical["updated"])
        self.assertEqual(empty, b"")
        last = replace(band.layers[2], patch="danso")
        changed = replace(band, layers=(*band.layers[:2], last))
        meta, one = response(changed, keys)
        self.assertEqual(meta["updated"], ["t2"])
        self.assertEqual(len(full), 3 * len(one))
        _, rebuilt = response(changed, [])
        self.assertEqual(full[: 2 * len(one)] + one, rebuilt)
        reordered = replace(band, layers=(band.layers[0], *reversed(band.layers[1:])))
        new, data = response(reordered, keys)
        self.assertEqual(new["keys"], [keys[0], keys[2], keys[1]])
        self.assertEqual(data, b"")
        for bad in ([None], {}, True, ["x" * 64] * 13):
            with self.post("play", {"band": band.data(), "previous": bad}) as result:
                self.assertEqual(result.status_code, 422)

    def test_reject_invalid_or_cross_site_projects(self):
        self.assertEqual(self.post("check", {}, {}).status_code, 403)
        self.assertEqual(
            self.post(
                "check", {}, dict(HEAD, Origin="https://example.org")
            ).status_code,
            403,
        )
        self.assertEqual(self.post("unused", {}).status_code, 404)
        band = independent().data()
        for changes in [
            {"patch": "singer"},
            {"role": "lead"},
            {"mute": 1},
            {"gain": 121},
            {"sync": "skip"},
            {"pan": -101},
            {"offset": 6000},
            {"locked": "yes"},
            {"score": None},
            {"role": "mirror"},
        ]:
            value = independent().data()
            value["layers"][1].update(changes)
            self.assertEqual(
                self.post("check", {"band": value}).status_code, 422, changes
            )
        for layers in ([], band["layers"] * 5, [band["layers"][1]]):
            self.assertEqual(
                self.post("check", {"band": dict(band, layers=layers)}).status_code, 422
            )

    def test_explicit_voice_inclusion_validates_length_and_format(self):
        band = independent().data()
        out = self.post("wav", {"band": band})
        header = json.dumps({"band": band, "voice": 72}).encode()
        prefix = struct.pack("<I", len(header)) + header

        def send(data, kind="wav"):
            return self.client.post(
                "/api/hum/band/" + kind,
                data=data,
                content_type="application/octet-stream",
                headers=HEAD,
            )

        with_voice = send(prefix + write_audio(recording()))
        self.assertEqual(with_voice.status_code, 200)
        self.assertFalse(np.array_equal(wav(out.data), wav(with_voice.data)))
        self.assertEqual(
            send(prefix + write_audio(recording()[:RATE])).status_code, 422
        )
        for invalid in [b"", prefix, struct.pack("<I", 4000) + b"{}", b"abcd"]:
            self.assertIn(send(invalid).status_code, (400, 422))
        self.assertIn(send(prefix, "project").status_code, (400, 422))

    def test_releasing_an_unread_stream_allows_the_next_job(self):
        data = {"band": independent().data()}
        pending = [self.post("play", data) for _ in range(2)]
        try:
            self.assertEqual(self.post("check", data).status_code, 429)
        finally:
            for response in pending:
                response.close()
        self.assertEqual(self.post("check", data).status_code, 200)
        self.assertTrue(SLOTS.acquire(blocking=False))
        SLOTS.release()


class Ensemble(unittest.TestCase):
    def test_existing_mixes_remain_manual_even_if_the_gain_looks_automatic(self):
        old = independent().data()
        del old["blend"]
        for p in old["layers"]:
            p.pop("auto_mix")
            p.update(gain=55, pan=0)
        band = Band.parse(old)
        self.assertFalse(band.blend)
        self.assertEqual(replace(band, blend=True).balanced().layers, band.layers)
        for value in (0, 1, None, "true"):
            with self.assertRaises(ScoreError):
                Band.parse({**old, "blend": value})
            with self.assertRaises(ScoreError):
                Band.parse({**old, "layers": [{**old["layers"][0], "auto_mix": value}]})

    def test_one_hum_detects_a_slow_steady_pulse_and_respects_explicit_choices(self):
        melody = replace(take(), rhythm="none")
        band = Band.from_score(melody, blend=True)
        band = replace(
            band,
            layers=(
                *band.layers,
                *(
                    Layer(k, "empty", auto_mix=True)
                    for k in ("haegeum", "daegeum", "geomungo", "janggu")
                ),
            ),
        )
        auto = recommend(band, {"fill": [1, 2, 3, 4], "rhythm": "auto"})
        self.assertTrue(measured(melody))
        self.assertEqual(auto.lead.rhythm, "gutgeori")
        self.assertEqual(auto.lead.notes, melody.notes)
        self.assertEqual(
            [p.role for p in auto.layers], ["lead", "held", "reply", "base", "beat"]
        )
        self.assertEqual(len({p.pan for p in auto.layers}), 5)
        self.assertEqual(auto, Band.parse(auto.data()).balanced())
        self.assertEqual(
            [p.gain for p in replace(auto, blend=False).balanced().layers],
            [96, 55, 55, 55, 55],
        )
        for explicit in ("free", "none", "semachi"):
            self.assertEqual(
                recommend(band, {"rhythm": explicit}).lead.rhythm, explicit
            )
        other = replace(melody, bpm=97)
        self.assertFalse(measured(other))
        self.assertEqual(
            recommend(Band.from_score(other, blend=True), {}).lead.rhythm, "free"
        )
        self.assertFalse(measured(replace(melody, notes=melody.notes[:3])))

    def test_one_hum_can_slow_down_without_drifting_away_from_the_drum(self):
        heard = transcribe(example("wind"))

        # Retime the same take, leaving the endpoints and pitches intact.
        def warp(t):
            return round(t + t * 0.06 * (1 - t / heard.duration))

        notes = [
            replace(
                n,
                start=warp(n.start),
                duration=warp(n.start + n.duration) - warp(n.start),
            )
            for n in heard.notes
        ]
        score = Score(heard.duration, notes, tempo(notes))
        band = Band.from_score(score, blend=True)
        pair = replace(band, layers=(*band.layers, Layer("janggu", "empty")))
        auto = recommend(pair, {"fill": [1], "rhythm": "auto"})
        self.assertEqual(auto.lead.rhythm, "gutgeori")
        clean, original = Plan.make(replace(auto, blend=False)).parts
        lead, aligned = Plan.make(auto).parts
        self.assertEqual(lead, clean)
        self.assertEqual(
            [replace(x, start=y.start) for x, y in zip(original, aligned, strict=True)],
            aligned,
        )
        self.assertTrue(all(a.start < b.start for a, b in pairwise(aligned)))
        self.assertLess(aligned[-1].start, lead[-1].end)

        def gap(drums):
            return np.median([min(abs(d.start - n.start) for d in drums) for n in lead])

        self.assertLess(gap(aligned), 12)
        self.assertGreater(
            gap(Plan.make(replace(auto, auto_rhythm=False)).parts[1]), 50
        )

        # A long but irregular set of attacks cannot justify a moving grid.
        rng = np.random.default_rng(515)
        starts = np.cumsum(rng.integers(170, 860, len(notes)))
        loose = [
            replace(n, start=int(t), duration=130)
            for n, t in zip(notes, starts, strict=True)
        ]
        self.assertFalse(measured(Score(loose[-1].start + 360, loose, tempo(loose))))

    def test_follow_removes_global_drift_without_flattening_or_overwriting_the_take(
        self,
    ):
        heard = transcribe(example("wind"))
        notes = heard.notes
        for factor in (0.9, 1, 1.06, 1.14):
            raw = [
                replace(
                    n,
                    start=round(n.start * factor) + 171,
                    duration=round(n.duration * factor),
                )
                for n in notes
            ]
            clock = follow(raw, notes, 35000)
            self.assertEqual(len(clock.target), len(notes))
            self.assertLess(
                max(
                    abs(clock.at(r.start) - n.start)
                    for r, n in zip(raw, notes, strict=True)
                ),
                8,
            )
            self.assertTrue(all(a < b for a, b in zip(clock.target, clock.target[1:])))
            self.assertEqual(
                clock.at(raw[-1].start + 500) - clock.at(raw[-1].start), 500
            )
        layer = Layer("haegeum", "take", take(), sync="follow", offset=70)
        band = Band("연습", (Band.from_score(take()).layers[0], layer), blend=True)
        before = band.data()
        plan = Plan.make(band)
        self.assertEqual(
            plan.describe()["alignment"]["t1"]["matches"], len(take().notes)
        )
        self.assertEqual(
            [e.start for e in plan.parts[1]], [n.start + 70 for n in take().timed()]
        )
        self.assertEqual(plan.band.data(), before)

    def test_new_lead_rechecks_the_automatic_pulse_but_leaves_manual_projects_alone(
        self,
    ):
        original = Band.from_score(take(), blend=True)
        auto = recommend(original, {"rhythm": "auto"})
        manual = recommend(original, {"rhythm": "semachi"})
        with app.test_client() as client:
            for band, target in ((auto, "free"), (manual, "semachi")):
                edited = band.data()
                edited["layers"][0]["score"]["bpm"] = 97
                new = client.post(
                    "/api/hum/band/check",
                    json={"band": edited, "balance": True},
                    headers=HEAD,
                )
                self.assertEqual(new.status_code, 200)
                changed = Band.parse(new.json["band"])
                self.assertEqual(changed.lead.rhythm, target)
                self.assertEqual(changed.lead.notes, band.lead.notes)
                self.assertEqual(changed.layers[1:], band.layers[1:])
            self.assertFalse(manual.auto_rhythm)
            self.assertTrue(auto.auto_rhythm)

    def test_short_or_unrelated_entrances_and_missing_leads_keep_the_original_clock(
        self,
    ):
        notes = take().timed()
        for other in (
            [],
            notes[:3],
            [replace(n, start=n.start + 500) for n in notes],
            take("spring").timed(),
        ):
            clock = follow(other, notes, 35000)
            self.assertEqual(clock.summary(), {"matches": 0, "maxShift": 0})
            self.assertEqual(clock.at(790), 790)
        pending = Band(
            "대기",
            (
                Layer("gayageum", "empty"),
                Layer("haegeum", "take", take(), sync="follow"),
            ),
            blend=True,
        )
        plan = Plan.make(Band.parse(pending.data()))
        self.assertEqual(plan.alignment["t1"]["matches"], 0)
        self.assertEqual([n.start for n in plan.parts[1]], [n.start for n in notes])
        self.assertTrue(np.any(Tracks.render(plan).mix()))

    def test_percussion_adjusts_the_existing_attacks_and_keeps_the_grace_stroke(self):
        raw = arrange()
        fixed = replace(raw, blend=True)
        a, b = Plan.make(raw), Plan.make(fixed)
        self.assertEqual(a.parts[0], b.parts[0])
        for part, other in zip(a.parts, b.parts, strict=True):
            self.assertEqual(
                [replace(x, start=y.start) for x, y in zip(part, other, strict=True)],
                other,
            )
            self.assertEqual(sorted(e.start for e in other), [e.start for e in other])
        grace = next(x for x in a.events() if x.style.startswith("gideok"))
        y, pre = voice(grace)
        compensation = attack_advance(grace, y, pre, 350)
        self.assertGreater(compensation, 0.1 * SR)
        self.assertLessEqual(compensation, 0.165 * SR)
        self.assertLessEqual(attack_advance(grace, y, pre, 45), 0.03 * SR)
        self.assertEqual(attack_advance(replace(grace, start=0), y, pre, 350), 0)
        events = [grace]
        self.assertEqual(align_percussion(events, None, [grace.start + 190]), events)

    def test_same_render_in_isolation_and_only_affected_buffers_expire(self):
        original = recommend(Band.from_score(take(), blend=True), {})
        plan = Plan.make(original)
        full = Tracks.render(plan)
        for i, name in enumerate(full.audio):
            single = Tracks.render(plan, [i])
            np.testing.assert_array_equal(full.audio[name], single.audio[name])
        self.assertTrue(np.isfinite(full.mix()).all())
        self.assertLess(float(np.max(np.abs(full.mix()))), 1)
        dry = Plan.make(replace(original, blend=False))
        self.assertTrue(
            all(
                x != y
                for x, y in zip(preview_keys(plan), preview_keys(dry), strict=True)
            )
        )
        faders = replace(
            original, layers=tuple(replace(p, gain=25, pan=12) for p in original.layers)
        )
        self.assertEqual(preview_keys(plan), preview_keys(Plan.make(faders)))
        other = Plan.make(
            replace(
                original,
                layers=(
                    *original.layers[:1],
                    Layer("haegeum", "take", take("spring")),
                    *original.layers[2:],
                ),
            )
        )
        changed = [
            i
            for i, (a, b) in enumerate(
                zip(preview_keys(plan), preview_keys(other), strict=True)
            )
            if a != b
        ]
        self.assertEqual(changed, [1])
        self.assertEqual(Tracks.render(plan, []).audio, {})
