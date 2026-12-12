import base64
import contextlib
import io
import tempfile
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from test_music import settings

from app import FILES, JOBS, MAX_BODY, ROUTES, app
from cli import main
from demo import example
from process_audio import write_audio

HEADERS = {"X-Sorieum": "1", "Origin": "http://localhost"}


def payload(mode):
    x = example(mode)
    return {
        "version": "sorieum-1",
        "audio": base64.b64encode(write_audio(x)).decode(),
        "project": settings(x),
    }


class Service(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = payload("melody")

    def setUp(self):
        self.client = app.test_client()

    def post(self, route, body):
        return self.client.post("/api/" + route, json=body, headers=HEADERS)

    def test_all_localized_routes_and_static_allow_list(self):
        self.assertTrue(self.client.get("/healthz").json["ok"])
        for url in ROUTES + [f"/web/{k}" for k in FILES]:
            with self.client.get(url) as res:
                self.assertEqual(res.status_code, 200)
                self.assertEqual(res.headers["Cache-Control"], "no-store")
        for url in (
            "/web/test.wav",
            "/static/uploads/GeneralUser-GS.sf2",
            "/static/js/tts.js",
        ):
            self.assertEqual(self.client.get(url).status_code, 404)
        for url in ("/upload_audio", "/process_audio"):
            self.assertEqual(self.client.post(url).status_code, 410)

    def test_api_boundary(self):
        for headers in [{}, {"X-Sorieum": "1", "Origin": "https://example.org"}]:
            r = self.client.post("/api/analyze", json=self.data, headers=headers)
            self.assertEqual(r.status_code, 403)
        r = self.client.post(
            "/api/analyze",
            headers=HEADERS,
            data=" " * MAX_BODY + "x",
            content_type="application/json",
        )
        self.assertEqual(r.status_code, 413)
        r = self.client.post(
            "/api/analyze", headers=HEADERS, data="...", content_type="application/json"
        )
        self.assertEqual(r.status_code, 400)
        for data in [
            None,
            {},
            {"audio": "!"},
            {"audio": "AAAA"},
            {"audio": "encoded", "mode": "no"},
        ]:
            self.assertEqual(self.post("analyze", data).status_code, 422)

    def test_analysis_and_four_exports(self):
        r = self.post("analyze", self.data)
        self.assertEqual(
            (r.status_code, r.json["bpm"], len(r.json["notes"])), (200, 120, 16)
        )
        self.assertNotIn("audio", r.json)
        for name, header in (
            ("mix", b"RIFF"),
            ("clean", b"RIFF"),
            ("midi", b"MThd"),
            ("pack", b"PK"),
        ):
            r = self.post("render/" + name, self.data)
            self.assertEqual(r.status_code, 200)
            self.assertTrue(r.data.startswith(header))
            self.assertEqual(r.headers["Cache-Control"], "no-store")

    def test_edit_file_validates_settings_and_can_restore_silenced_tracks(self):
        raw = {
            **self.data,
            "project": {
                **self.data["project"],
                "levels": dict.fromkeys(self.data["project"]["levels"], 0),
            },
        }
        self.assertEqual(self.post("restore", raw).status_code, 200)
        self.assertEqual(self.post("render/mix", raw).json["error"], "muted")
        self.assertEqual(self.post("render/clean", raw).status_code, 200)
        self.assertEqual(
            self.post("restore", {**raw, "version": "old"}).status_code, 422
        )

    def test_parallel_requests_are_isolated(self):
        inputs = [self.data, payload("rhythm")]

        def request_one(data):
            res = app.test_client().post("/api/render/mix", json=data, headers=HEADERS)
            self.assertEqual(res.status_code, 200)
            return res.data

        with ThreadPoolExecutor(2) as pool:
            both = list(pool.map(request_one, inputs))
        self.assertNotEqual(*both)
        self.assertEqual(both, [request_one(x) for x in inputs])

    def test_jobs_limited_and_released(self):
        with JOBS, JOBS:
            self.assertEqual(self.post("analyze", self.data).status_code, 429)
        for _ in range(3):
            self.assertEqual(self.post("render/pack", {}).status_code, 422)
        self.assertEqual(self.post("analyze", self.data).status_code, 200)

    def test_cli_does_not_replace_existing_output(self):
        with tempfile.TemporaryDirectory() as temp:
            file = Path(temp) / "test.zip"
            with contextlib.redirect_stdout(io.StringIO()):
                main(
                    [
                        "--demo",
                        "melody",
                        "--output",
                        str(file),
                        "--parts",
                        "guitar",
                        "drum",
                    ]
                )
            with zipfile.ZipFile(file) as z:
                self.assertNotIn("stems/source.wav", z.namelist())
            before = file.read_bytes()
            with (
                self.assertRaises(SystemExit),
                contextlib.redirect_stderr(io.StringIO()),
            ):
                main(["--demo", "rhythm", "--output", str(file)])
            self.assertEqual(before, file.read_bytes())
