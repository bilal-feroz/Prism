"""Write a scenario into a Relate store: structure, labels, then derived flows."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import __version__
from .classify import Decision, classify, seed_exemplars
from .config import Scenario
from .embed import words
from .store import DEFAULT_COSTS, Store, cypher, fresh_store


@dataclass
class BuildResult:
    store: Store
    decisions: dict[str, Decision]
    counts: dict[str, int]


def costs_for(sc: Scenario) -> dict[str, float]:
    return {**DEFAULT_COSTS, **sc.costs}


def write_structure(store: Store, sc: Scenario) -> None:
    store.run(
        "CREATE (:Scenario {name: $name, description: $description, built_by: $by, "
        "based_on: $based_on, costs_json: $costs})",
        {"name": sc.name, "description": sc.description, "by": f"prism {__version__}",
         "based_on": str(sc.meta.get("based_on", "")), "costs": json.dumps(costs_for(sc), sort_keys=True)},
    )
    store.run(
        "UNWIND $rows AS r CREATE (:MCPServer {id: r.id, name: r.id, command: r.command, "
        "args: r.args, url: r.url, description: r.description, catalog: r.catalog})",
        {"rows": [
            {"id": s.key, "command": s.command, "args": s.args, "url": s.url,
             "description": s.description, "catalog": s.catalog or ""}
            for s in sc.servers.values()
        ]},
    )
    store.run(
        "UNWIND $rows AS r MATCH (s:MCPServer {id: r.server}) "
        "CREATE (s)-[:PROVIDES]->(:Tool {id: r.id, name: r.name, server: r.server, "
        "description: r.description, name_words: r.name_words, tool_source: r.source})",
        {"rows": [
            {"id": t.id, "name": t.name, "server": t.server, "description": t.description,
             "name_words": " ".join(words(t.name)), "source": t.source}
            for t in sc.tools.values()
        ]},
    )
    store.run(
        "UNWIND $rows AS r CREATE (:Agent {id: r.id, name: r.name, role: r.role, "
        "description: r.description, framework: r.framework, ord: r.ord})",
        {"rows": [
            {"id": a.id, "name": a.name, "role": a.role, "description": a.description,
             "framework": a.framework, "ord": i}
            for i, a in enumerate(sc.agents.values())
        ]},
    )
    store.run(
        "UNWIND $rows AS r CREATE (:Memory {id: r.id, name: r.name, description: r.description, "
        "untrusted: r.untrusted, private: r.private})",
        {"rows": [
            {"id": m.id, "name": m.name, "description": m.description,
             "untrusted": m.untrusted, "private": m.private}
            for m in sc.memory.values()
        ]},
    )
    store.run(
        "UNWIND $rows AS r MATCH (a:Agent {id: r.agent}), (t:Tool {id: r.tool}) CREATE (a)-[:CAN_CALL]->(t)",
        {"rows": [{"agent": a.id, "tool": t} for a in sc.agents.values() for t in a.tools]},
    )
    store.run(
        "UNWIND $rows AS r MATCH (a:Agent {id: r.a}), (b:Agent {id: r.b}) "
        "CREATE (a)-[:HANDS_OFF_TO {gated: r.gated, gate: r.gate, via: r.via, cut_cost: r.cut_cost}]->(b)",
        {"rows": [
            {"a": a.id, "b": h.to, "gated": h.gated, "via": h.via, "cut_cost": h.cut_cost,
             "gate": next((g.id for g in sc.gates if g.kind == "handoff" and g.src == a.id and g.dst == h.to), None)}
            for a in sc.agents.values() for h in a.handoffs
        ]},
    )
    store.run(
        "UNWIND $rows AS r MATCH (a:Agent {id: r.a}), (m:Memory {id: r.m}) CREATE (a)-[:WRITES]->(m)",
        {"rows": [{"a": a.id, "m": m} for a in sc.agents.values() for m in a.writes]},
    )
    store.run(
        "UNWIND $rows AS r MATCH (a:Agent {id: r.a}), (m:Memory {id: r.m}) CREATE (a)-[:READS]->(m)",
        {"rows": [{"a": a.id, "m": m} for a in sc.agents.values() for m in a.reads]},
    )
    for g in sc.gates:
        store.run(
            "CREATE (:Gate {id: $id, kind: $kind, tool: $tool, agent: $agent, src: $src, dst: $dst, "
            "approver: $approver, note: $note})",
            {"id": g.id, "kind": g.kind, "tool": g.tool, "agent": g.agent, "src": g.src, "dst": g.dst,
             "approver": g.approver, "note": g.note},
        )
        if g.kind == "tool":
            store.run("MATCH (g:Gate {id: $id}), (t:Tool {id: $tool}) CREATE (g)-[:GUARDS]->(t)",
                      {"id": g.id, "tool": g.tool})
        else:
            store.run("MATCH (g:Gate {id: $id}), (b:Agent {id: $dst}) CREATE (g)-[:GUARDS {src: $src}]->(b)",
                      {"id": g.id, "dst": g.dst, "src": g.src})


def derive_flows(store: Store, costs: dict[str, float]) -> None:
    store.run_script(cypher("derive_flows"), {"costs": costs})


def counts(store: Store) -> dict[str, int]:
    rows = store.run(
        "MATCH (n) WHERE NOT n:Exemplar UNWIND labels(n) AS l RETURN l AS label, count(*) AS n ORDER BY label"
    )
    out = {r["label"]: r["n"] for r in rows}
    out["FLOW"] = store.run("MATCH ()-[f:FLOW]->() RETURN count(f) AS n")[0]["n"]
    return out


def build(sc: Scenario, path: str | Path = ":memory:") -> BuildResult:
    """Build a scenario into a fresh store at `path` (":memory:" by default)."""
    store = fresh_store(path)
    store.run_script(cypher("schema"))
    seed_exemplars(store)
    write_structure(store, sc)
    decisions = classify(store, sc.labels)
    derive_flows(store, costs_for(sc))
    return BuildResult(store, decisions, counts(store))


def describe(store: Store) -> dict[str, Any]:
    sc = store.run("MATCH (s:Scenario) RETURN s.name AS name, s.description AS description, "
                   "s.based_on AS based_on, s.costs_json AS costs_json")
    if not sc:
        return {"name": Path(store.path).stem, "description": "", "based_on": "", "costs": {}}
    out = dict(sc[0])
    out["costs"] = json.loads(out.pop("costs_json") or "{}")
    return out
