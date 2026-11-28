"""prism: find cross-agent data-leak paths before you deploy."""

from __future__ import annotations

import argparse
import copy
import json
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

import yaml

from . import __version__
from . import analyze as A
from .config import ConfigError, ServerDef, ToolDef, load_catalog, load_scenario
from .diff import check, markdown
from .explain import explain
from .graph import build, describe
from .report import bold, dim, green, print_fix, print_scan, red, white, markdown_scan, badge
from .store import Store, scratch_copy

REPO = Path(__file__).resolve().parent.parent


@contextmanager
def open_target(target: str) -> Iterator[Store]:
    """A scenario directory is built in memory; a .rl store is opened as a scratch copy."""
    p = Path(target)
    if p.suffix == ".rl":
        if not p.exists():
            raise ConfigError(f"no store at {p}")
        with scratch_copy(p) as s:
            yield s
    else:
        res = build(load_scenario(p))
        try:
            yield res.store
        finally:
            res.store.close()


def _name(store: Store) -> tuple[str, str]:
    d = describe(store)
    return d["name"], d.get("description", "")


# -- commands -----------------------------------------------------------------


def cmd_build(args: argparse.Namespace) -> int:
    sc = load_scenario(args.scenario)
    out = Path(args.store or REPO / "stores" / f"{sc.name}.rl")
    res = build(sc, out)
    s = A.summary(res.store)
    res.store.close()
    c = res.counts
    try:
        shown = out.resolve().relative_to(Path.cwd())
    except ValueError:
        shown = out
    print(f"built {bold(str(shown))}: {c.get('Agent', 0)} agents, {c.get('Tool', 0)} tools, "
          f"{c.get('FLOW', 0)} flows -> {white(str(s['leak_paths']))} leak paths "
          f"({s['cross_agent']} cross-agent)")
    return 0


def cmd_scan(args: argparse.Namespace) -> int:
    with open_target(args.target) as s:
        paths = A.leak_paths(s)
        plan = A.plan_fix(s, paths) if paths else None
        name, desc = _name(s)
        if args.json:
            print(json.dumps({"scenario": name, **A.summary(s), "paths": [p.as_dict() for p in paths],
                              "fix": [c.__dict__ for c in plan.changes] if plan else []}, indent=2))
        elif args.markdown:
            print(markdown_scan(name, paths, plan, A.agent_caps(s)))
        else:
            print_scan(name, desc, A.agent_caps(s), paths, A.gated_paths(s), plan,
                       limit=len(paths) if args.all else 12)
        return 3 if (args.fail_on_leak and paths) else 0


def cmd_fix(args: argparse.Namespace) -> int:
    with open_target(args.target) as s:
        paths = A.leak_paths(s)
        if not paths:
            print(green("0 leak paths: nothing to fix."))
            return 0
        plan = A.plan_fix(s, paths)
        if args.json:
            print(json.dumps({"before": plan.before, "after": plan.after, "cost": plan.cost, "method": plan.method,
                              "changes": [{**c.__dict__, "closes": plan.closes[c.id]} for c in plan.changes]},
                             indent=2))
            return 0
        print_fix(plan)
        print(f"\n{bold('Best single changes')} {dim('(leak paths each closes on its own)')}")
        for c, n in A.best_single(s, paths)[: args.top]:
            print(f"  {n:>3}/{len(paths)}  {c.remedy} {dim(f'(cost {c.cost:g})')}")
        print(f"\n{bold('Greedy cut, computed by Relate')} {dim('(edge_load.cypher, cut, rerun, in a rolled-back transaction)')}")
        for st in A.greedy_in_relate(s):
            print(f"  cut {st['flow']:<45} {dim('through')} {st['paths_through']:>3}  -> {st['remaining']} left")
        naive = A.naive_fix(paths, A.flows(s))
        print(f"\n{bold('Naive fix')} {dim('(strip the sending tool from every agent at the end of a path)')}: "
              f"{len(naive)} change(s) vs {len(plan.changes)}")
        return 0


def cmd_explain(args: argparse.Namespace) -> int:
    with open_target(args.target) as s:
        paths = A.leak_paths(s)
        if not paths:
            print(green("0 leak paths."))
            return 0
        if args.path >= len(paths):
            print(red(f"path #{args.path} does not exist (0..{len(paths) - 1})"))
            return 2
        e = explain(s, paths[args.path])
        if args.json:
            print(json.dumps(e, indent=2, default=str))
            return 0
        print(f"\n{bold(f'Leak path #{args.path}')} ({e['kind']})")
        print("  " + " -> ".join(e["route"]) + "\n")
        for st in e["steps"]:
            print(f"  {st['step']}. {st['kind']:<12} {st['from']} -> {st['to']}  {dim(st['tool'] or '')}")
        print("\n" + e["text"] + "\n")
        if args.cypher:
            print(dim(e["cypher"]))
        return 0


def _load_base(args: argparse.Namespace):
    if args.against:
        return scratch_copy(args.against)
    if args.base:
        @contextmanager
        def _b():
            r = build(load_scenario(args.base))
            try:
                yield r.store
            finally:
                r.store.close()
        return _b()
    raise ConfigError("check needs --against STORE.rl or --base SCENARIO_DIR")


def cmd_check(args: argparse.Namespace) -> int:
    head = build(load_scenario(args.scenario))
    try:
        with _load_base(args) as base:
            res = check(base, head.store)
        name = describe(head.store)["name"]
        md = markdown(res, name)
        if args.markdown_out:
            Path(args.markdown_out).write_text(md, encoding="utf-8")
        if args.json_out:
            Path(args.json_out).write_text(json.dumps({
                "scenario": name, "failed": res.failed, "base": res.base_count, "head": res.head_count,
                "new": [p.as_dict() for p in res.new], "fixed": [p.as_dict() for p in res.fixed],
                "changes": res.changes, "headline": res.headline()}, indent=2), encoding="utf-8")
        mark = red("FAIL") if res.failed else green("PASS")
        print(f"{mark} {bold(name)}: {res.headline()}")
        for p in res.new[:10]:
            print(f"  {red('+')} {' -> '.join(p.nodes)}  {dim(p.kind)}")
        if res.head_fix:
            print_fix(res.head_fix)
        return 1 if res.failed else 0
    finally:
        head.store.close()


def cmd_whatif(args: argparse.Namespace) -> int:
    if args.gain:
        with open_target(args.target) as s:
            rows = A.what_if_capability(s, args.agent)[args.gain]
            word = {"external": "a tool that sends data out", "private": "access to private data",
                    "untrusted": "untrusted input"}[args.gain]
            print(f"If {bold(args.agent)} gains {word}: {white(str(len(rows)))} new leak route(s)"
                  f" {dim('(read-only query: whatif_gain_' + args.gain + '.cypher)')}")
            for r in rows[:15]:
                print("  " + " -> ".join(r["route"]))
            return 0
    base_sc = load_scenario(args.target)
    head_sc = copy.deepcopy(base_sc)
    if args.agent not in head_sc.agents:
        raise ConfigError(f"unknown agent '{args.agent}'")
    catalog = load_catalog()
    added: list[str] = []
    for key in args.add_server or []:
        if key not in head_sc.servers:
            if key not in catalog:
                raise ConfigError(f"'{key}' is not in the built-in catalog; add it to prism.yaml instead")
            head_sc.servers[key] = ServerDef(key=key, catalog=key, tools=[
                ToolDef(key, t["name"], t.get("description", ""), "catalog") for t in catalog[key]["tools"]])
        added += [t.id for t in head_sc.servers[key].tools]
    added += args.add_tool or []
    agent = head_sc.agents[args.agent]
    agent.tools += [t for t in added if t not in agent.tools]
    b, h = build(base_sc), build(head_sc)
    try:
        res = check(b.store, h.store)
        mark = red("UNSAFE") if res.failed else green("SAFE")
        print(f"{mark} {res.headline()}")
        for p in res.new[:12]:
            print(f"  {red('+')} {' -> '.join(p.nodes)}  {dim(p.kind)}")
        if res.head_fix:
            print_fix(res.head_fix)
        return 1 if res.failed else 0
    finally:
        b.store.close()
        h.store.close()


def cmd_labels(args: argparse.Namespace) -> int:
    sc = load_scenario(args.scenario)
    res = build(sc)
    used = {t for a in sc.agents.values() for t in a.tools}
    labels_path = sc.root / "labels.yaml"
    human = yaml.safe_load(labels_path.read_text(encoding="utf-8")) if labels_path.exists() else {}
    human = human or {}
    changed = False
    for tid, d in sorted(res.decisions.items()):
        if args.used and tid not in used:
            continue
        if args.unconfirmed and d.confirmed:
            continue
        caps = badge(d.caps["untrusted"], d.caps["private"], d.caps["external"])
        prov = ", ".join(f"{c[0]}:{d.by[c]}" for c in ("untrusted", "private", "external") if d.caps[c])
        print(f"{caps}  {tid:<42} {dim(prov or 'no capability')}{green(' (confirmed)') if d.confirmed else ''}")
        if args.verbose:
            for e in d.evidence:
                print(dim(f"      {e.capability:<9} {e.labeled_by:<8} {e.confidence:.2f}  {e.evidence}"))
        if args.review and not d.confirmed:
            entry = dict(human.get(tid, {}))
            for cap in ("untrusted", "private", "external"):
                if cap in entry:
                    continue
                ans = input(f"    {cap}? [{'Y/n' if d.caps[cap] else 'y/N'}] ").strip().lower()
                entry[cap] = d.caps[cap] if ans == "" else ans.startswith("y")
            human[tid] = entry
            changed = True
    if changed:
        labels_path.write_text("# Human-confirmed capability labels (labeled_by: human).\n"
                               + yaml.safe_dump(human, sort_keys=True), encoding="utf-8")
        print(green(f"wrote {labels_path}"))
    res.store.close()
    return 0


def cmd_probe(args: argparse.Namespace) -> int:
    from .probe import probe_scenario
    report = probe_scenario(Path(args.scenario), args.server, args.timeout)
    for k, v in report.items():
        print(f"  {k:<20} {v}")
    return 0 if not any(str(v).startswith("failed") for v in report.values()) else 1


def cmd_export(args: argparse.Namespace) -> int:
    from .export import export
    with open_target(args.target) as s:
        name, _ = _name(s)
        out = Path(args.out or REPO / "web" / "public" / "data" / f"{name}.json")
        data = export(s, out, describe(s).get("costs") or None)
    print(f"exported {out} ({len(data['graph']['nodes'])} nodes, {len(data['graph']['rels'])} relationships, "
          f"{len(data['analysis']['leak_paths'])} leak paths)")
    return 0


def cmd_import(args: argparse.Namespace) -> int:
    from .importers import from_crewai, from_langgraph, write_scenario
    tools_map = yaml.safe_load(Path(args.tools).read_text(encoding="utf-8")) if args.tools else {}
    out = Path(args.out)
    name = args.name or out.name
    if args.framework == "crewai":
        data = from_crewai(Path(args.source), tools_map or {}, args.mcp_config, name, args.memory)
    else:
        data = from_langgraph(Path(args.source), tools_map or {}, args.mcp_config, name)
    path = write_scenario(data, out)
    print(f"wrote {path} ({len(data['agents'])} agents)")
    return 0


def cmd_demo(args: argparse.Namespace) -> int:
    from .webdata import build_all
    return build_all(REPO, only=args.only)


def cmd_bench(args: argparse.Namespace) -> int:
    from .bench import run
    return run(REPO, Path(args.out) if args.out else None)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="prism", description=__doc__)
    ap.add_argument("--version", action="version", version=f"prism {__version__}")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("build", help="build a scenario into a .rl store (stores/<name>.rl)")
    p.add_argument("scenario")
    p.add_argument("--store")
    p.set_defaults(fn=cmd_build)

    p = sub.add_parser("scan", help="list leak paths (scenario dir or .rl store)")
    p.add_argument("target")
    p.add_argument("--json", action="store_true")
    p.add_argument("--markdown", action="store_true")
    p.add_argument("--all", action="store_true")
    p.add_argument("--fail-on-leak", action="store_true", help="exit 3 when any leak path exists")
    p.set_defaults(fn=cmd_scan)

    p = sub.add_parser("fix", help="the cheapest set of changes that closes every leak path")
    p.add_argument("target")
    p.add_argument("--json", action="store_true")
    p.add_argument("--top", type=int, default=5)
    p.set_defaults(fn=cmd_fix)

    p = sub.add_parser("explain", help="explain one leak path step by step")
    p.add_argument("target")
    p.add_argument("--path", type=int, default=0)
    p.add_argument("--json", action="store_true")
    p.add_argument("--cypher", action="store_true", help="also print the Cypher behind it")
    p.set_defaults(fn=cmd_explain)

    p = sub.add_parser("check", help="CI gate: fail when a change adds leak paths")
    p.add_argument("scenario")
    p.add_argument("--against", help="baseline .rl store (the approved snapshot)")
    p.add_argument("--base", help="baseline scenario directory (e.g. the base branch checkout)")
    p.add_argument("--markdown-out")
    p.add_argument("--json-out")
    p.set_defaults(fn=cmd_check)

    p = sub.add_parser("whatif", help="is it safe to give an agent this server / tool / capability?")
    p.add_argument("target")
    p.add_argument("--agent", required=True)
    p.add_argument("--add-server", action="append")
    p.add_argument("--add-tool", action="append")
    p.add_argument("--gain", choices=["external", "private", "untrusted"])
    p.set_defaults(fn=cmd_whatif)

    p = sub.add_parser("labels", help="show tool labels and their provenance; --review to confirm them")
    p.add_argument("scenario")
    p.add_argument("--review", action="store_true")
    p.add_argument("--unconfirmed", action="store_true")
    p.add_argument("--used", action="store_true", help="only tools some agent can call")
    p.add_argument("-v", "--verbose", action="store_true")
    p.set_defaults(fn=cmd_labels)

    p = sub.add_parser("probe", help="ask each MCP server for its tools (tools/list) -> tools.lock.json")
    p.add_argument("scenario")
    p.add_argument("--server")
    p.add_argument("--timeout", type=float, default=30.0)
    p.set_defaults(fn=cmd_probe)

    p = sub.add_parser("export", help="export a store as JSON for the 3D view")
    p.add_argument("target")
    p.add_argument("--out")
    p.set_defaults(fn=cmd_export)

    p = sub.add_parser("import", help="create a prism.yaml from a CrewAI or LangGraph project")
    p.add_argument("framework", choices=["crewai", "langgraph"])
    p.add_argument("source", help="CrewAI config dir (agents.yaml, tasks.yaml) or LangGraph graph JSON")
    p.add_argument("--tools", help="YAML map of agent -> [server | server.tool]")
    p.add_argument("--mcp-config", help="MCP config path, relative to the output dir")
    p.add_argument("--memory", action="store_true", help="CrewAI: the crew shares memory (memory=True)")
    p.add_argument("--name")
    p.add_argument("--out", required=True)
    p.set_defaults(fn=cmd_import)

    p = sub.add_parser("demo", help="build every scenario into stores/ and export the web data")
    p.add_argument("--only")
    p.set_defaults(fn=cmd_demo)

    p = sub.add_parser("bench", help="run the evaluation (incidents + cross-agent benchmark)")
    p.add_argument("--out")
    p.set_defaults(fn=cmd_bench)

    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except (AttributeError, ValueError):
            pass
    try:
        return args.fn(args)
    except ConfigError as e:
        print(red(f"prism: {e}"), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
