"""End-to-end tests: every test builds a real Relate store and queries it."""

from pathlib import Path

import pytest

from prism import analyze as A
from prism.cli import main
from prism.config import ConfigError, build_scenario, load_scenario
from prism.diff import check
from prism.explain import explain
from prism.graph import build
from prism.importers import from_crewai, from_langgraph
from prism.store import split_statements

ROOT = Path(__file__).resolve().parent.parent
SCEN = ROOT / "scenarios"


@pytest.fixture(scope="module")
def desk():
    res = build(load_scenario(SCEN / "support-desk"))
    yield res.store
    res.store.close()


def test_split_statements_respects_strings_and_comments():
    script = "CREATE (:A {s: 'a;b'}); // c; d\nMATCH (n) RETURN n /* x; y */;\n"
    assert split_statements(script) == ["CREATE (:A {s: 'a;b'})", "MATCH (n) RETURN n"]


def test_support_desk_is_cross_agent_only(desk):
    paths = A.leak_paths(desk)
    assert len(paths) == 24
    assert all(p.kind == "cross-agent" for p in paths)
    assert A.per_agent_findings(desk) == []


def test_every_leak_path_runs_source_private_agent_sink(desk):
    for p in A.leak_paths(desk):
        assert p.nodes[0].startswith("src:") and p.nodes[-1].startswith("sink:")
        assert p.private_agents, "a leak path needs an agent with private data"
        if not p.relay:
            assert len(set(p.nodes)) == len(p.nodes), "ACYCLIC: no node twice"


def test_fix_is_minimal_and_verified(desk):
    plan = A.plan_fix(desk)
    assert plan.method == "exact"
    assert plan.after == 0
    assert len(plan.changes) == 2
    assert {c.id for c in plan.changes} == {"handoff:analyst>notifier", "send:researcher>fetch.fetch"}
    # the what-if transaction rolled back
    assert A.count_leaks(desk) == 24


def test_greedy_cut_in_relate_reaches_zero(desk):
    steps = A.greedy_in_relate(desk)
    assert steps[-1]["remaining"] == 0
    assert A.count_leaks(desk) == 24


def test_gate_blocks_paths(desk):
    gated = A.gated_paths(desk)
    assert gated and all(any(g for g in r["gates"]) for r in gated)


def test_explain_names_label_provenance(desk):
    path = next(p for p in A.leak_paths(desk) if "notifier" in p.agents)
    e = explain(desk, path)
    assert "per-agent check passes it" in e["text"]
    assert "labelled" in e["text"]


def test_github_incident_is_single_agent():
    res = build(load_scenario(SCEN / "github-triage"))
    paths = A.leak_paths(res.store)
    assert paths and all(p.kind == "single-agent" for p in paths)
    assert [a["id"] for a in A.per_agent_findings(res.store)] == ["coding_agent"]
    res.store.close()


def test_fixed_desk_has_no_leaks():
    res = build(load_scenario(SCEN / "support-desk-fixed"))
    assert A.leak_paths(res.store) == []
    res.store.close()


def test_human_label_overrides_classifier():
    res = build(load_scenario(SCEN / "support-desk-fixed"))
    d = res.decisions["docs-allowlist.read_docs_page"]
    assert d.caps["external"] is False and d.by["external"] == "human"
    res.store.close()


def test_check_reports_new_paths_and_the_change():
    base = build(load_scenario(SCEN / "support-desk"))
    head_sc = load_scenario(SCEN / "support-desk")
    head_sc.agents["analyst"].tools.append("slack.slack_post_message")
    head = build(head_sc)
    res = check(base.store, head.store)
    assert res.failed and res.new
    assert any("gives analyst" in c for c in res.changes)
    base.store.close()
    head.store.close()


def test_whatif_gain_external_matches_a_real_change(desk):
    # Read-only prediction: routes that would leak if analyst could send out.
    predicted = A.what_if_capability(desk, "analyst")["external"]
    sc = load_scenario(SCEN / "support-desk")
    sc.agents["analyst"].tools.append("slack.slack_post_message")
    head = build(sc)
    new = [p for p in A.leak_paths(head.store) if p.sink == "sink:slack.slack_post_message"
           and p.nodes[-2] == "analyst"]
    assert len(new) == len(predicted)
    head.store.close()


def test_unknown_tool_is_a_config_error(tmp_path):
    with pytest.raises(ConfigError):
        build_scenario({"name": "x", "servers": {"s": {"tools": [{"name": "t"}]}},
                        "agents": {"a": {"tools": ["s.nope"]}}}, tmp_path)


def test_crewai_importer_turns_context_into_handoffs():
    data = from_crewai(SCEN / "recruiting-crew" / "source" / "config", {}, None, "t", memory=True)
    assert data["agents"]["screener"]["handoff_to"] == ["hr_analyst"]
    assert data["agents"]["scheduler"]["reads"] == ["crew_memory"]


def test_langgraph_importer_skips_start_and_end():
    data = from_langgraph(SCEN / "pr-pipeline" / "source" / "graph.json", {}, None, "t")
    assert set(data["agents"]) == {"triage", "coder", "reviewer", "announcer"}
    assert "coder" in data["agents"]["reviewer"]["handoff_to"]


def test_cli_check_exit_codes(tmp_path):
    assert main(["check", str(SCEN / "support-desk"), "--base", str(SCEN / "support-desk")]) == 0
    assert main(["check", str(SCEN / "support-desk"), "--base", str(SCEN / "support-desk-fixed"),
                 "--markdown-out", str(tmp_path / "c.md")]) == 1
    assert "Prism change check" in (tmp_path / "c.md").read_text(encoding="utf-8")


def test_committed_stores_open_and_match_their_configs():
    for d in sorted(p for p in SCEN.iterdir() if (p / "prism.yaml").exists()):
        sc = load_scenario(d)
        store = ROOT / "stores" / f"{sc.name}.rl"
        assert store.exists(), f"run `prism demo` to build {store}"
        fresh = build(sc)
        from prism.store import scratch_copy
        with scratch_copy(store) as s:
            assert {p.key for p in A.leak_paths(s)} == {p.key for p in A.leak_paths(fresh.store)}, sc.name
        fresh.store.close()


def test_relay_leak_through_shared_memory_is_found():
    # chapter_writer reads crew memory, reads private Notion pages, and writes
    # memory again: the leak passes the memory node twice.
    res = build(load_scenario(ROOT / "bench" / "configs" / "crewai-content-team-memory.yaml"))
    paths = A.leak_paths(res.store)
    assert paths and all(p.relay for p in paths)
    assert all(p.nodes.count("crew_memory") == 2 for p in paths)
    plan = A.plan_fix(res.store, paths)
    assert plan.after == 0
    res.store.close()


def test_render_to_url_counts_as_outbound():
    res = build(load_scenario(ROOT / "bench" / "incidents" / "echoleak-m365-copilot.yaml"))
    assert res.decisions["m365.render_markdown_image"].caps["external"]
    res.store.close()
