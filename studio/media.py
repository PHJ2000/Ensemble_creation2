"""Shared audio tags and sequential ZIP output."""

import zipfile


def id3(title, artist, source=None):
    # libsndfile writes MP3 strings to 30-byte ID3v1 fields. Use full UTF-16
    # text frames instead, so a Korean title cannot be split mid-character.
    def frame(key, value):
        data = b"\x01\xff\xfe" + value.encode("utf-16-le")
        return key + len(data).to_bytes(4, "big") + b"\0\0" + data

    tags = (
        frame(b"TIT2", title)
        + frame(b"TPE1", artist)
        + frame(b"TALB", "소리이음 스튜디오")
    )
    if source:
        tags += frame(b"TCOP", source)
    size = bytes((len(tags) >> shift) & 127 for shift in (21, 14, 7, 0))
    return b"ID3\x03\x00\x00" + size + tags


class _Buffer:
    """Sequential ZIP writer. Drain after every file to cap the working set."""

    def __init__(self):
        self.chunks = []
        self.offset = 0

    def tell(self):
        return self.offset

    def write(self, data):
        self.chunks.append(data)
        self.offset += len(data)
        return len(data)

    def flush(self):
        pass

    def drain(self):
        result, self.chunks = self.chunks, []
        yield from result


def zip_chunks(entries):
    """Yield each file as it is produced, then the central directory on close."""
    stream = _Buffer()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as zf:
        for name, data in entries:
            zf.writestr(name, data)
            yield from stream.drain()
    yield from stream.drain()
