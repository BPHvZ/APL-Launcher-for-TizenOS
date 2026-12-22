"""Fingerprint of a launcher file, as the screens check it before installing an update.

FNV-1a (32 bits) over the text as the screen reads it from GitHub: UTF-16 code units,
CRLF as LF, no BOM. The same as sum() in launcher/js/updater.js: the two must not differ.
Used by tools/make-build.py (version.json "sums") and tools/check.py.
"""
import array


def fingerprint(path):
    text = open(path, encoding="utf-8-sig", newline="").read().replace("\r\n", "\n")
    units = array.array("H", text.encode("utf-16-le"))
    h = 0x811C9DC5
    for c in units:
        h = ((h ^ c) * 0x01000193) & 0xFFFFFFFF
    return "%08x" % h
