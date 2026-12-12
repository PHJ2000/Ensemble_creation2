"""Build a desktop archive for the current OS. Use a fresh build venv."""

from __future__ import annotations

import importlib.metadata
import platform
import shutil
import subprocess
import sys
import sysconfig
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HOST = f"{platform.system().lower()}-{platform.machine().lower()}"


def build():
    dest = ROOT / "dist"
    dest.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        subprocess.run(
            [
                sys.executable,
                "-m",
                "PyInstaller",
                "--onedir",
                "--noupx",
                "--name",
                "Sorieum",
                "--add-data",
                f"{ROOT / 'web'}:web",
                "--collect-submodules",
                "mido.midifiles",
                str(ROOT / "launcher.py"),
            ],
            cwd=work,
            check=True,
        )
        product = work / "dist" / "Sorieum"
        shutil.copyfile(ROOT / "README.md", product / "README.md")
        notices = product / "licenses"
        notices.mkdir()
        pylicense = Path(sysconfig.get_path("stdlib")) / "LICENSE.txt"
        if pylicense.is_file():
            shutil.copyfile(pylicense, notices / "Python.txt")
        for d in importlib.metadata.distributions():
            for rel in d.files or []:
                if ".dist-info/" in str(rel) and (
                    "license" in str(rel).lower() or "copying" in str(rel).lower()
                ):
                    out = notices.joinpath(*rel.parts)
                    out.parent.mkdir(exist_ok=True, parents=True)
                    shutil.copyfile(d.locate_file(rel), out)
        name = dest / f"Sorieum-1.0.0-{HOST}"
        print(shutil.make_archive(str(name), "zip", work / "dist", "Sorieum"))


if __name__ == "__main__":
    build()
