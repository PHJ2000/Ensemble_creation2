"""Shared bank location and format, usable before index.json exists."""

import hashlib
from pathlib import Path

BANK = Path(__file__).with_name("bank")
RATE = 32000


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()
