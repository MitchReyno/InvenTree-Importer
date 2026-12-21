"""Publish a staged directory in one no-replace operation."""

import ctypes
import os
import sys


def publish(source: str, destination: str) -> None:
    # Node's rename can replace an existing empty directory on POSIX.
    if sys.platform == "win32":
        os.rename(source, destination)
        return

    libc = ctypes.CDLL(None, use_errno=True)
    src = os.fsencode(source)
    dst = os.fsencode(destination)
    if sys.platform == "darwin":
        # sys/stdio.h: RENAME_EXCL
        result = libc.renamex_np(src, dst, 0x00000004)
    elif sys.platform == "linux":
        # linux/fs.h: RENAME_NOREPLACE. Paths are absolute, so dirfds are ignored.
        result = libc.renameat2(-1, src, -1, dst, 1)
    else:
        raise RuntimeError("No exclusive directory rename on this platform")
    if result:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), destination)


if __name__ == "__main__":
    publish(sys.argv[1], sys.argv[2])
