"""Change check: compare two builds of a system and report the new leak paths."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .analyze import LeakPath, leak_paths, plan_fix
from .report import short
from .store import Store


@dataclass
class Structure:
    can_call: set[tuple[str, str]] = field(default_factory=set)
    handoffs: set[tuple[str, str, bool]] = field(default_factory=set)
    memory: set[tuple[str, str, str]] = field(default_factory=set)
    gates: set[str] = field(default_factory=set)
    agents: set[str] = field(default_factory=set)


def structure(store: Store) -> Structure:
    s = Structure()
    s.agents = {r["id"] for r in store.run("MATCH (a:Agent) RETURN a.id AS id")}
    s.can_call = {(r["a"], r["t"]) for r in store.run("MATCH (a:Agent)-[:CAN_CALL]->(t:Tool) RETURN a.id AS a, t.id AS t")}
    s.handoffs = {(r["a"], r["b"], bool(r["g"])) for r in store.run(
        "MATCH (a:Agent)-[h:HANDS_OFF_TO]->(b:Agent) RETURN a.id AS a, b.id AS b, h.gated AS g")}
    s.memory = {(r["a"], r["k"], r["m"]) for r in store.run(
        "MATCH (a:Agent)-[r:READS|WRITES]->(m:Memory) RETURN a.id AS a, type(r) AS k, m.id AS m")}
    s.gates = {r["d"] for r in store.run(
        "MATCH (g:Gate) RETURN g.kind + ':' + coalesce(g.tool, g.src + '->' + g.dst) AS d")}
    return s


@dataclass
class CheckResult:
    base_count: int
    head_count: int
    new: list[LeakPath]
    fixed: list[LeakPath]
    changes: list[str]
    head_fix: Any = None

    @property
    def failed(self) -> bool:
        return bool(self.new)

    def headline(self) -> str:
        if not self.new and not self.fixed:
            return f"No change in leak paths ({self.head_count})."
        cause = "; ".join(self.changes[:3]) or "This change"
        parts = []
        if self.new:
            cross = sum(1 for p in self.new if p.kind == "cross-agent")
            parts.append(f"creates {len(self.new)} new leak path(s) ({cross} cross-agent)")
        if self.fixed:
            parts.append(f"closes {len(self.fixed)}")
        return f"{cause}: {' and '.join(parts)}. {self.base_count} -> {self.head_count}."


def describe_changes(base: Structure, head: Structure) -> list[str]:
    out: list[str] = []
    for a in sorted(head.agents - base.agents):
        out.append(f"adds agent {a}")
    gained: dict[str, list[str]] = {}
    for a, t in sorted(head.can_call - base.can_call):
        gained.setdefault(a, []).append(t)
    for a, ts in gained.items():
        servers = sorted({t.split(".", 1)[0] for t in ts})
        out.append(f"gives {a} {len(ts)} tool(s) from {', '.join(servers)}")
    lost: dict[str, list[str]] = {}
    for a, t in sorted(base.can_call - head.can_call):
        lost.setdefault(a, []).append(t)
    for a, ts in lost.items():
        out.append(f"removes {', '.join(ts)} from {a}")
    for a, b, g in sorted(head.handoffs - base.handoffs):
        if (a, b, not g) in base.handoffs:
            out.append(f"{'gates' if g else 'ungates'} the {a} -> {b} handoff")
        else:
            out.append(f"adds a{' gated' if g else 'n ungated'} {a} -> {b} handoff")
    for a, k, m in sorted(head.memory - base.memory):
        out.append(f"lets {a} {'read' if k == 'READS' else 'write'} {m}")
    for g in sorted(head.gates - base.gates):
        out.append(f"adds gate {g}")
    for g in sorted(base.gates - head.gates):
        out.append(f"removes gate {g}")
    return out


def check(base: Store, head: Store) -> CheckResult:
    bp, hp = leak_paths(base), leak_paths(head)
    bk, hk = {p.key for p in bp}, {p.key for p in hp}
    new = [p for p in hp if p.key not in bk]
    fixed = [p for p in bp if p.key not in hk]
    res = CheckResult(len(bp), len(hp), new, fixed, describe_changes(structure(base), structure(head)))
    if new:
        res.head_fix = plan_fix(head, hp)
    return res


def markdown(res: CheckResult, name: str) -> str:
    icon = "❌" if res.failed else "✅"
    lines = [f"## {icon} Prism change check: `{name}`", "", f"**{res.headline()}**", ""]
    if res.changes:
        lines += ["What changed in the agent graph:", ""] + [f"- {c}" for c in res.changes] + [""]
    if res.new:
        lines += ["| new leak path | kind |", "|---|---|"]
        for p in res.new[:30]:
            lines.append(f"| {' → '.join(short(n) for n in p.nodes)} | {p.kind} |")
        if len(res.new) > 30:
            lines.append(f"| … {len(res.new) - 30} more | |")
        lines.append("")
    if res.fixed:
        lines.append(f"Closed by this change: {len(res.fixed)} path(s).")
        lines.append("")
    if res.head_fix and res.head_fix.changes:
        f = res.head_fix
        lines += [f"Cheapest fix for the new state ({len(f.changes)} change(s), {f.before} → {f.after}, "
                  f"verified in Relate):", ""]
        for c in f.changes:
            lines.append(f"- {c.remedy} (closes {f.closes.get(c.id, 0)})")
            if c.yaml_hint:
                lines += ["  ```yaml", "  " + c.yaml_hint.replace("\n", "\n  "), "  ```"]
        lines.append("")
    lines.append("<sub>Generated by Prism on a Relate graph. "
                 "Leak path = untrusted input → private data → external sink with no human gate.</sub>")
    return "\n".join(lines) + "\n"
