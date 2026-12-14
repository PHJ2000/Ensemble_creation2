"""Korean DiffSinger inference for the unmodified CHiAKi v1.8.1 bank.

Units are kept separate throughout: 16th notes in the project, model frames
in the predictors, MIDI in the pitch curve, Hz in the acoustic model, samples
in the mixer. No user recordings or text are written here.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path

import numpy as np

from .korean import pronunciation
from .score import SR, Note, ScoreError

CREDIT = "Vocal · CHiAKi (DiffSinger) v1.8.1"
TERMS = "https://chiaki.ch/en/character/chiaki#chiaki-terms"
HOP = 512
FPS = SR / HOP
PRE, POST = 18, 24
VOWELS = frozenset(["a", "e", "eu", "eo", "i", "o", "u"])
VOCODER = "dsvocoder/chiaki_vocoder_2026.12.1.onnx"
EMBEDDINGS = {
    "acoustic": "embeds/chiaki.emb",
    **{key: f"ds{key}/embeds/chiaki.emb" for key in ("dur", "pitch", "variance")},
}
REQUIRED = (
    "files/linguistic-dur.onnx",
    "files/dur.onnx",
    "files/linguistic-pitch.onnx",
    "files/pitch.onnx",
    "files/linguistic-variance.onnx",
    "files/variance.onnx",
    "files/acoustic.onnx",
    "files/phonemes.json",
    "files/languages.json",
    *EMBEDDINGS.values(),
    "dsdur/dsdict-ko.yaml",
    VOCODER,
    "terms.txt",
)


def i64(x):
    return np.asarray(x, dtype="int64")


def f32(x):
    return np.asarray(x, dtype="float32")


def phrases(notes, step, max_seconds=8.6):
    """Cut at rests, preferably at the beginning of a word on long legato lines."""
    start = 0
    while start < len(notes):
        end = start + 1
        while end < len(notes):
            if (notes[end].at - notes[end - 1].end) * step >= 0.13:
                break
            if (notes[end].end - notes[start].at) * step > max_seconds:
                limit = notes[start].at + max_seconds * 0.53 / step
                split = next(
                    (
                        j
                        for j in range(end, start, -1)
                        if notes[j].word and notes[j].at >= limit
                    ),
                    None,
                )
                if split:
                    end = split
                break
            end += 1
        offset = notes[start].at
        phrase = tuple(replace(n, at=n.at - offset) for n in notes[start:end])
        if phrase[0].lyric == "+":
            vowel_source = next(n for n in reversed(notes[:start]) if n.lyric != "+")
            phrase = (
                replace(
                    phrase[0], lyric=vowel_source.lyric, phonetic=vowel_source.phonetic
                ),
                *phrase[1:],
            )
        yield offset, phrase
        start = end


def split_phones(notes, lexicon):
    """Sustain only the vowel across slurred notes. Hold the coda until the release."""
    sounds = pronunciation(notes)
    units = []
    for index, syl in enumerate(sounds):
        if syl != "+":
            group = lexicon[syl]
        else:
            previous = units[-1]
            vowel = max(i for i, p in enumerate(previous) if p in VOWELS)
            group = previous[vowel:]
            units[-1] = previous[: vowel + 1]
        units.append(group)
    return units


@dataclass(frozen=True)
class Unit:
    phones: tuple[str, ...]
    frames: int
    pitch: int
    note: Note | None = None


def words(notes, step, lexicon):
    units = [Unit(("SP",), PRE, notes[0].pitch)]
    position = 0
    for n, syllable in zip(notes, split_phones(notes, lexicon), strict=True):
        start, end = round(n.at * step * FPS), round(n.end * step * FPS)
        if start > position:
            units.append(Unit(("SP",), start - position, units[-1].pitch))
        units.append(Unit(syllable, end - start, n.pitch, n))
        position = end
    units.append(Unit(("SP",), POST, notes[-1].pitch))
    return units


def phone_times(units, predicted):
    """Fit the duration predictor to the score, keeping consonants short.

    Anticipate onsets slightly by borrowing *only* spare frames from the
    previous vowel (or silence). Note and phoneme clocks still end together.
    """
    durations = []
    offset = 0
    previous = None
    for u in units:
        values = predicted[offset : offset + len(u.phones)]
        offset += len(u.phones)
        if not u.note:
            previous = len(durations)
            durations.append(u.frames)
            continue
        vowel = max(i for i, p in enumerate(u.phones) if p in VOWELS)
        times = []
        for j, (p, pred) in enumerate(zip(u.phones, values, strict=True)):
            if j == vowel:
                times.append(0)
                continue
            if p in ("n", "m"):
                low, high = 9, 16
            elif p == "r":
                low, high = 2, 4
            elif p in ("L", "N", "NG", "M"):
                low, high = 4, 12
            elif p in ("T", "K", "P"):
                low, high = 2, 5
            elif p in ("s", "ss", "ch", "jj"):
                low, high = 5, 11
            elif p in ("y", "w", "eu"):
                low, high = 2, 5
            else:
                low, high = 3, 7
            times.append(round(max(low, min(float(pred), high))))
        attack = sum(times[:vowel])
        early = min(round(attack * 0.8), max(0, durations[previous] - 5), 13)
        durations[previous] -= early
        room = u.frames + early
        maximum = max(len(times) - 1, int(room * 0.62))
        while sum(times) > maximum:
            k = max(range(len(times)), key=times.__getitem__)
            times[k] -= 1
        times[vowel] = room - sum(times)
        previous = len(durations) + vowel
        durations.extend(times)
    if min(durations) < 1 or sum(durations) != sum(u.frames for u in units):
        raise ScoreError("발음할 시간이 짧아요. 음표 길이를 늘려 주세요.")
    return durations


def pitch_curve(units, base, prediction):
    # Retain the singer's small deviations without losing the written tonal centre.
    clipped = np.clip(prediction - base, -1.8, 1.8)
    pitch = base + clipped * 0.72
    edges = []
    pos = 0
    for u in units:
        end = pos + u.frames
        edges.append(pos)
        if u.note:
            t = np.arange(u.frames) / FPS
            onset = u.note.slide * 0.01 * np.maximum(0, 1 - t / 0.14) ** 2
            width = np.clip((t - 0.19) / 0.27, 0, 1) * u.note.vibrato * 0.0038
            if u.note.curve:
                # Blend a hummed scoop or wobble with the predicted transitions.
                # Only the pitch envelope reaches the singer. Never the recording.
                drift = np.interp(
                    t, np.linspace(0, t[-1], len(u.note.curve)), u.note.curve
                )
                pitch[0, pos:end] = (
                    base[0, pos:end] + 0.35 * clipped[0, pos:end] + 0.0065 * drift
                )
            pitch[0, pos:end] += onset + width * np.sin(2 * np.pi * t * 5.3)
        pos = end
    # Smooth across quick wide intervals and silence, not across whole notes.
    for pos in edges[1:]:
        n = min(4, pos, pitch.shape[1] - pos)
        band = slice(pos - n, pos + n)
        ramp = np.linspace(pitch[0, pos - n], pitch[0, pos + n - 1], 2 * n)
        pitch[0, band] = pitch[0, band] * 0.22 + ramp * 0.78
    return f32(pitch)


class Singer:
    """One renderer owns the sessions. Only accessed by the single render worker."""

    def __init__(self, root: Path, threads=5):
        import onnxruntime as ort

        self.root = root
        self.files = root / "files"
        self.ids = json.loads(
            (self.files / "phonemes.json").read_text(encoding="utf-8")
        )
        self.lang = json.loads(
            (self.files / "languages.json").read_text(encoding="utf-8")
        )["ko"]
        dictionary = (root / "dsdur/dsdict-ko.yaml").read_text(encoding="utf-8")
        self.lexicon = {
            k: tuple(p.removeprefix("ko/") for p in v.split(", "))
            for k, v in re.findall(
                r"grapheme: ([가-힣]), phonemes: \[(.*?)\]", dictionary
            )
        }
        self.embed = {
            key: np.fromfile(root / path, dtype="<f4")
            for key, path in EMBEDDINGS.items()
        }
        if (
            any(v.size != 384 for v in self.embed.values())
            or len(self.lexicon) != 11172
        ):
            raise ScoreError("가창 음원이 불완전해요. 음원을 다시 설치해 주세요.")
        self.options = ort.SessionOptions()
        self.options.intra_op_num_threads = threads
        self.options.inter_op_num_threads = 1
        self.options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.sessions = {}
        self.cached = lru_cache(maxsize=48)(self.synthesize)
        ort.set_seed(781)

    def run(self, name, **inputs):
        import onnxruntime as ort

        if name not in self.sessions:
            path = (
                self.files / (name + ".onnx")
                if name != "vocoder"
                else self.root / VOCODER
            )
            self.sessions[name] = ort.InferenceSession(
                str(path), sess_options=self.options, providers=["CPUExecutionProvider"]
            )
        return self.sessions[name].run(None, inputs)

    def speaker(self, name, n):
        return np.tile(self.embed[name], (1, n, 1))

    def synthesize(self, notes: tuple[Note, ...], tempo: int):
        units = words(notes, 15 / tempo, self.lexicon)
        div = [len(u.phones) for u in units]
        frames = [u.frames for u in units]
        pitches = [u.pitch for u in units]
        count = sum(frames)
        phonemes = [p for u in units for p in u.phones]
        texts = {
            "tokens": i64(
                [[self.ids[p if p == "SP" else "ko/" + p] for p in phonemes]]
            ),
            "languages": i64([[0 if p == "SP" else self.lang for p in phonemes]]),
        }
        encoder, mask = self.run(
            "linguistic-dur", **texts, word_div=i64([div]), word_dur=i64([frames])
        )
        pred = self.run(
            "dur",
            encoder_out=encoder,
            x_masks=mask,
            ph_midi=i64([np.repeat(pitches, div)]),
            spk_embed=self.speaker("dur", len(phonemes)),
        )[0][0]
        dur = i64([phone_times(units, pred)])
        zero = np.zeros((1, count), dtype="float32")
        base = f32([np.repeat(pitches, frames)])
        traces = {"ph_dur": dur, "steps": i64(5)}
        enc, _ = self.run("linguistic-pitch", **texts, ph_dur=dur)
        prediction = self.run(
            "pitch",
            encoder_out=enc,
            **traces,
            spk_embed=self.speaker("pitch", count),
            pitch=base,
            note_midi=f32([pitches]),
            note_dur=i64([frames]),
            expr=zero + 1,
            retake=np.ones((1, count), bool),
        )[0]
        pitch = pitch_curve(units, base, prediction)
        enc, _ = self.run("linguistic-variance", **texts, ph_dur=dur)
        breath, tension = self.run(
            "variance",
            encoder_out=enc,
            **traces,
            spk_embed=self.speaker("variance", count),
            pitch=pitch,
            breathiness=zero,
            tension=zero,
            retake=np.ones((1, count, 2), bool),
        )
        f0 = f32(440 * np.exp2((pitch - 69) / 12))
        mel = self.run(
            "acoustic",
            **texts,
            durations=dur,
            f0=f0,
            breathiness=breath,
            tension=tension,
            gender=zero,
            velocity=zero + 1,
            spk_embed=self.speaker("acoustic", count),
            steps=i64(9),
            depth=f32(0.3),
        )[0]
        waveform = self.run("vocoder", mel=mel, f0=f0)[0][0]
        if not np.isfinite(waveform).all() or not np.any(waveform):
            raise ScoreError("가창 합성에 실패했어요. 음역과 발음을 확인해 주세요.")
        # Keep the natural consonant before the beat and the tail after the phrase.
        start = (PRE - 12) * HOP
        out = waveform[start : -(POST - 15) * HOP].copy()
        fade = np.linspace(0, 1, 3 * HOP, dtype="float32")
        out[: len(fade)] *= fade
        out[-len(fade) :] *= fade[::-1]
        return out

    def sing(self, phrase, tempo):
        # A velocity change does not require another neural pass.
        key = tuple(replace(n, velocity=86) for n in phrase)
        voice = self.cached(key, tempo)
        positions = [
            12 * HOP + round((n.at + n.length * 0.48) * 15 * SR / tempo) for n in phrase
        ]
        gains = [(n.velocity / 90) ** 0.8 for n in phrase]
        return voice * f32(np.interp(np.arange(len(voice)), positions, gains)), 12 * HOP
