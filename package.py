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
                "--add-data",
                f"{ROOT / 'gugak' / 'bank'}:gugak/bank",
                "--add-data",
                f"{ROOT / 'studio' / '*.json'}:studio",
                "--collect-submodules",
                "mido.midifiles",
                str(ROOT / "launcher.py"),
            ],
            cwd=work,
            check=True,
        )
        product = work / "dist" / "Sorieum"
        for name in ("README.md", "GUGAK.md", "STUDIO.md"):
            shutil.copyfile(ROOT / name, product / name)
        notices = product / "licenses"
        notices.mkdir()
        bank_docs = product / "gugak" / "bank"
        bank_docs.mkdir(parents=True)
        for name in ("CREDITS.md", "catalog.json", "index.json"):
            shutil.copyfile(ROOT / "gugak" / "bank" / name, bank_docs / name)
        pylicense = Path(sysconfig.get_path("stdlib")) / "LICENSE.txt"
        if pylicense.is_file():
            shutil.copyfile(pylicense, notices / "Python.txt")
        for d in importlib.metadata.distributions():
            for rel in d.files or []:
                # Some binary wheels ship notices alongside the library
                # instead of including them in their metadata.
                if rel.is_absolute() or ".." in rel.parts:
                    continue
                if any(
                    word in rel.name.lower()
                    for word in ("license", "copying", "notice")
                ) and rel.suffix.lower() not in (".py", ".pyc", ".pyd", ".so"):
                    if not Path(d.locate_file(rel)).is_file():
                        continue
                    out = notices.joinpath(*rel.parts)
                    out.parent.mkdir(exist_ok=True, parents=True)
                    shutil.copyfile(d.locate_file(rel), out)
        name = dest / f"Sorieum-1.1.0-{HOST}"
        print(shutil.make_archive(str(name), "zip", work / "dist", "Sorieum"))


if __name__ == "__main__":
    build()
