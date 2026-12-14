"""Single-user, bounded local rendering behind the recorder's origin guard."""

from __future__ import annotations

import base64
import binascii
import logging
import secrets
import threading
from dataclasses import dataclass, field, replace

from flask import Blueprint, Response, request

from .arrange import arrange
from .compose import apply_lyrics, compose, fit_chords
from .examples import example
from .export import FORMATS, NOTATION, archive, audio, export_take, notation
from .interchange import from_hum, from_take, import_track
from .korean import pronunciation
from .patches import PATCHES, RANGES
from .render import Renderer, Take
from .score import CHANNELS, ScoreError, Song, integer, obj
from .songwriting import sing_along

api = Blueprint("studio", __name__, url_prefix="/api/studio")
FILE_SLOT = threading.BoundedSemaphore(1)
LOG = logging.getLogger(__name__)


class Cancelled(Exception):
    pass


@dataclass
class Job:
    token: str = field(default_factory=lambda: secrets.token_urlsafe(24))
    state: str = "working"
    stages: dict = field(default_factory=dict)
    stop: threading.Event = field(default_factory=threading.Event)
    take: Take | None = None
    error: str = ""


class Studio:
    """Only one take and one model set reside in memory. Never expose a job list."""

    def __init__(self, renderer=None, lifetime=1200):
        self.renderer = renderer or Renderer()
        self.lock = threading.RLock()
        self.job = None
        self.timer = None
        self.lifetime = lifetime

    def _touch(self, job):
        if self.timer:
            self.timer.cancel()

        def expire():
            with self.lock:
                if self.job is job and self.timer is timer:
                    self.job = None
                    self.renderer.clear()

        timer = self.timer = threading.Timer(self.lifetime, expire)
        timer.daemon = True
        timer.start()

    def _finish(self, job):
        if job.stop.is_set():
            raise Cancelled

    def _work(self, job, song):
        def report(name, done, total):
            with self.lock:
                job.stages[name] = (done, total)

        state, error, take = "done", "", None
        try:
            take = self.renderer.render(song, report, lambda: self._finish(job))
            self._finish(job)
        except Cancelled:
            state = "cancelled"
        except ScoreError as err:
            state, error = "failed", str(err)
        except Exception as err:  # noqa: BLE001 - always release the single renderer on a backend failure
            # Do not log raw note, lyric or model inputs.
            LOG.error("Audio rendering failed (%s)", type(err).__name__)
            state, error = (
                "failed",
                "합성에 실패했어요. 음원 설치 상태와 음표를 확인해 주세요.",
            )
        with self.lock:
            if job.stop.is_set():
                state, take = "cancelled", None
            job.state, job.error, job.take = state, error, take
            self._touch(job)

    def start(self, song):
        with self.lock:
            if self.job and self.job.state == "working":
                return None
            self.renderer.check(song)
            if self.timer:
                self.timer.cancel()
            previous = self.job
            self.job = job = Job()
            if previous:
                previous.take = None
            worker = threading.Thread(
                target=self._work, args=(job, song), daemon=True, name="sorieum-render"
            )
            worker.start()
            return job.token

    def current(self, token):
        # Caller holds the lock when mutating or copying the job state.
        if (
            not self.job
            or not isinstance(token, str)
            or not token.isascii()
            or not secrets.compare_digest(self.job.token, token)
        ):
            raise ScoreError("합성된 소리가 만료됐어요. 다시 합성해 주세요.")
        return self.job

    def status(self, token, cancel=False):
        with self.lock:
            job = self.current(token)
            if cancel and job.state == "working":
                job.stop.set()
            result = {
                "state": job.state,
                "error": job.error,
                "stages": job.stages.copy(),
            }
            if job.take:
                result.update(channels=list(job.take.stems), frames=job.take.count)
            return result

    def result(self, token):
        with self.lock:
            job = self.current(token)
            if job.take is None:
                raise ScoreError("먼저 합성을 완료해 주세요.")
            self._touch(job)
            return job.take


studio = Studio()


@api.errorhandler(ScoreError)
def invalid(error):
    return {"error": str(error)}, 422


def body():
    if request.mimetype != "application/json":
        raise ScoreError("프로젝트 요청 형식을 확인해 주세요.")
    try:
        return obj(request.get_json(cache=False))
    except RecursionError as exc:
        raise ScoreError("프로젝트 구조를 확인해 주세요.") from exc


def snapshot(song):
    return {
        "song": song.data(),
        "spoken": pronunciation(song.notes),
        "events": [
            [e.bus, e.patch, e.at, e.length, e.pitch, e.velocity] for e in arrange(song)
        ],
    }


@api.get("/info")
def info():
    return {
        **studio.renderer.status(),
        "channels": CHANNELS,
        "patches": {
            k: {"bus": PATCHES[k][0], "name": PATCHES[k][1], "range": RANGES[k]}
            for k in RANGES
        },
    }


@api.post("/edit/<action>")
def edit(action):
    raw = body()
    if action == "example":
        name = raw.get("name")
        if not isinstance(name, str):
            raise ScoreError("예제 곡을 선택해 주세요.")
        song = example(name)
    elif action == "compose":
        song = compose(raw)
    elif action == "take":
        song = from_take(raw)
    elif action == "hum":
        song = from_hum(raw)
    elif action == "midi":
        payload = raw.get("data")
        if not isinstance(payload, str):
            raise ScoreError("MIDI 파일을 확인해 주세요.")
        try:
            data = base64.b64decode(payload, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ScoreError("MIDI 파일을 확인해 주세요.") from exc
        song = import_track(data, raw.get("track"))
        if isinstance(song, dict):
            return song
    else:
        song = Song.parse(raw.get("song"))
        if action == "transpose":
            song = song.transpose(integer(raw.get("by"), -12, 12, "이조"))
        elif action == "chords":
            song = fit_chords(song)
        elif action == "sing":
            song = sing_along(song, raw.get("lyrics"), raw.get("keep", False))
        elif action == "lyrics":
            song = apply_lyrics(song, raw.get("lyrics"))
        elif action != "validate":
            return {"error": "missing"}, 404
    return snapshot(song)


@api.post("/render")
def start():
    token = studio.start(Song.parse(body().get("song"), ready=True))
    if token is None:
        return {"error": "이미 한 곡을 합성 중이에요. 잠시 후 다시 시작해 주세요."}, 429
    return {"token": token}, 202


@api.post("/status")
def status():
    return studio.status(body().get("token"))


@api.post("/cancel")
def cancel():
    return studio.status(body().get("token"), cancel=True)


@api.post("/listen/<name>")
def listen(name):
    take = studio.result(body().get("token"))
    if name not in take.stems:
        raise ScoreError("이 곡에 없는 트랙이에요.")
    return Response(
        audio(take.stems[name], take.song, preview=True), mimetype="audio/wav"
    )


@api.post("/file/<kind>")
def export(kind):
    if kind not in FORMATS:
        return {"error": "missing"}, 404
    raw = body()
    song = Song.parse(raw.get("song"))
    if not FILE_SLOT.acquire(blocking=False):
        return {"error": "먼저 저장 중인 파일을 마칠게요."}, 429
    streaming = False
    try:
        if kind in NOTATION:
            data = notation(song, kind)
        else:
            take = studio.result(raw.get("token"))
            if replace(take.song, title=song.title, mix=song.mix) != song:
                raise ScoreError("곡이 바뀌었어요. 새로 합성한 뒤 저장해 주세요.")
            data = (
                archive(take, song) if kind == "pack" else export_take(take, song, kind)
            )
        ext, mime = FORMATS[kind]
        response = Response(data, mimetype=mime)
        response.headers["Content-Disposition"] = (
            f'attachment; filename="sorieum-{kind}.{ext}"'
        )
        if kind == "pack":
            response.call_on_close(FILE_SLOT.release)
            streaming = True
        return response
    finally:
        if not streaming:
            FILE_SLOT.release()
