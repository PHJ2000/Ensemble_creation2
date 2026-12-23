#!/usr/bin/python3
"""User-local Ubuntu installation. No system packages or global services."""

from __future__ import annotations

import argparse
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ID = "io.github.PHJ2000.Sorieum"
DATA = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
HOME = DATA / "sorieum"
APP = HOME / "app"
BIN = Path.home() / ".local/bin/sorieum"
ENTRY = DATA / "applications" / (ID + ".desktop")
ICON = DATA / "icons/hicolor/scalable/apps" / (ID + ".svg")
MARKER = HOME / ".sorieum-ubuntu"
SCRIPT = """#!/bin/sh
set -eu
root="$(dirname "$(readlink -f "$0")")"
export PYTHONNOUSERSITE=1 OMP_NUM_THREADS=4 OPENBLAS_NUM_THREADS=1
unset PYTHONHOME
export PYTHONPATH="$root/app" PYTHONSAFEPATH=1
export SORIEUM_ASSETS="$root/assets" SORIEUM_PYTHON="$root/app/.venv/bin/python"
case "${1:-}" in
  --doctor) shift; "$SORIEUM_PYTHON" -m gugak --check; exec "$SORIEUM_PYTHON" -m studio.assets --check "$@" ;;
  --assets) shift; exec "$SORIEUM_PYTHON" -m studio.assets "$@" ;;
  --studio-cli) shift; exec "$SORIEUM_PYTHON" -m studio "$@" ;;
  --hum-cli) shift; exec "$SORIEUM_PYTHON" -m gugak "$@" ;;
  --browser) shift; exec "$SORIEUM_PYTHON" "$root/app/launcher.py" "$@" ;;
  --record|--studio|"") exec /usr/bin/python3 -I "$root/app/ubuntu.py" "$@" ;;
  *) exec "$SORIEUM_PYTHON" "$root/app/launcher.py" "$@" ;;
esac
"""


def entry():
    executable = str(HOME / "sorieum")
    escaped = "".join(
        ("\\\\" + c if c in '\\"$`' else "%%" if c == "%" else c) for c in executable
    )
    return f'''[Desktop Entry]
Type=Application
Name=Sorieum
Name[ko]=소리이음
Comment=Turn humming into a Korean instrument performance
Comment[ko]=내 허밍을 국악기로 연주하고 노래와 관현악곡을 만들어요
Exec="{escaped}"
TryExec={executable}
Icon={ID}
Categories=AudioVideo;Audio;Music;
Keywords=Sorieum;Gugak;Hum;국악;허밍;Studio;Music;MIDI;Composer;소리이음;작곡;보컬;오케스트라;
Terminal=false
StartupWMClass={ID}
Actions=Compose;Record;

[Desktop Action Compose]
Name=Composition studio
Name[ko]=작곡 스튜디오
Exec="{escaped}" --studio

[Desktop Action Record]
Name=Open the recorder
Name[ko]=녹음실 열기
Exec="{escaped}" --record
'''


def check():
    if sys.platform != "linux" or platform.machine() != "x86_64" or os.geteuid() == 0:
        raise SystemExit("Ubuntu x86-64의 일반 사용자로 설치하세요.")
    if not DATA.is_absolute() or any(c in str(DATA) for c in "\r\n"):
        raise SystemExit("XDG_DATA_HOME 경로를 확인해 주세요.")
    if not shutil.which("uv"):
        raise SystemExit("먼저 uv가 필요합니다.")
    if HOME.is_symlink() or (HOME.exists() and not HOME.is_dir()):
        raise SystemExit(f"설치 경로를 확인해 주세요. {HOME}")
    if os.path.lexists(BIN) and not (
        BIN.is_symlink() and BIN.resolve() == HOME / "sorieum"
    ):
        raise SystemExit(f"같은 이름의 파일을 그대로 두었습니다. {BIN}")
    if not MARKER.is_file() and any(
        os.path.lexists(x) for x in (ENTRY, ICON, APP, HOME / "sorieum")
    ):
        raise SystemExit("같은 이름의 기존 프로그램이 있습니다.")
    subprocess.run(
        [
            "/usr/bin/python3",
            "-I",
            "-c",
            """
import gi
gi.require_version('Gtk','3.0')
gi.require_version('WebKit2','4.1')
from gi.repository import Gtk,WebKit2
""",
        ],
        check=True,
    )


def write(path, content, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        out.write(content)
    os.chmod(out.name, mode)
    os.replace(out.name, path)


def build(stage, options):
    uv = ["uv"] + (["--offline"] if options.offline else [])
    venv = stage / ".venv"
    python = venv / "bin/python"
    subprocess.run([*uv, "venv", "--relocatable", "--python", "3.12", venv], check=True)
    subprocess.run(
        [
            *uv,
            "pip",
            "install",
            "--python",
            python,
            "--only-binary",
            ":all:",
            "--require-hashes",
            "-r",
            ROOT / "requirements-ubuntu.lock",
        ],
        check=True,
    )
    for name in (
        "app.py",
        "launcher.py",
        "ubuntu.py",
        "cli.py",
        "atomic_output.py",
        "process_audio.py",
        "g_midi.py",
        "demo.py",
        "README.md",
        "STUDIO.md",
        "GUGAK.md",
    ):
        if (ROOT / name).is_file():
            shutil.copyfile(ROOT / name, stage / name)
    for name, patterns in (
        ("studio", ("*.py", "*.json")),
        ("gugak", ("*.py",)),
        ("gugak/bank", ("*.flac", "*.json", "*.md")),
        ("web", ("*.html", "*.js", "*.css", "*.svg")),
    ):
        (stage / name).mkdir()
        for pattern in patterns:
            for src in (ROOT / name).glob(pattern):
                shutil.copyfile(src, stage / name / src.name)
    env = dict(
        os.environ,
        SORIEUM_ASSETS=str(HOME / "assets"),
        PYTHONNOUSERSITE="1",
        PYTHONPATH="",
    )
    if not options.without_assets:
        source = ["--source", str(options.source.resolve())] if options.source else []
        subprocess.run(
            [python, "-m", "studio.assets", *source], cwd=stage, env=env, check=True
        )
    subprocess.run(
        [
            python,
            "-c",
            """
from app import app
from studio.examples import example
from studio.interchange import midi
import onnxruntime
from gugak.catalog import INDEX
from gugak.sampler import source
assert app.test_client().get('/healthz').status_code==200
assert all(len(source(k)) for k in INDEX)
assert midi(example('dawn')).startswith(b'MThd')
""",
        ],
        cwd=stage,
        env=env,
        check=True,
    )


def main():
    parser = argparse.ArgumentParser(description="소리이음 우분투 설치")
    parser.add_argument("--source", type=Path, help="원본 음원 폴더")
    parser.add_argument(
        "--without-assets", action="store_true", help="음원 다운로드 생략"
    )
    parser.add_argument(
        "--offline", action="store_true", help="로컬 패키지 캐시와 --source만 사용"
    )
    args = parser.parse_args()
    if args.offline and not args.source and not args.without_assets:
        args.source = HOME / "assets"
    check()
    HOME.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(dir=HOME, prefix=".install-") as tmp:
        stage = Path(tmp) / "next"
        build(stage, args)
        old = Path(tmp) / "previous"
        if APP.is_dir():
            APP.rename(old)
        try:
            stage.rename(APP)
        except OSError:
            if old.exists():
                old.rename(APP)
            raise
    write(MARKER, b"1\n")
    write(HOME / "sorieum", SCRIPT.encode(), 0o755)
    write(ICON, (ROOT / "web/ieum.svg").read_bytes())
    write(ENTRY, entry().encode())
    BIN.parent.mkdir(parents=True, exist_ok=True)
    if not BIN.is_symlink():
        BIN.symlink_to(HOME / "sorieum")
    print(f"설치 완료 · {BIN}")


if __name__ == "__main__":
    main()
