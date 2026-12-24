"""API for the layer editor, sharing the hum room's limits and render queue."""

from __future__ import annotations

import json
import struct

from flask import Response, request

from process_audio import AudioError, read_audio
from studio.score import ScoreError, integer, obj

from . import band_export
from .band import Band, options
from .band_play import Tracks, preview
from .parts import Plan, recommend
from .score import Score


def incoming(kind, body):
    if request.mimetype != "application/octet-stream":
        return body(), None
    # Optional lead voice is sent only for a mix explicitly including it.
    # The binary body must fit the same 2 MiB budget as a solo take.
    if kind not in ("wav", "flac", "mp3", "pack"):
        raise AudioError("settings")
    try:
        payload = request.get_data(cache=False)
        (size,) = struct.unpack_from("<I", payload)
        if size > len(payload) - 4:
            raise AudioError("settings")
        raw = obj(json.loads(payload[4 : 4 + size].decode("utf8")))
        hum = read_audio(payload[4 + size :])
    except (struct.error, RecursionError, json.JSONDecodeError, UnicodeError) as exc:
        raise AudioError("settings") from exc
    return raw, hum


def bind(api, bounded, body):
    api.add_url_rule("/band/info", "band_info", options, methods=["GET"])

    @api.post("/band/<kind>")
    @bounded
    def band_request(kind):
        if (
            kind not in ("check", "recommend", "play")
            and kind not in band_export.FORMATS
        ):
            return {"error": "missing"}, 404
        raw, hum = incoming(kind, body)
        if kind == "recommend" and "score" in raw:
            band = Band.from_score(Score.parse(raw["score"]))
        else:
            band = Band.parse(raw.get("band"))
        if kind == "recommend":
            band = recommend(band, raw)
        plan = Plan.make(band)
        band = plan.band
        if kind in ("check", "recommend"):
            return {"band": band.data(), **plan.describe()}
        if kind != "project" and not band.reference:
            raise ScoreError("먼저 악기 한 줄에 허밍을 넣어 주세요.")
        if hum is not None and not band.lead:
            raise ScoreError("주선율 허밍이 없어요.")
        if kind == "play":
            return Response(
                preview(plan, raw.get("previous", [])),
                mimetype="application/octet-stream",
            )
        if kind == "project":
            data = band_export.project(band)
        elif kind == "mid":
            data = band_export.midi(plan)
        elif kind in ("stem", "part"):
            index = integer(raw.get("index"), 0, len(band.layers) - 1, "트랙")
            data = (
                band_export.midi(plan, [index])
                if kind == "part"
                else band_export.stem(Tracks.render(plan, [index]), index)
            )
        else:
            level = integer(raw.get("voice", 0), 0, 100, "허밍 음량")
            if bool(level) != (hum is not None):
                raise AudioError("wav")
            data = band_export.export(Tracks.render(plan), kind, hum=hum, level=level)
        ext, mime = band_export.FORMATS[kind]
        response = Response(data, mimetype=mime)
        response.headers["Content-Disposition"] = (
            f'attachment; filename="sorieum-band.{ext}"'
        )
        return response
