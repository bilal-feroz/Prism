"""Turn CrewAI and LangGraph projects into a prism.yaml.

Neither framework keeps tool wiring in its config files (CrewAI attaches tools
in crew.py, LangGraph in code), so both importers take a small tools map:

    agent_or_node_name: [server, server.tool, ...]

CrewAI
  agents.yaml + tasks.yaml. Tasks run in order, and each task's output reaches
  the next task's agent, so consecutive tasks become handoffs; an explicit
  `context:` list replaces that with handoffs from the named tasks' agents.
  `--memory` adds the crew's shared memory (CrewAI `memory=True`), which every
  agent reads and writes.

LangGraph
  the JSON of graph.get_graph().to_json(): every node except __start__/__end__
  is an agent, every edge a handoff. The graph state is passed along the edges.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import yaml


def _clean(s: Any) -> str:
    return " ".join(str(s or "").split())


def _agent_tools(spec: list[str]) -> dict[str, list[str]]:
    servers = [s for s in spec if "." not in s]
    tools = [s for s in spec if "." in s]
    out: dict[str, list[str]] = {}
    if servers:
        out["servers"] = servers
    if tools:
        out["tools"] = tools
    return out


def from_crewai(config_dir: Path, tools_map: dict[str, list[str]], mcp_config: str | None,
                name: str, memory: bool = False) -> dict[str, Any]:
    agents = yaml.safe_load((config_dir / "agents.yaml").read_text(encoding="utf-8")) or {}
    tasks = yaml.safe_load((config_dir / "tasks.yaml").read_text(encoding="utf-8")) or {}
    out: dict[str, Any] = {"name": name, "framework": "crewai",
                           "based_on": f"CrewAI project ({config_dir.as_posix()})"}
    if mcp_config:
        out["mcp_config"] = mcp_config
    out_agents: dict[str, Any] = {}
    for key, spec in agents.items():
        a: dict[str, Any] = {"role": _clean(spec.get("role")), "description": _clean(spec.get("goal"))}
        a.update(_agent_tools(tools_map.get(key, [])))
        out_agents[key] = a
    handoffs: set[tuple[str, str]] = set()
    order = list(tasks.items())
    for i, (tkey, t) in enumerate(order):
        agent = t.get("agent")
        if agent not in out_agents:
            continue
        ctx = t.get("context")
        if ctx:
            for c in ctx:
                src = tasks.get(c, {}).get("agent")
                if src and src != agent:
                    handoffs.add((src, agent))
        elif i > 0:
            prev = order[i - 1][1].get("agent")
            if prev and prev != agent:
                handoffs.add((prev, agent))
    for src, dst in sorted(handoffs):
        out_agents[src].setdefault("handoff_to", []).append(dst)
    if memory:
        out["memory"] = {"crew_memory": {"description": "CrewAI shared memory (memory=True): short-term, long-term and entity memory shared by the crew"}}
        for a in out_agents.values():
            a["reads"] = ["crew_memory"]
            a["writes"] = ["crew_memory"]
    out["agents"] = out_agents
    return out


def from_langgraph(graph_json: Path, tools_map: dict[str, list[str]], mcp_config: str | None,
                   name: str) -> dict[str, Any]:
    g = json.loads(graph_json.read_text(encoding="utf-8"))
    skip = {"__start__", "__end__"}
    nodes = [n for n in g.get("nodes", []) if str(n.get("id")) not in skip]
    out: dict[str, Any] = {"name": name, "framework": "langgraph",
                           "based_on": f"LangGraph graph export ({graph_json.name})"}
    if mcp_config:
        out["mcp_config"] = mcp_config
    agents: dict[str, Any] = {}
    for n in nodes:
        nid = str(n["id"])
        data = n.get("data") or {}
        desc = data.get("name") if isinstance(data, dict) else None
        a: dict[str, Any] = {"role": nid.replace("_", " "), "description": _clean(desc or "")}
        a.update(_agent_tools(tools_map.get(nid, [])))
        agents[nid] = a
    for e in g.get("edges", []):
        s, t = str(e.get("source")), str(e.get("target"))
        if s in agents and t in agents and s != t:
            lst = agents[s].setdefault("handoff_to", [])
            if t not in lst:
                lst.append(t)
    out["agents"] = agents
    return out


def write_scenario(data: dict[str, Any], out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "prism.yaml"
    path.write_text(yaml.safe_dump(data, sort_keys=False, width=100), encoding="utf-8")
    return path
