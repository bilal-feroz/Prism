"""Export a store as the JSON snapshot the browser replays into Relate WASM.

The WASM build opens only in-memory and OPFS stores, never a .rl file, so the
committed .rl store is exported here and replayed with UNWIND ... CREATE in the
browser, where the same Cypher files then run against it.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import relate

from . import __version__
from .analyze import best_single, gated_paths, greedy_in_relate, leak_paths, plan_fix, agent_caps
from .explain import explain
from .graph import describe
from .store import DEFAULT_COSTS, Store, cypher, split_statements


def _clean(v: Any) -> Any:
    if isinstance(v, dict):
        return {k: _clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_clean(x) for x in v]
    if isinstance(v, float) and v.is_integer():
        return v
    return v


def snapshot(store: Store) -> dict[str, Any]:
    nodes_q, rels_q = split_statements(cypher("export"))
    nodes = store.run(nodes_q)
    rels = store.run(rels_q)
    return {"nodes": _clean(nodes), "rels": _clean(rels)}


def analysis(store: Store) -> dict[str, Any]:
    paths = leak_paths(store)
    plan = plan_fix(store, paths)
    return {
        "leak_paths": [p.as_dict() for p in paths],
        "gated_paths": gated_paths(store),
        "agents": agent_caps(store),
        "fix": {
            "method": plan.method,
            "cost": plan.cost,
            "before": plan.before,
            "after": plan.after,
            "changes": [
                {"id": c.id, "flows": c.flows, "cost": c.cost, "remedy": c.remedy,
                 "yaml_hint": c.yaml_hint, "closes": plan.closes.get(c.id, 0)}
                for c in plan.changes
            ],
        },
        "best_single": [
            {"id": c.id, "flows": c.flows, "remedy": c.remedy, "cost": c.cost, "closes": n}
            for c, n in best_single(store, paths)[:8]
        ],
        "greedy_in_relate": greedy_in_relate(store),
        "explanations": [explain(store, p)["text"] for p in paths],
    }


def export(store: Store, out: Path, costs: dict[str, float] | None = None) -> dict[str, Any]:
    meta = describe(store)
    data = {
        "format": "prism.snapshot/v1",
        "scenario": meta,
        "generated_by": f"prism {__version__}, relate-db {relate.__version__}",
        "costs": costs or DEFAULT_COSTS,
        "graph": snapshot(store),
        "analysis": analysis(store),
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, indent=1, sort_keys=False), encoding="utf-8")
    return data
