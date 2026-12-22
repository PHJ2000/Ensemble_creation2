"""Commit local exports only after the entire stream has been written."""

from __future__ import annotations

import os
import tempfile
from collections.abc import Iterable
from pathlib import Path


def write_output(path: Path, chunks: Iterable[bytes], *, force: bool = False) -> None:
    """Stage on the destination filesystem. Never overwrite by default.

    An existence check before a long render is useful for feedback, but cannot
    protect a file created during the render. The link itself must be exclusive.
    """
    with tempfile.TemporaryDirectory(dir=path.parent) as work:
        temp = Path(work) / "output"
        with temp.open("xb") as out:
            for chunk in chunks:
                out.write(chunk)
        if force:
            os.replace(temp, path)
        else:
            os.link(temp, path)
