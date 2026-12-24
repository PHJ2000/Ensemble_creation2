"""Stateless localhost API. No recordings, performance IDs or temporary files."""

from __future__ import annotations

import base64
import binascii
import threading
from functools import wraps

from flask import Blueprint, Response, request

from process_audio import AudioError, read_audio, write_audio
from studio.score import ScoreError, flag, integer, obj, text

from . import band_api
from .catalog import INDEX, RANGES
from .example import TUNES, example
from .export import FORMATS, archive, audio, midi, preview, project, stream_tracks
from .listen import transcribe
from .parts import rank_instruments
from .play import perform
from .score import Score
from .song import FORMATS as SONG_FORMATS
from .song import Song

api = Blueprint("hum", __name__, url_prefix="/api/hum")
SLOTS = threading.BoundedSemaphore(2)


def bounded(fn):
    @wraps(fn)
    def inner(*args, **kwargs):
        if not SLOTS.acquire(blocking=False):
            return {"error": "다른 연주를 마친 뒤 다시 시도해 주세요."}, 429
        pending = False
        try:
            result = fn(*args, **kwargs)
            if isinstance(result, Response) and result.is_streamed:
                result.call_on_close(SLOTS.release)
                pending = True
            return result
        finally:
            if not pending:
                SLOTS.release()

    return inner


@api.errorhandler(ScoreError)
def invalid(error):
    return {"error": str(error)}, 422


def body():
    if request.mimetype != "application/json":
        raise AudioError("settings")
    try:
        return obj(request.get_json(cache=False))
    except RecursionError as exc:
        raise AudioError("settings") from exc


def recording(data):
    raw = data.get("audio")
    if not isinstance(raw, str):
        raise AudioError("wav")
    try:
        data = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise AudioError("wav") from exc
    return read_audio(data)


@api.get("/info")
def info():
    return {
        "instruments": {
            k: {"name": d["name"], "source": d["url"], "range": RANGES.get(k)}
            for k, d in INDEX.items()
        },
        "tunes": {k: t[0] for k, t in TUNES.items()},
    }


@api.get("/example/<name>")
@bounded
def demo(name):
    return Response(write_audio(example(name)), mimetype="audio/wav")


@api.post("/listen")
@bounded
def analyse():
    raw = body()
    heard = transcribe(
        recording(raw),
        integer(raw.get("detail", 50), 0, 100, "감도"),
        room=flag(raw.get("room", False)),
    )
    title = text(raw.get("title", "나의 허밍"), 64, "제목") or "나의 허밍"
    score = Score(heard.duration, heard.notes, heard.bpm, title=title)
    response = {"score": score.data(), "clipped": heard.clipped}
    if flag(raw.get("suggest", False)):
        response["suggestions"] = rank_instruments(score)[0]
    return response


@api.post("/check")
def validate():
    return Score.parse(body().get("score")).data()


@api.post("/play")
@bounded
def play():
    return Response(
        preview(perform(Score.parse(body().get("score")))),
        mimetype="application/octet-stream",
    )


@api.post("/file/<kind>")
@bounded
def export(kind):
    if kind not in FORMATS:
        return {"error": "missing"}, 404
    raw = body()
    score = Score.parse(raw.get("score"))
    if kind == "project":
        data = project(score)
    elif kind == "mid":
        data = midi(score)
    else:
        raw_hum = recording(raw) if raw.get("withHum") is True else None
        take = perform(score)
        data = (
            archive(take, raw_hum)
            if kind == "pack"
            else audio(take.mix(raw_hum), score, take.events, kind)
        )
    ext, mime = FORMATS[kind]
    response = Response(data, mimetype=mime)
    response.headers["Content-Disposition"] = (
        f'attachment; filename="sorieum-hum.{ext}"'
    )
    return response


@api.post("/song/<kind>")
@bounded
def song_file(kind):
    if kind not in ("check", "play") and kind not in SONG_FORMATS:
        return {"error": "missing"}, 404
    song = Song.parse(body())
    if kind == "check":
        return song.describe()
    if kind == "play":
        stereo, _ = song.render()
        return Response(
            stream_tracks({"lead": stereo}, {"song": True}),
            mimetype="application/octet-stream",
        )
    ext, mime = FORMATS[kind]
    if kind == "project":
        ext = "song.json"
    response = Response(song.export(kind), mimetype=mime)
    response.headers["Content-Disposition"] = f'attachment; filename="sorieum.{ext}"'
    return response


@api.post("/monitor")
@bounded
def monitor():
    from studio.score import choice

    from .sampler import monitor_bank

    return Response(
        monitor_bank(choice(body().get("instrument"), RANGES, "악기")),
        mimetype="application/octet-stream",
    )


band_api.bind(api, bounded, body)
