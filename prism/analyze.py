"""Leak paths, the minimum cut that closes them, and the per-agent baseline."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .store import DEFAULT_COSTS, Store


@dataclass
class LeakPath:
    nodes: list[str]
    flows: list[str]
    agents: list[str]
    private_agents: list[str]
    trifecta_agents: list[str]
    source: str
    sink: str
    hops: int
    relay: bool = False  # found by relay_paths.cypher: passes some node twice

    @property
    def kind(self) -> str:
        """single-agent: one agent on the path holds all three on its own (a
        per-agent check finds it). cross-agent: none does; only the chain has all three."""
        return "single-agent" if self.trifecta_agents else "cross-agent"

    @property
    def key(self) -> tuple[str, ...]:
        return tuple(self.flows)

    def as_dict(self) -> dict[str, Any]:
        return {**self.__dict__, "kind": self.kind}


@dataclass
class Flow:
    id: str
    kind: str
    tool: str
    src: str
    dst: str
    src_kind: str
    dst_kind: str
    cut_cost: float
    gated: bool
    tool_untrusted: bool = False

    @property
    def remedy(self) -> str:
        t = self.tool
        if self.kind == "ingest":
            return f"Stop {self.dst} reading {t} directly (route it through a quarantined reader with no tools)"
        if self.kind == "read_private":
            return f"Remove {t} from {self.dst}"
        if self.kind == "send":
            if self.tool_untrusted:
                return f"Restrict {t} in {self.src} to an allowlist of domains"
            return f"Require human approval for {t} in {self.src}"
        if self.kind == "handoff":
            return f"Add a human approval gate on the {self.src} -> {self.dst} handoff"
        if self.kind == "mem_write":
            return f"Give {self.src} its own memory namespace instead of writing to {self.dst}"
        if self.kind == "mem_read":
            return f"Stop {self.dst} reading {self.src}"
        if self.kind == "seed":
            return f"Stop filling {self.dst} from outside the system"
        return f"Cut {self.id}"

    @property
    def yaml_hint(self) -> str | None:
        if self.kind == "handoff":
            return f"gates:\n  - handoff: {self.src} -> {self.dst}"
        if self.kind == "send" and not self.tool_untrusted:
            return f"gates:\n  - tool: {self.tool}\n    agent: {self.src}"
        return None


@dataclass
class Change:
    """One change a person can make. It closes one or more FLOW edges."""

    id: str
    flows: list[str]
    cost: float
    remedy: str
    yaml_hint: str | None = None


@dataclass
class FixPlan:
    changes: list[Change]
    cost: float
    before: int
    after: int | None  # verified by rerunning the leak query with the cut applied
    method: str
    closes: dict[str, int] = field(default_factory=dict)  # change id -> paths it alone closes

    @property
    def cut_flows(self) -> list[str]:
        return [f for c in self.changes for f in c.flows]


# --------------------------------------------------------------------------
# reading the graph


def leak_paths(store: Store) -> list[LeakPath]:
    """Simple leak paths (leak_paths.cypher), then relay leaks for the
    source/sink pairs that have no simple one (relay_paths.cypher)."""
    simple = [LeakPath(**r) for r in store.query("leak_paths")]
    relay = [LeakPath(**r, relay=True) for r in store.query("relay_paths")]
    return simple + relay


def gated_paths(store: Store) -> list[dict[str, Any]]:
    return store.query("gated_paths")


def flows(store: Store) -> dict[str, Flow]:
    rows = store.run(
        "MATCH (a)-[f:FLOW]->(b) OPTIONAL MATCH (t:Tool {id: f.tool}) "
        "RETURN f.id AS id, f.kind AS kind, f.tool AS tool, a.id AS src, b.id AS dst, "
        "labels(a)[0] AS src_kind, labels(b)[0] AS dst_kind, f.cut_cost AS cut_cost, f.gated AS gated, "
        "coalesce(t.untrusted, false) AS tool_untrusted"
    )
    return {r["id"]: Flow(**r) for r in rows}


def agent_caps(store: Store) -> list[dict[str, Any]]:
    return store.run(
        "MATCH (a:Agent) RETURN a.id AS id, a.name AS name, a.role AS role, a.untrusted AS untrusted, "
        "a.private AS private, a.external AS external, a.trifecta AS trifecta ORDER BY a.ord, a.id"
    )


def count_leaks(store: Store) -> int:
    return len(leak_paths(store))


# --------------------------------------------------------------------------
# the fix


def candidate_changes(store: Store, paths: list[LeakPath], fl: dict[str, Flow]) -> dict[str, Change]:
    """Every change that would close at least one leak path."""
    out: dict[str, Change] = {}
    for p in paths:
        for fid in p.flows:
            f = fl[fid]
            out.setdefault(fid, Change(fid, [fid], f.cut_cost, f.remedy, f.yaml_hint))
    # Taking private data away from an agent closes the paths where it is the
    # only agent holding private data. It is costly, but sometimes the only way.
    private_in: dict[str, list[Flow]] = {}
    for f in fl.values():
        if f.kind == "read_private":
            private_in.setdefault(f.dst, []).append(f)
    for agent in {a for p in paths for a in p.private_agents}:
        fs = private_in.get(agent, [])
        if fs:
            out[f"deprive:{agent}"] = Change(
                f"deprive:{agent}", [f.id for f in fs],
                sum(f.cut_cost for f in fs) / max(1, len(fs)) + 0.5 * (len(fs) - 1),
                f"Take private data away from {agent} ({', '.join(sorted(f.tool for f in fs))})",
            )
    return out


def _hits(change: Change, path: LeakPath) -> bool:
    if change.id.startswith("deprive:"):
        return path.private_agents == [change.id.split(":", 1)[1]]
    return change.flows[0] in path.flows


def exact_cover(paths: list[LeakPath], changes: dict[str, Change], budget: int = 400_000) -> list[Change] | None:
    """Minimum-cost set of changes that closes every path (weighted hitting set).

    Branch and bound: pick an open path, branch on each change that closes it.
    Exact for the graph sizes Prism sees; returns None if the budget runs out.
    """
    if not paths:
        return []
    hit = {cid: frozenset(i for i, p in enumerate(paths) if _hits(c, p)) for cid, c in changes.items()}
    # Drop changes dominated by a cheaper change that closes at least as much.
    keep = []
    for cid in sorted(hit, key=lambda c: (changes[c].cost, -len(hit[c]), c)):
        if not hit[cid]:
            continue
        if any(hit[cid] <= hit[k] and changes[k].cost <= changes[cid].cost for k in keep):
            continue
        keep.append(cid)
    by_path: dict[int, list[str]] = {i: [c for c in keep if i in hit[c]] for i in range(len(paths))}
    best: list[list[str] | float] = [None, float("inf")]  # type: ignore[list-item]
    steps = [0]

    def search(chosen: list[str], covered: frozenset[int], cost: float) -> None:
        steps[0] += 1
        if steps[0] > budget or cost >= best[1]:  # type: ignore[operator]
            return
        if len(covered) == len(paths):
            best[0], best[1] = list(chosen), cost
            return
        # Branch on the open path with the fewest ways to close it.
        open_paths = [i for i in range(len(paths)) if i not in covered]
        pivot = min(open_paths, key=lambda i: len(by_path[i]))
        for cid in sorted(by_path[pivot], key=lambda c: (changes[c].cost / len(hit[c] - covered), c)):
            search(chosen + [cid], covered | hit[cid], cost + changes[cid].cost)

    search([], frozenset(), 0.0)
    if best[0] is None or steps[0] > budget:
        return None
    return [changes[c] for c in best[0]]  # type: ignore[union-attr]


def greedy_cover(paths: list[LeakPath], changes: dict[str, Change]) -> list[Change]:
    open_ = set(range(len(paths)))
    plan: list[Change] = []
    while open_:
        c = max(
            changes.values(),
            key=lambda c: (len([i for i in open_ if _hits(c, paths[i])]) / c.cost, -c.cost, c.id),
        )
        closed = {i for i in open_ if _hits(c, paths[i])}
        if not closed:
            break
        plan.append(c)
        open_ -= closed
    return plan


def verify(store: Store, flow_ids: list[str]) -> list[LeakPath]:
    """Apply a cut inside a transaction, rerun the leak queries, roll back.
    Returns the leak paths that survive the cut."""
    with store.what_if():
        store.run("MATCH ()-[f:FLOW]->() WHERE f.id IN $ids SET f.cut = true", {"ids": flow_ids})
        return leak_paths(store)


def plan_fix(store: Store, paths: list[LeakPath] | None = None) -> FixPlan:
    paths = leak_paths(store) if paths is None else paths
    fl = flows(store)
    known = list(paths)
    method = "exact"
    plan: list[Change] = []
    remaining: list[LeakPath] = []
    # Cut, re-check in Relate, and add any path the cut uncovered (a relay
    # trail can take over once the shortest one is cut). Repeat until clean.
    for _ in range(6):
        changes = candidate_changes(store, known, fl)
        found = exact_cover(known, changes)
        if found is None:
            found, method = greedy_cover(known, changes), "greedy"
        plan = found
        remaining = verify(store, [f for c in plan for f in c.flows]) if known else []
        keys = {p.key for p in known}
        new = [p for p in remaining if p.key not in keys]
        if not new:
            break
        known += new
    closes = {c.id: sum(1 for p in paths if _hits(c, p)) for c in plan}
    return FixPlan(plan, round(sum(c.cost for c in plan), 2), len(paths), len(remaining), method, closes)


def best_single(store: Store, paths: list[LeakPath]) -> list[tuple[Change, int]]:
    """Single changes ranked by how many leak paths each closes on its own."""
    changes = candidate_changes(store, paths, flows(store))
    ranked = [(c, sum(1 for p in paths if _hits(c, p))) for c in changes.values()]
    ranked.sort(key=lambda x: (-x[1], x[0].cost, x[0].id))
    return ranked


def greedy_in_relate(store: Store, max_steps: int = 12) -> list[dict[str, Any]]:
    """The cut computed by Relate itself: take the edge most leak paths run
    through (edge_load.cypher), cut it in a transaction, rerun, repeat; roll back."""
    steps: list[dict[str, Any]] = []
    with store.what_if():
        remaining = count_leaks(store)
        while remaining and len(steps) < max_steps:
            load = store.query("edge_load")
            if load:
                top = load[0]
            else:  # only relay paths are left: count their edges instead
                counts: dict[str, int] = {}
                for p in leak_paths(store):
                    for f in p.flows:
                        counts[f] = counts.get(f, 0) + 1
                fid = max(sorted(counts), key=lambda f: counts[f])
                top = {"flow": fid, "paths_through": counts[fid]}
            store.run("MATCH ()-[f:FLOW {id: $id}]->() SET f.cut = true", {"id": top["flow"]})
            after = count_leaks(store)
            steps.append({**top, "remaining": after})
            remaining = after
    return steps


def naive_fix(paths: list[LeakPath], fl: dict[str, Flow]) -> list[str]:
    """What a per-agent mindset does: take the sending tool away from every
    agent at the end of a leak path. Returns the distinct send edges removed."""
    return sorted({p.flows[-1] for p in paths})


def per_agent_findings(store: Store) -> list[dict[str, Any]]:
    """What a per-agent checker reports: agents that hold all three on their own."""
    return [a for a in agent_caps(store) if a["trifecta"]]


# --------------------------------------------------------------------------
# what-ifs (read-only queries, plus a transaction for concrete changes)


def what_if_capability(store: Store, agent: str) -> dict[str, list[dict[str, Any]]]:
    return {
        "external": store.query("whatif_gain_external", {"agent": agent}),
        "private": store.query("whatif_gain_private", {"agent": agent}),
        "untrusted": store.query("whatif_gain_untrusted", {"agent": agent}),
    }


def summary(store: Store) -> dict[str, Any]:
    paths = leak_paths(store)
    return {
        "leak_paths": len(paths),
        "cross_agent": sum(1 for p in paths if p.kind == "cross-agent"),
        "single_agent": sum(1 for p in paths if p.kind == "single-agent"),
        "gated_paths": len(gated_paths(store)),
        "per_agent_flags": [a["id"] for a in per_agent_findings(store)],
    }


__all__ = [
    "LeakPath", "Flow", "Change", "FixPlan", "leak_paths", "gated_paths", "flows", "agent_caps",
    "plan_fix", "best_single", "greedy_in_relate", "naive_fix", "per_agent_findings", "verify",
    "what_if_capability", "summary", "DEFAULT_COSTS",
]
