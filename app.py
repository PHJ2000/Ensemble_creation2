"""Sorieum local server. Audio requests have no filenames or persistent user state."""

from __future__ import annotations

import base64
import binascii
import threading
from dataclasses import asdict
from pathlib import Path

from flask import Flask, Response, request, send_from_directory
from werkzeug.exceptions import BadRequest, RequestEntityTooLarge

from demo import example
from g_midi import (
    Practice,
    Project,
    arrange,
    bundle,
    integer,
    midi,
    practice_wav,
    render,
)
from gugak.service import api as hum_api
from process_audio import AudioError, analyze, read_audio, reduce_noise, write_audio
from studio.service import api as studio_api

BASE = Path(__file__).resolve().parent / "web"
FILES = {
    "edit-history.js",
    "studio-session.js",
    "studio-render.js",
    "studio-mixer.js",
    "studio-lyrics.js",
    "band.js",
    "band-seats.js",
    "band-art.js",
    "band-lesson.js",
    "band-mapping.js",
    "band-view.js",
    "band-monitor.js",
    "band-state.js",
    "band-io.js",
    "studio-archive.js",
    "concert-mix.js",
    "band-concert.js",
    "band.css",
    "band-panels.css",
    "band-layout.css",
    "hum-live.js",
    "hum-mic.js",
    "hum-capture.js",
    "hum-roll.js",
    "hum-edit.js",
    "hum-phrase.js",
    "hum-api.js",
    "hum-export.js",
    "hum-song.js",
    "music-display.js",
    "hum-player.js",
    "hum.js",
    "hum.css",
    "ridge.svg",
    "ieum.svg",
    "parts.js",
    "ui.js",
    "studio.css",
    "studio.js",
    "player.js",
    "roll.js",
    "desk.css",
    "app.js",
    "audio.js",
    "words.js",
    "mark.svg",
}
LANGS = ("", "zh_", "ja_", "en_")
PAGES = ("tutorial", "instrument", "compose_start", "compose_finish", "error")
ROUTES = ["/record", "/jpn", "/ko_main", "/zh_main", "/ja_main", "/en_main"] + [
    f"/{lang}{page}" for lang in LANGS for page in PAGES
]
MAX_BODY = 2 * 1024 * 1024
JOBS = threading.BoundedSemaphore(2)
app = Flask(__name__, static_folder=None)
app.register_blueprint(studio_api)
app.register_blueprint(hum_api)
app.config.update(
    MAX_CONTENT_LENGTH=MAX_BODY, TRUSTED_HOSTS=["127.0.0.1", "localhost", "[::1]"]
)


@app.before_request
def same_device():
    if request.method == "POST" and request.path.startswith("/api/"):
        origin = request.headers.get("Origin")
        if (origin and origin != request.host_url.rstrip("/")) or request.headers.get(
            "X-Sorieum"
        ) != "1":
            return {"error": "origin"}, 403


@app.after_request
def policy(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
        "object-src 'none'; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = (
        "microphone=(self), camera=(), geolocation=()"
    )
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    return response


def desk():
    return send_from_directory(BASE, "index.html")


for url in ROUTES:
    app.add_url_rule(url, view_func=desk)


@app.get("/")
@app.get("/hum")
def humming():
    return send_from_directory(BASE, "hum.html")


@app.get("/studio")
def composer():
    return send_from_directory(BASE, "studio.html")


@app.get("/web/<name>")
def asset(name):
    if name not in FILES:
        return {"error": "missing"}, 404
    return send_from_directory(BASE, name)


@app.get("/healthz")
def health():
    ok = all(
        (BASE / name).is_file()
        for name in FILES | {"index.html", "studio.html", "hum.html"}
    )
    return {"ok": ok}, 200 if ok else 503


@app.route("/upload_audio", methods=["GET", "POST"])
@app.route("/process_audio", methods=["POST"])
def retired():
    if request.method == "GET":
        return desk()
    return {"error": "retired", "api": ["/api/analyze", "/api/render/mix"]}, 410


@app.errorhandler(AudioError)
def invalid(error):
    return {"error": str(error)}, 422


@app.errorhandler(RequestEntityTooLarge)
def too_big(_):
    return {"error": "size"}, 413


@app.errorhandler(BadRequest)
def malformed(_):
    return {"error": "settings"}, 400


@app.get("/api/demo/<mode>")
def demo(mode):
    return Response(write_audio(example(mode)), mimetype="audio/wav")


def load_body():
    if request.mimetype != "application/json":
        raise AudioError("settings")
    try:
        raw = request.get_json(cache=False)
    except RecursionError as error:
        raise AudioError("settings") from error
    if not isinstance(raw, dict) or not isinstance(raw.get("audio"), str):
        raise AudioError("wav")
    try:
        data = base64.b64decode(raw.pop("audio"), validate=True)
    except (binascii.Error, ValueError) as error:
        raise AudioError("wav") from error
    return read_audio(data), raw


@app.post("/api/analyze")
def analyse():
    if not JOBS.acquire(blocking=False):
        return {"error": "occupied"}, 429
    try:
        samples, raw = load_body()
        strength = integer(raw.get("strength", 45), 0, 100)
        return analyze(samples, raw.get("mode", "auto"), strength).data()
    finally:
        JOBS.release()


@app.post("/api/restore")
def restore():
    if not JOBS.acquire(blocking=False):
        return {"error": "occupied"}, 429
    try:
        samples, raw = load_body()
        if raw.get("version") != "sorieum-1":
            raise AudioError("settings")
        project = Project.parse(raw.get("project"), samples)
        return asdict(project)
    finally:
        JOBS.release()


@app.post("/api/render/<kind>")
def produce(kind):
    if kind not in ("mix", "midi", "pack", "clean", "practice", "practice-midi"):
        return {"error": "missing"}, 404
    if not JOBS.acquire(blocking=False):
        return {"error": "occupied"}, 429
    try:
        samples, raw = load_body()
        project = Project.parse(raw.get("project"), samples)
        if kind != "clean" and not any(project.levels.values()):
            raise AudioError("muted")
        parts = arrange(project)
        options = Practice.parse(raw.get("practice", {}))
        if kind in ("midi", "practice-midi"):
            settings = options if kind == "practice-midi" else None
            data, ext, mime = midi(project, parts, settings), "mid", "audio/midi"
        elif kind == "practice":
            data = practice_wav(project, parts, len(samples), options)
            ext, mime = "wav", "audio/wav"
        elif kind == "clean":
            data, ext, mime = (
                write_audio(reduce_noise(samples, project.strength)),
                "wav",
                "audio/wav",
            )
        else:
            mix, stems = render(project, parts, samples, kind == "pack")
            if kind == "pack":
                data, ext, mime = (
                    bundle(project, parts, mix, stems, options),
                    "zip",
                    "application/zip",
                )
            else:
                data, ext, mime = write_audio(mix), "wav", "audio/wav"
        res = Response(data, mimetype=mime)
        res.headers["Content-Disposition"] = (
            f'attachment; filename="sorieum-{kind}.{ext}"'
        )
        return res
    finally:
        JOBS.release()


def run(port=5010, open_browser=False, studio=False, record=False):
    from waitress import create_server

    server = create_server(
        app,
        host="127.0.0.1",
        port=port,
        threads=4,
        max_request_body_size=MAX_BODY + 4096,
        inbuf_overflow=MAX_BODY + 8192,
        outbuf_overflow=32 * 1024 * 1024,
        # Each editor or popup can reserve a separate pool of idle browser
        # connections. Reclaim idle slots without timing out active exports.
        connection_limit=96,
        cleanup_interval=4,
        channel_timeout=15,
    )

    url = f"http://127.0.0.1:{server.effective_port}/"
    if studio:
        url += "studio"
    elif record:
        url += "record"
    print(f"소리이음   {url}", flush=True)
    if open_browser:
        import webbrowser

        webbrowser.open(url)
    server.run()


if __name__ == "__main__":
    run()
