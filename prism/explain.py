"""Turn one leak path into steps and a paragraph a person can read."""

from __future__ import annotations

from typing import Any

from .analyze import LeakPath
from .store import Store, cypher

CAP_WORD = {"untrusted": "untrusted content", "private": "private data", "external": "an outbound channel"}


def _label_note(labels: list[dict[str, Any]], cap: str) -> str:
    hits = [l for l in labels if l and l.get("capability", cap) == cap and l.get("labeled_by")]
    if not hits:
        return ""
    best = max(hits, key=lambda l: l.get("confidence") or 0)
    return f"labelled {cap} by {best['labeled_by']} ({best['confidence']:.2f}): {best['evidence']}"


def steps(store: Store, path: LeakPath) -> list[dict[str, Any]]:
    return store.query("explain_path", {"flows": path.flows})


def private_inputs(store: Store, agent: str) -> list[dict[str, Any]]:
    return store.query("explain_private", {"agent": agent})


def explain(store: Store, path: LeakPath) -> dict[str, Any]:
    st = steps(store, path)
    priv = {a: private_inputs(store, a) for a in path.private_agents}
    lines: list[str] = []
    for s in st:
        if s["kind"] in ("ingest", "seed"):
            lines.append(
                f"Untrusted content enters through {s['tool']} and reaches {s['to']}. "
                f"[{_label_note(s['labels'], 'untrusted')}]"
            )
        elif s["kind"] == "handoff":
            lines.append(f"{s['from']} hands its output to {s['to']} (handoff, no approval gate).")
        elif s["kind"] == "mem_write":
            lines.append(f"{s['from']} writes it into shared memory {s['to']}.")
        elif s["kind"] == "mem_read":
            lines.append(f"{s['to']} reads shared memory {s['from']}, so the content reaches it.")
        elif s["kind"] == "send":
            lines.append(
                f"{s['from']} can send data out through {s['tool']}. "
                f"[{_label_note(s['labels'], 'external')}]"
            )
        if s["kind"] in ("ingest", "seed", "handoff", "mem_read") and s["to"] in priv and priv[s["to"]]:
            tools = ", ".join(p["tool"] for p in priv[s["to"]])
            note = _label_note([{**l, "capability": "private"} for p in priv[s["to"]] for l in p["labels"]], "private")
            lines.append(f"{s['to']} can read private data through {tools}. [{note}]")
    who = "one agent" if path.kind == "single-agent" else f"{len(path.agents)} agents"
    tail = (
        f"Taken together the {who} on this path hold all three parts of the lethal trifecta: "
        f"an instruction hidden in the content from {path.source.removeprefix('src:')} can make "
        f"{', '.join(path.private_agents)} read private data and have it leave through "
        f"{path.sink.removeprefix('sink:')}. No human gate sits on any step."
    )
    if path.kind == "cross-agent":
        tail += " No single agent on the path holds all three, so a per-agent check passes it."
    return {
        "route": path.nodes,
        "kind": path.kind,
        "steps": st,
        "private_inputs": priv,
        "text": " ".join(lines + [tail]),
        "cypher": cypher("leak_paths"),
    }
