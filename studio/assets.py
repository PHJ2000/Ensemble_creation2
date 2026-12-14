"""Install the two optional libraries from their original release locations.

The project never distributes a standalone singer. All bank files, including
the original notices and terms, are verified byte for byte and left unchanged.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import tempfile
import time
import urllib.parse
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .render import asset_dir
from .samples import CREDIT as VSCO
from .samples import SOURCE, manifest
from .vocal import CREDIT as CHIAKI
from .vocal import TERMS

SINGER_URL = "https://huggingface.co/chiakic/chiaki-diffsinger/resolve/507f6be1e8275c59522da86e8727a561b207a5e9/Chiaki.zip"
SINGER_HASH = "3fed3be7766f8f5c87be031fa808f74b7fdfa87a5db5fc3577839dcb84668ef8"
LIBRARY = "https://raw.githubusercontent.com/sgossner/VSCO-2-CE/440300901dfe9275fd84e0b7763af1f8443ae62e/"
BANK = json.loads(Path(__file__).with_name("chiaki.json").read_text(encoding="utf-8"))


def matches(path, sha):
    if not path.is_file() or path.is_symlink():
        return False
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest() == sha


def verify(root, singer=True, orchestra=True):
    checks = []
    if singer:
        checks.extend((root / "Chiaki" / p, h) for p, h in BANK.items())
    if orchestra:
        checks.extend((root / "vsco" / s.path, s.sha256) for s in manifest())
    return [p.relative_to(root).as_posix() for p, h in checks if not matches(p, h)]


def fetch(url, dest, sha, source=None):
    if matches(dest, sha):
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(4):
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as out:
                tmp = Path(out.name)
                stream = (
                    source.open("rb")
                    if source is not None
                    else urllib.request.urlopen(url, timeout=60)
                )
                with stream:
                    shutil.copyfileobj(stream, out, 1024 * 1024)
            if not matches(tmp, sha):
                raise OSError("SHA-256 불일치")
            os.replace(tmp, dest)
            return
        except OSError as err:
            if attempt == 3 or source is not None:
                raise OSError(f"{dest.name} 파일을 확인할 수 없습니다. {err}") from err
            time.sleep(1.5 * (attempt + 1))
        finally:
            if tmp is not None:
                tmp.unlink(missing_ok=True)


def install_voice(root, source=None):
    missing = verify(root, orchestra=False)
    if not missing:
        return
    with tempfile.TemporaryDirectory(dir=root, prefix=".bank-") as work:
        archive = Path(work) / "Chiaki.zip"
        if source is not None and (source / "Chiaki.zip").is_file():
            archive = source / "Chiaki.zip"
            if not matches(archive, SINGER_HASH):
                raise OSError("Chiaki.zip SHA-256 불일치")
        elif source is None:
            fetch(SINGER_URL, archive, SINGER_HASH)
        if source is not None and not archive.is_file():
            for name in missing:
                fetch(
                    None, root / name, BANK[name.removeprefix("Chiaki/")], source / name
                )
            return
        with zipfile.ZipFile(archive) as z:
            # Only extract filenames on the pinned release's allow-list.
            for name in missing:
                dest = Path(work) / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                with z.open(name) as data, dest.open("wb") as out:
                    shutil.copyfileobj(data, out)
                if not matches(dest, BANK[name.removeprefix("Chiaki/")]):
                    raise OSError(f"음원 확인 실패 {name}")
        for name in missing:
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            os.replace(Path(work) / name, root / name)


def install(root, source=None, singer=True, orchestra=True):
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    if singer:
        print(CHIAKI, TERMS, flush=True)
        install_voice(root, source)
    if orchestra:
        print(VSCO, SOURCE, flush=True)

        def get(item):
            rel = Path("vsco") / item.path
            src = source / rel if source else None
            fetch(LIBRARY + urllib.parse.quote(item.path), root / rel, item.sha256, src)

        items = manifest()
        with ThreadPoolExecutor(5) as pool:
            for j, _ in enumerate(pool.map(get, items), 1):
                if j % 50 == 0 or j == len(items):
                    print(f"관현악 {j}/{len(items)}", flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="소리이음 음원 설치 · 관현악과 가창 파일 약 1 GB"
    )
    parser.add_argument("--root", type=Path, default=asset_dir())
    parser.add_argument(
        "--source",
        type=Path,
        help="오프라인 원본 폴더 (Chiaki.zip 또는 Chiaki/, vsco/)",
    )
    parser.add_argument("--check", action="store_true", help="파일 검사만 수행")
    parser.add_argument("--only", choices=["voice", "orchestra"])
    args = parser.parse_args(argv)
    groups = {"singer": args.only != "orchestra", "orchestra": args.only != "voice"}
    try:
        if not args.check:
            install(args.root, args.source, **groups)
        missing = verify(args.root, **groups)
        if missing:
            parser.exit(1, f"손상되거나 없는 음원 {len(missing)}개 · {missing[0]}\n")
    except (KeyError, zipfile.BadZipFile, OSError) as e:
        parser.exit(1, f"음원 설치를 마치지 못했습니다. {e}\n")
    print(f"음원 검사 통과 · {args.root}")


if __name__ == "__main__":
    main()
