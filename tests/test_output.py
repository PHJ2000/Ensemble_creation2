"""A failed recording export must not leave a broken ZIP at the chosen name."""

import errno
import io
import os
import tempfile
import unittest
from contextlib import contextmanager, redirect_stderr
from pathlib import Path
from unittest.mock import Mock, patch

import cli
from atomic_output import write_output


class OutputTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.path = self.root / "연습 반주.zip"

    def test_recording_cli_removes_partial_output_on_write_error(self):
        real_open = Path.open
        writes = []

        @contextmanager
        def interrupt(path, mode="r", *args, **kwargs):
            with real_open(path, mode, *args, **kwargs) as stream:
                if mode in ("wb", "xb"):

                    def stop(data):
                        stream.write(data[:8])
                        writes.append(8)
                        raise OSError("no space left")

                    yield Mock(write=stop)
                else:
                    yield stream

        errors = io.StringIO()
        with (
            patch.object(Path, "open", interrupt),
            redirect_stderr(errors),
            self.assertRaises(SystemExit),
        ):
            cli.main(["--demo", "melody", "--output", str(self.path)])
        self.assertEqual(writes, [8])
        self.assertIn("no space left", errors.getvalue())
        self.assertEqual(list(self.root.iterdir()), [])

    def test_complete_stream_appears_at_once(self):
        def parts():
            yield b"one"
            self.assertFalse(self.path.exists())
            yield b"two"

        write_output(self.path, parts())
        self.assertEqual(self.path.read_bytes(), b"onetwo")
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_new_file_created_during_export_is_preserved(self):
        def parts():
            yield b"one"
            self.path.write_bytes(b"other project")
            yield b"two"

        with self.assertRaises(FileExistsError):
            write_output(self.path, parts())
        self.assertEqual(self.path.read_bytes(), b"other project")
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_force_only_replaces_on_success(self):
        self.path.write_bytes(b"old")

        def interrupted():
            yield b"first"
            raise OSError("encoding failed")

        with self.assertRaisesRegex(OSError, "encoding failed"):
            write_output(self.path, interrupted(), force=True)
        self.assertEqual(self.path.read_bytes(), b"old")
        self.assertEqual(list(self.root.iterdir()), [self.path])
        write_output(self.path, (b"new", b" audio"), force=True)
        self.assertEqual(self.path.read_bytes(), b"new audio")

    def test_no_clobber_rejects_a_broken_symlink(self):
        missing = self.root / "elsewhere"
        self.path.symlink_to(missing)
        with self.assertRaises(FileExistsError):
            write_output(self.path, (b"data",))
        self.assertTrue(self.path.is_symlink())
        self.assertFalse(missing.exists())

    def test_volume_without_links_still_refuses_to_replace_existing_file(self):
        with patch(
            "atomic_output.os.link", side_effect=OSError(errno.ENOTSUP, "links")
        ):
            write_output(self.path, (b"first", b" song"))
            with self.assertRaises(FileExistsError):
                write_output(self.path, (b"second",))
        self.assertEqual(self.path.read_bytes(), b"first song")
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_failed_copy_on_volume_without_links_cleans_its_own_output(self):
        def interrupted(source, target):
            target.write(source.read(2))
            raise OSError("write interrupted")

        with (
            patch("atomic_output.os.link", side_effect=OSError(errno.EPERM, "links")),
            patch("shutil.copyfileobj", side_effect=interrupted),
            self.assertRaisesRegex(OSError, "write interrupted"),
        ):
            write_output(self.path, (b"recording",))
        self.assertEqual(list(self.root.iterdir()), [])

    def test_disk_full_does_not_trigger_nonatomic_copy(self):
        with (
            patch(
                "atomic_output.os.link", side_effect=OSError(errno.ENOSPC, "disk full")
            ),
            self.assertRaisesRegex(OSError, "disk full"),
        ):
            write_output(self.path, (b"recording",))
        self.assertEqual(list(self.root.iterdir()), [])

    @unittest.skipIf(os.name == "nt", "open files cannot be replaced")
    def test_interrupted_copy_leaves_a_replacement_alone(self):
        def interrupted(source, target):
            target.write(source.read(2))
            other = self.root / "next.zip"
            other.write_bytes(b"new")
            other.replace(self.path)
            raise OSError("write interrupted")

        with (
            patch("atomic_output.os.link", side_effect=OSError(errno.ENOTSUP, "links")),
            patch("shutil.copyfileobj", side_effect=interrupted),
            self.assertRaisesRegex(OSError, "write interrupted"),
        ):
            write_output(self.path, (b"recording",))
        self.assertEqual(self.path.read_bytes(), b"new")
        self.assertEqual(list(self.root.iterdir()), [self.path])
