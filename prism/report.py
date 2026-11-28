"""Terminal and Markdown output."""

from __future__ import annotations

import os
import sys
from typing import Any

from .analyze import FixPlan, LeakPath


def _use_color() -> bool:
    return sys.stdout.isatty() and "NO_COLOR" not in os.environ


class C:
    on = _use_color()

    @classmethod
    def w(cls, code: str, s: str) -> str:
        return f"\033[{code}m{s}\033[0m" if cls.on else s


def red(s: str) -> str: return C.w("31", s)
def blue(s: str) -> str: return C.w("34", s)
def green(s: str) -> str: return C.w("32", s)
def bold(s: str) -> str: return C.w("1", s)
def dim(s: str) -> str: return C.w("2", s)
def white(s: str) -> str: return C.w("1;97", s)


def caps_badge(u: bool, p: bool, e: bool) -> str:
    return (red("U") if u else dim("."), blue("P") if p else dim("."), green("E") if e else dim("."))


def badge(u: bool, p: bool, e: bool) -> str:
    return "".join(caps_badge(u, p, e))


def short(node: str) -> str:
    return node.removeprefix("src:").removeprefix("sink:").removeprefix("data:")


def route(p: LeakPath) -> str:
    parts = []
    for n in p.nodes:
        if n.startswith("src:"):
            parts.append(red(short(n)))
        elif n.startswith("sink:"):
            parts.append(white(short(n)))
        elif n in p.private_agents:
            parts.append(blue(n))
        else:
            parts.append(n)
    return " -> ".join(parts)


def print_scan(name: str, description: str, agents: list[dict[str, Any]], paths: list[LeakPath],
               gated: list[dict[str, Any]], plan: FixPlan | None, limit: int = 12) -> None:
    out = sys.stdout.write
    out(f"\n{bold('Prism')} {dim('·')} {bold(name)}\n")
    if description:
        out(dim(description[:200]) + "\n")
    out(f"\n{bold('Agents')}  {dim('(U untrusted input, P private data, E sends out)')}\n")
    for a in agents:
        flag = white("  holds all three") if a["trifecta"] else ""
        out(f"  {badge(a['untrusted'], a['private'], a['external'])}  {a['id']}{dim('  ' + a['role']) if a.get('role') else ''}{flag}\n")
    cross = sum(1 for p in paths if p.kind == "cross-agent")
    single = len(paths) - cross
    flagged = [a["id"] for a in agents if a["trifecta"]]
    out(f"\n{bold('Per-agent check')}: {len(flagged)} agent(s) hold all three on their own"
        f"{(': ' + ', '.join(flagged)) if flagged else ''}\n")
    head = white(f"{len(paths)} leak path(s)") if paths else green("0 leak paths")
    out(f"{bold('Prism')}: {head}  ({cross} cross-agent, {single} single-agent)"
        f"{dim(f', {len(gated)} more held only by a human gate') if gated else ''}\n")
    for i, p in enumerate(paths[:limit]):
        tag = dim("cross ") if p.kind == "cross-agent" else red("single")
        if p.relay:
            tag += dim(" relay")
        out(f"  {dim(f'#{i:<3}')}{tag} {route(p)}\n")
    if len(paths) > limit:
        out(dim(f"  ... {len(paths) - limit} more (prism scan --all)\n"))
    if plan and plan.changes:
        print_fix(plan)


def print_fix(plan: FixPlan) -> None:
    out = sys.stdout.write
    n = len(plan.changes)
    out(f"\n{bold('Fix')}: {n} change(s), cost {plan.cost:g} ({plan.method} minimum cut)"
        f"  {white(str(plan.before))} -> {green(str(plan.after))} leak paths\n")
    for c in plan.changes:
        out(f"  - {c.remedy}  {dim(f'closes {plan.closes.get(c.id, 0)}, cost {c.cost:g}')}\n")
        if c.yaml_hint:
            out(dim("    " + c.yaml_hint.replace("\n", "\n    ")) + "\n")
    if plan.after == 0:
        out(dim("  verified: Relate reran the leak query with the cut applied (transaction rolled back)\n"))


def markdown_scan(name: str, paths: list[LeakPath], plan: FixPlan | None, agents: list[dict[str, Any]]) -> str:
    cross = sum(1 for p in paths if p.kind == "cross-agent")
    lines = [f"### Prism: `{name}`", ""]
    lines.append(f"**{len(paths)} leak path(s)**, {cross} cross-agent. "
                 f"Per-agent check flags {sum(1 for a in agents if a['trifecta'])} agent(s).")
    lines += ["", "| # | kind | route |", "|---|---|---|"]
    for i, p in enumerate(paths[:25]):
        lines.append(f"| {i} | {p.kind} | {' → '.join(short(n) for n in p.nodes)} |")
    if len(paths) > 25:
        lines.append(f"| | | … {len(paths) - 25} more |")
    if plan and plan.changes:
        lines += ["", f"**Fix** ({len(plan.changes)} change(s), {plan.before} → {plan.after}):", ""]
        lines += [f"- {c.remedy} (closes {plan.closes.get(c.id, 0)})" for c in plan.changes]
    return "\n".join(lines) + "\n"
