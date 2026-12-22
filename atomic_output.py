"""Commit local exports only after the entire stream has been written."""

from __future__ import annotations

import errno
import os
import shutil
import tempfile
from collections.abc import Iterable
from contextlib import suppress
from pathlib import Path


def _copy_exclusive(temp: Path, path: Path) -> None:
    """Support removable volumes without hard links. Copy only a finished file.

    The copy itself is visible on these filesystems. Clean up on write or
    close errors, but leave alone a different file moved over ours.
    """
    with temp.open("rb") as source:
        created = None
        try:
            with path.open("xb") as out:
                created = os.fstat(out.fileno())
                shutil.copyfileobj(source, out)
        except BaseException:
            with suppress(OSError):
                if created is not None and os.path.samestat(created, path.lstat()):
                    path.unlink()
            raise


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
            try:
                os.link(temp, path)
            except OSError as error:
                if error.errno not in (errno.EPERM, errno.ENOTSUP, errno.ENOSYS):
                    raise
                _copy_exclusive(temp, path)
