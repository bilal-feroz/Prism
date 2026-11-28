"""hash-384: a dependency-free text embedder.

It hashes lowercased words and character trigrams into 384 signed buckets and
normalises the result to length 1. It measures shared words, not meaning,
which is enough to vote between labelled example tools, and it needs no model
download and no API key, so the whole pipeline runs offline. The same scheme
(words + trigrams, 384 dims) is what relate's own docs use for their examples.
"""

from __future__ import annotations

import hashlib
import math
import re

DIMS = 384
_WORD = re.compile(r"[a-z0-9]+")
_STOP = {
    "a", "an", "the", "of", "to", "and", "or", "in", "on", "for", "from", "with", "by",
    "its", "it", "is", "as", "at", "any", "all", "be", "this", "that", "their", "into",
}


def words(text: str) -> list[str]:
    """Split identifiers and prose into words: read_email, readEmail -> read, email."""
    text = re.sub(r"([a-z])([A-Z])", r"\1 \2", text)
    return [w for w in _WORD.findall(text.lower()) if w not in _STOP]


def _bucket(token: str) -> tuple[int, float]:
    h = hashlib.blake2b(token.encode("utf-8"), digest_size=8).digest()
    idx = int.from_bytes(h[:4], "little") % DIMS
    sign = 1.0 if h[4] & 1 else -1.0
    return idx, sign


def embed(text: str) -> list[float]:
    vec = [0.0] * DIMS
    ws = words(text)
    for w in ws:
        idx, sign = _bucket("w:" + w)
        vec[idx] += 2.0 * sign
        padded = f"#{w}#"
        for i in range(len(padded) - 2):
            idx, sign = _bucket("t:" + padded[i : i + 3])
            vec[idx] += 0.5 * sign
    norm = math.sqrt(sum(x * x for x in vec)) or 1.0
    return [x / norm for x in vec]
