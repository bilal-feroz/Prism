"""`prism bench`: the evaluation.

Two sets, each a folder of prism.yaml-style files:

  bench/incidents  public prompt-injection incidents rebuilt as configs
  bench/configs    multi-agent systems modelled on CrewAI and LangGraph
                   example projects, each with a hand-written `expect:`

For every file Prism builds the graph in Relate, classifies the tools, runs the
leak-path query and the fix. The per-agent baseline gets the same labels and
flags an agent only when it holds all three capabilities on its own, which is
how single-agent checks work. Both are scored against `expect.leaks`.

The ground truth was written by the author while writing each config, from
what each tool does, before running Prism. It is not independent; the README
says so.
"""

from __future__ import annotations

import json
import statistics
import time
from pathlib import Path
from typing import Any

from . import analyze as A
from .config import load_scenario
from .graph import build


def evaluate(path: Path) -> dict[str, Any]:
    sc = load_scenario(path)
    t0 = time.perf_counter()
    res = build(sc)
    paths = A.leak_paths(res.store)
    flagged = [a["id"] for a in A.per_agent_findings(res.store)]
    plan = A.plan_fix(res.store, paths) if paths else None
    elapsed = (time.perf_counter() - t0) * 1000
    cross = [p for p in paths if p.kind == "cross-agent"]
    row = {
        "name": sc.name,
        "file": path.as_posix(),
        "based_on": sc.meta.get("based_on", ""),
        "agents": len(sc.agents),
        "tools": len(sc.tools),
        "expect_leaks": bool(sc.expect.get("leaks", False)),
        "expect_cross_agent": bool(sc.expect.get("cross_agent", False)),
        "why": sc.expect.get("why", ""),
        "prism_paths": len(paths),
        "prism_cross_agent_paths": len(cross),
        "prism_flags": bool(paths),
        "per_agent_flagged_agents": flagged,
        "per_agent_flags": bool(flagged),
        "fix_changes": len(plan.changes) if plan else 0,
        "fix_cost": plan.cost if plan else 0,
        "fix_after": plan.after if plan else 0,
        "fix_method": plan.method if plan else "",
        "naive_changes": len(A.naive_fix(paths, {})) if paths else 0,
        "ms": round(elapsed, 1),
    }
    res.store.close()
    return row


def confusion(rows: list[dict[str, Any]], key: str) -> dict[str, int]:
    c = {"tp": 0, "fp": 0, "fn": 0, "tn": 0}
    for r in rows:
        truth, said = r["expect_leaks"], r[key]
        c[("t" if truth == said else "f") + ("p" if said else "n")] += 1
    return c


def _rate(a: int, b: int) -> str:
    return f"{a}/{b}" + (f" ({100 * a / b:.0f}%)" if b else "")


def run(repo: Path, out: Path | None = None) -> int:
    bench = repo / "bench"
    incidents = [evaluate(p) for p in sorted((bench / "incidents").glob("*.yaml"))]
    configs = [evaluate(p) for p in sorted((bench / "configs").glob("*.yaml"))]
    # The demo scenarios are larger; they show where the minimum cut beats the naive fix.
    scenarios = [evaluate(p) for p in sorted((repo / "scenarios").iterdir()) if (p / "prism.yaml").exists()]

    leaky = [r for r in configs if r["expect_leaks"]]
    cross_only = [r for r in configs if r["expect_cross_agent"]]
    harmless = [r for r in configs if not r["expect_leaks"]]
    prism_c = confusion(configs, "prism_flags")
    base_c = confusion(configs, "per_agent_flags")
    fixed = [r for r in configs if r["prism_paths"]]
    summary = {
        "incidents": {
            "n": len(incidents),
            "prism_flagged": sum(r["prism_flags"] for r in incidents),
            "per_agent_flagged": sum(r["per_agent_flags"] for r in incidents),
        },
        "configs": {
            "n": len(configs),
            "leaky": len(leaky),
            "cross_agent_only": len(cross_only),
            "harmless": len(harmless),
            "prism": prism_c,
            "per_agent": base_c,
            "cross_only_found_by_prism": sum(r["prism_flags"] for r in cross_only),
            "cross_only_found_by_per_agent": sum(r["per_agent_flags"] for r in cross_only),
            "total_leak_paths": sum(r["prism_paths"] for r in configs),
            "cross_agent_leak_paths": sum(r["prism_cross_agent_paths"] for r in configs),
        },
        "fix": {
            "systems": len(fixed),
            "all_verified_to_zero": all(r["fix_after"] == 0 for r in fixed),
            "mean_changes_min_cut": round(statistics.mean(r["fix_changes"] for r in fixed), 2) if fixed else 0,
            "mean_changes_naive": round(statistics.mean(r["naive_changes"] for r in fixed), 2) if fixed else 0,
            "exact": sum(r["fix_method"] == "exact" for r in fixed),
        },
        "median_ms_per_system": round(statistics.median(r["ms"] for r in incidents + configs), 1),
    }

    (bench / "results.json").write_text(json.dumps({"summary": summary, "incidents": incidents, "configs": configs,
                                                    "scenarios": scenarios}, indent=1), encoding="utf-8")
    md = render(summary, incidents, configs, scenarios)
    hist = bench / "HISTORY.md"
    if hist.exists():
        md += "\n" + hist.read_text(encoding="utf-8").replace("# How the results", "## How the results", 1)
    (out or bench / "RESULTS.md").write_text(md, encoding="utf-8")
    print(md.split("## Every system")[0])
    return 0


def render(s: dict[str, Any], incidents: list[dict[str, Any]], configs: list[dict[str, Any]],
           scenarios: list[dict[str, Any]]) -> str:
    c = s["configs"]
    p, b = c["prism"], c["per_agent"]
    lines = [
        "# Prism evaluation results",
        "",
        "Generated by `prism bench`. Every number below comes from building each system in a Relate store,",
        "classifying its tools automatically (rules, full-text, vectors; no human labels in the benchmark),",
        "and running the leak-path query. The per-agent baseline uses the same labels.",
        "",
        "**Ground truth is the author's.** Each config's `expect:` was written by hand from what the tools do,",
        "before running Prism. It is not an independent benchmark; treat these numbers as a sanity check.",
        "",
        "## Summary",
        "",
        "| | Prism | Per-agent check |",
        "|---|---|---|",
        f"| Public incidents flagged | {_rate(s['incidents']['prism_flagged'], s['incidents']['n'])} | {_rate(s['incidents']['per_agent_flagged'], s['incidents']['n'])} |",
        f"| Leaky multi-agent systems found | {_rate(p['tp'], c['leaky'])} | {_rate(b['tp'], c['leaky'])} |",
        f"| Cross-agent-only systems found | {_rate(c['cross_only_found_by_prism'], c['cross_agent_only'])} | {_rate(c['cross_only_found_by_per_agent'], c['cross_agent_only'])} |",
        f"| Harmless systems wrongly flagged | {_rate(p['fp'], c['harmless'])} | {_rate(b['fp'], c['harmless'])} |",
        "",
        f"- {c['n']} multi-agent systems: {c['leaky']} leaky by the author's label ({c['cross_agent_only']} of them only across agents), {c['harmless']} harmless.",
        f"- Prism found {c['total_leak_paths']} leak paths in them; {c['cross_agent_leak_paths']} are cross-agent, a path on which no single agent holds all three.",
        f"- Fix: across the {s['fix']['systems']} systems with leaks, the minimum cut needs {s['fix']['mean_changes_min_cut']} changes on average;"
        f" removing the sending tool at the end of every leak path needs {s['fix']['mean_changes_naive']}."
        f" Every plan was re-checked in Relate and closes all paths: {'yes' if s['fix']['all_verified_to_zero'] else 'NO'}"
        f" ({s['fix']['exact']} solved exactly).",
        f"- Median time per system (build the Relate store, classify, query, fix): {s['median_ms_per_system']} ms.",
        "",
        "Incidents are mostly single-agent, so this set mainly shows Prism agrees with per-agent checks there.",
        "The cross-agent rows are where the two differ.",
        "",
        "## Every system",
        "",
        "| system | based on | expect | Prism paths (cross) | per-agent flags | fix (naive) |",
        "|---|---|---|---|---|---|",
    ]
    for r in incidents + configs:
        exp = ("leak" + (", cross" if r["expect_cross_agent"] else "")) if r["expect_leaks"] else "none"
        ok = "✓" if r["prism_flags"] == r["expect_leaks"] else "✗"
        base_ok = "✓" if r["per_agent_flags"] == r["expect_leaks"] else "✗"
        flagged = ", ".join(r["per_agent_flagged_agents"]) or "none"
        fix = f"{r['fix_changes']} ({r['naive_changes']})" if r["prism_paths"] else "–"
        lines.append(f"| `{r['name']}` | {r['based_on']} | {exp} | {ok} {r['prism_paths']} ({r['prism_cross_agent_paths']}) "
                     f"| {base_ok} {flagged} | {fix} |")
    lines += ["", "## Fix quality on the larger demo scenarios", "",
              "| scenario | leak paths | minimum cut: changes (cost) | naive: changes | re-checked after cut |",
              "|---|---|---|---|---|"]
    for r in scenarios:
        if r["prism_paths"]:
            lines.append(f"| `{r['name']}` | {r['prism_paths']} | {r['fix_changes']} ({r['fix_cost']:g}) | {r['naive_changes']} | {r['fix_after']} left |")
        else:
            lines.append(f"| `{r['name']}` | 0 | – | – | – |")
    misses = [r for r in configs if r["prism_flags"] != r["expect_leaks"]]
    lines += ["", "## Where Prism disagrees with the label", ""]
    if not misses:
        lines.append("None.")
    for r in misses:
        what = "missed a leak" if r["expect_leaks"] else f"flagged {r['prism_paths']} path(s) in a system labelled harmless"
        lines.append(f"- `{r['name']}`: {what}. Label note: {r['why']}")
    return "\n".join(lines) + "\n"
