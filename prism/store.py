"""Thin layer over the relate-db client: open stores, run .cypher scripts."""

from __future__ import annotations

import os
import shutil
import tempfile
from contextlib import contextmanager
from importlib import resources
from pathlib import Path
from typing import Any, Iterator

import relate

DEFAULT_COSTS = {
    # How disruptive it is to close one FLOW edge (1 = cheap, 5 = breaks the agent's job).
    "ingest": 4.0,        # stop an agent reading an untrusted source
    "read_private": 5.0,  # take private data away from an agent
    "send": 2.0,          # put a human approval gate on an outbound tool
    "handoff": 2.0,       # put a human approval gate on a handoff
    "mem_write": 3.0,     # give an agent its own memory namespace
    "mem_read": 3.0,      # stop an agent reading shared memory
}


def cypher(name: str) -> str:
    """Read one of the bundled .cypher files (prism/cypher/<name>.cypher)."""
    return resources.files("prism").joinpath("cypher", f"{name}.cypher").read_text(encoding="utf-8")


def split_statements(script: str) -> list[str]:
    """Split a script on ';' outside strings, backquotes and comments.

    Mirrors how relate's WASM executeScript() splits a script, so one
    .cypher file runs the same way in Python and in the browser.
    """
    out: list[str] = []
    buf: list[str] = []
    i, n = 0, len(script)
    quote: str | None = None
    while i < n:
        ch = script[i]
        if quote:
            buf.append(ch)
            if ch == "\\" and quote != "`" and i + 1 < n:
                buf.append(script[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in ("'", '"', "`"):
            quote = ch
            buf.append(ch)
        elif ch == "/" and script.startswith("//", i):
            j = script.find("\n", i)
            i = n if j == -1 else j
            continue
        elif ch == "/" and script.startswith("/*", i):
            j = script.find("*/", i + 2)
            i = n if j == -1 else j + 2
            continue
        elif ch == ";":
            stmt = "".join(buf).strip()
            if stmt:
                out.append(stmt)
            buf = []
        else:
            buf.append(ch)
        i += 1
    stmt = "".join(buf).strip()
    if stmt:
        out.append(stmt)
    return out


class Store:
    """One open relate store and the helpers Prism uses on it."""

    def __init__(self, path: str | os.PathLike = ":memory:", read_only: bool = False):
        self.path = str(path)
        self.read_only = read_only
        self.conn = relate.connect(self.path, read_only=read_only)

    # -- running statements -------------------------------------------------
    def run(self, query: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        cur = self.conn.execute(query, params or {})
        if not cur.columns:
            cur.consume()
            return []
        return [dict(r) for r in cur.fetchall()]

    def run_script(self, script: str, params: dict[str, Any] | None = None) -> None:
        for stmt in split_statements(script):
            needed = {k: v for k, v in (params or {}).items() if f"${k}" in stmt}
            self.conn.execute(stmt, needed)

    def query(self, name: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        """Run a bundled single-statement query by name."""
        text = cypher(name)
        needed = {k: v for k, v in (params or {}).items() if f"${k}" in text}
        return self.run(text, needed)

    # -- what-if transactions ----------------------------------------------
    @contextmanager
    def what_if(self) -> Iterator["Store"]:
        """Run changes inside a transaction that is always rolled back."""
        self.conn.autocommit = False
        try:
            yield self
        finally:
            self.conn.rollback()
            self.conn.autocommit = True

    def close(self) -> None:
        self.conn.close()

    def __enter__(self) -> "Store":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


@contextmanager
def scratch_copy(store_path: str | os.PathLike) -> Iterator[Store]:
    """Open a writable temporary copy of a .rl store (the original is untouched)."""
    tmpdir = tempfile.mkdtemp(prefix="prism-")
    dst = Path(tmpdir) / Path(store_path).name
    shutil.copyfile(store_path, dst)
    store = Store(dst)
    try:
        yield store
    finally:
        store.close()
        shutil.rmtree(tmpdir, ignore_errors=True)


def fresh_store(path: str | os.PathLike) -> Store:
    """Create an empty store at path, replacing whatever was there."""
    p = str(path)
    if p != ":memory:":
        target = Path(p)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.is_dir():
            shutil.rmtree(target)
        elif target.exists():
            target.unlink()
        for leftover in target.parent.glob(target.name + "*"):
            if leftover.is_file() and leftover.name != target.name:
                leftover.unlink()
    return Store(p)
