"""Local exports. Audio files and archives never require a persistent spool."""

from __future__ import annotations

import io
import json
import zipfile
from dataclasses import replace

import soundfile as sf

from gugak.catalog import RANGES as KOREAN
from gugak.catalog import credit

from . import samples, vocal
from .interchange import midi, ustx
from .notation import musicxml
from .score import SR, ScoreError

FORMATS = {
    "mid": ("mid", "audio/midi"),
    "xml": ("musicxml", "application/vnd.recordare.musicxml+xml"),
    "sheet": ("musicxml", "application/vnd.recordare.musicxml+xml"),
    "ustx": ("ustx", "application/octet-stream"),
    "srt": ("srt", "application/x-subrip"),
    "project": ("sorieum.json", "application/json"),
    "wav": ("wav", "audio/wav"),
    "mp3": ("mp3", "audio/mpeg"),
    "flac": ("flac", "audio/flac"),
    "backing": ("wav", "audio/wav"),
    "voice": ("wav", "audio/wav"),
    "pack": ("zip", "application/zip"),
}
NOTATION = {"mid", "xml", "sheet", "ustx", "srt", "project"}


def id3(title, artist, source=None):
    # libsndfile writes MP3 strings to 30-byte ID3v1 fields. Use full UTF-16
    # text frames instead, so a Korean title cannot be split mid-character.
    def frame(key, value):
        data = b"\x01\xff\xfe" + value.encode("utf-16-le")
        return key + len(data).to_bytes(4, "big") + b"\0\0" + data

    tags = (
        frame(b"TIT2", title)
        + frame(b"TPE1", artist)
        + frame(b"TALB", "소리이음 스튜디오")
    )
    if source:
        tags += frame(b"TCOP", source)
    size = bytes((len(tags) >> shift) & 127 for shift in (21, 14, 7, 0))
    return b"ID3\x03\x00\x00" + size + tags


def korean_parts(song, bus=None):
    keys = set()
    if bus in (None, "lead") and song.lead in KOREAN:
        keys.add(song.lead)
    if bus in (None, "backing", "gugak"):
        keys.update(
            key
            for bar in song.bars
            for key, notes in bar.parts.items()
            if notes and key in KOREAN
        )
    return keys


def audio(data, song, kind="wav", preview=False, bus=None):
    out = io.BytesIO()
    args = {"format": kind.upper(), "samplerate": SR, "channels": 2}
    if kind == "mp3":
        args.update(subtype="MPEG_LAYER_III", compression_level=0.12)
    else:
        args["subtype"] = "PCM_16" if preview else "PCM_24"
    singer = song.lead == "singer" and bus in (None, "lead", "harmony")
    artist = vocal.CREDIT if singer else "소리이음"
    sources = []
    keys = korean_parts(song, bus)
    if keys:
        sources.append(credit(keys, True))
    if singer:
        sources.append(vocal.TERMS)
    if (
        bus != "gugak"
        and not (bus == "lead" and (keys or singer))
        and not (bus == "harmony" and singer)
    ):
        sources.append(samples.CREDIT)
    source = " · ".join(sources)
    with sf.SoundFile(out, "w", **args) as writer:
        if not preview and kind != "mp3":
            writer.title = song.title
            writer.artist = artist
            writer.comment = source
        writer.write(data)
    return (id3(song.title, artist, source) if kind == "mp3" else b"") + out.getvalue()


def lines(song):
    groups = []
    for n in song.notes:
        if (
            not groups
            or n.at > groups[-1][-1].end
            or (n.word and n.at - groups[-1][0].at >= song.width * 2)
        ):
            groups.append([])
        groups[-1].append(n)
    for row in groups:
        yield (
            row[0].at * song.step,
            row[-1].end * song.step,
            "".join(
                (" " if n.word else "") + n.lyric for n in row if n.lyric != "+"
            ).strip(),
        )


def srt(song):
    if song.lead != "singer":
        raise ScoreError("노래 트랙이 있어야 자막을 만들 수 있어요.")

    def stamp(t):
        minutes, remain = divmod(round(t * 1000), 60000)
        return f"00:{minutes:02}:{remain // 1000:02},{remain % 1000:03}"

    entries = [
        f"{i}\n{stamp(a)} --> {stamp(b)}\n{line}\n\n"
        for i, (a, b, line) in enumerate(lines(song), 1)
    ]
    return "".join(entries).encode("utf-8")


def notation(song, kind):
    if kind == "project":
        return (json.dumps(song.data(), ensure_ascii=False, indent=2) + "\n").encode()
    if not song.notes:
        raise ScoreError("음표를 먼저 넣어 주세요.")
    if kind == "mid":
        return midi(song)
    if kind == "ustx":
        return ustx(song)
    if kind in ("xml", "sheet"):
        return musicxml(song, full=kind == "xml")
    if kind == "srt":
        return srt(song)
    raise ScoreError("저장 형식을 확인해 주세요.")


def credits(song, backing=True):
    result = [
        song.title,
        "소리이음 스튜디오",
        "",
        "모든 오디오 파일은 44.1 kHz, 24비트 스테레오 WAV입니다.",
        "mix.wav에는 현재 믹서의 음량, 좌우 위치, 음소거와 솔로가 적용됩니다.",
        "stems 폴더에는 같은 시작 지점부터 맞춘 개별 트랙이 들어 있습니다.",
        "개별 트랙은 믹서 조절 전의 소리이며 곡의 잔향을 포함합니다.",
        "backing.wav에는 주선율과 화음을 뺀 반주가 들어 있습니다."
        if backing
        else "이 편성에는 반주 트랙이 없습니다.",
        "다시 편집할 때는 project.sorieum.json 파일을 열어 주세요.",
        "악기별 MIDI와 총보는 연주 전체를 보존하며 믹서 설정은 적용하지 않습니다.",
        "악보는 실음으로 표기했습니다.",
        "",
        samples.CREDIT,
        samples.SOURCE,
    ]
    keys = korean_parts(song)
    if keys:
        result += [
            "",
            "국악기 연주를 공개할 때 다음 출처를 함께 표시해 주세요.",
            credit(keys, True),
        ]
    if song.lead == "singer":
        result += [
            "",
            vocal.CREDIT,
            vocal.TERMS,
            "이 노래를 공개할 때는 위 가창 크레딧을 함께 적어 주세요.",
            "OpenUtau에서 vocals.ustx와 backing.wav를 같은 폴더에 두세요."
            if backing
            else "OpenUtau에서 vocals.ustx를 열어 주세요.",
            "OpenUtau용 가창 음원은 별도로 설치하고 트랙에서 선택해 주세요.",
            "가사, 음표와 기본 표현을 옮길 수 있으며 합성 결과는 달라질 수 있습니다.",
        ]
    return ("\n".join(result) + "\n").encode()


def export_take(take, song, kind):
    if kind == "voice":
        return audio(take.stems["lead"], song, bus="lead")
    if kind == "backing":
        return audio(take.mix(song.mix, True), song, bus="backing")
    if kind in ("wav", "mp3", "flac"):
        return audio(take.mix(song.mix), song, kind)
    raise ScoreError("저장 형식을 확인해 주세요.")


class Buffer:
    """Sequential ZIP writer. Drain after every file to cap the working set."""

    def __init__(self):
        self.chunks = []
        self.offset = 0

    def tell(self):
        return self.offset

    def write(self, data):
        self.chunks.append(data)
        self.offset += len(data)
        return len(data)

    def flush(self):
        pass

    def drain(self):
        result, self.chunks = self.chunks, []
        yield from result


def files(take, song, mix):
    has_backing = bool(set(take.stems) - {"lead", "harmony"})
    yield "README.txt", credits(song, has_backing)
    yield "project.sorieum.json", notation(song, "project")
    yield "score.mid", midi(song)
    yield "conductor.musicxml", musicxml(song)
    yield "melody.musicxml", musicxml(song, False)
    if song.lead == "singer":
        yield "lyrics.srt", srt(song)
        yield (
            "vocals.ustx",
            ustx(song, round(take.count * 1000 / SR) if has_backing else None),
        )
    yield "mix.wav", audio(mix, song)
    if has_backing:
        try:
            backing = take.mix(song.mix, True)
        except ScoreError:
            # A soloed lead or fully muted orchestra still needs a usable guide.
            defaults = {
                k: replace(level, level=100, mute=False, solo=False)
                for k, level in song.mix.items()
            }
            backing = take.mix(defaults, True)
        yield "backing.wav", audio(backing, song, bus="backing")
    for i, (key, data) in enumerate(take.stems.items(), 1):
        yield f"stems/{i:02}-{key}.wav", audio(data, song, bus=key)


def archive(take, song):
    mix = take.mix(song.mix)

    def chunks():
        stream = Buffer()
        with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as zf:
            for name, data in files(take, song, mix):
                zf.writestr(name, data)
                yield from stream.drain()
        yield from stream.drain()

    return chunks()
