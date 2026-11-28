"""Load a scenario: prism.yaml (topology) + MCP client config (servers) + tool lists."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from importlib import resources
from pathlib import Path
from typing import Any

import yaml


class ConfigError(ValueError):
    pass


@dataclass
class ToolDef:
    server: str
    name: str
    description: str = ""
    source: str = "catalog"  # inline | lock (live tools/list) | catalog

    @property
    def id(self) -> str:
        return f"{self.server}.{self.name}"


@dataclass
class ServerDef:
    key: str
    command: str = ""
    args: list[str] = field(default_factory=list)
    url: str = ""
    description: str = ""
    catalog: str | None = None
    tools: list[ToolDef] = field(default_factory=list)


@dataclass
class Handoff:
    to: str
    gated: bool = False
    via: str = "handoff"
    cut_cost: float | None = None


@dataclass
class AgentDef:
    id: str
    name: str
    role: str = ""
    description: str = ""
    framework: str = ""
    tools: list[str] = field(default_factory=list)  # tool ids, resolved
    reads: list[str] = field(default_factory=list)
    writes: list[str] = field(default_factory=list)
    handoffs: list[Handoff] = field(default_factory=list)


@dataclass
class MemoryDef:
    id: str
    name: str
    description: str = ""
    untrusted: bool = False
    private: bool = False


@dataclass
class GateDef:
    id: str
    kind: str  # tool | handoff
    tool: str | None = None
    agent: str | None = None
    src: str | None = None
    dst: str | None = None
    approver: str = "human"
    note: str = ""


@dataclass
class Scenario:
    name: str
    root: Path
    description: str = ""
    servers: dict[str, ServerDef] = field(default_factory=dict)
    agents: dict[str, AgentDef] = field(default_factory=dict)
    memory: dict[str, MemoryDef] = field(default_factory=dict)
    gates: list[GateDef] = field(default_factory=list)
    labels: dict[str, dict[str, Any]] = field(default_factory=dict)
    costs: dict[str, float] = field(default_factory=dict)
    expect: dict[str, Any] = field(default_factory=dict)
    meta: dict[str, Any] = field(default_factory=dict)

    @property
    def tools(self) -> dict[str, ToolDef]:
        return {t.id: t for s in self.servers.values() for t in s.tools}


# --------------------------------------------------------------------------
# catalog


def load_catalog() -> dict[str, dict[str, Any]]:
    text = resources.files("prism").joinpath("catalog", "servers.yaml").read_text(encoding="utf-8")
    return yaml.safe_load(text)


def match_catalog(key: str, command: str, args: list[str], catalog: dict[str, Any]) -> str | None:
    """Find the catalog entry for a server: its key first, then its package name."""
    if key in catalog:
        return key
    hay = " ".join([key, command, *args]).lower()
    # Longest pattern wins, so "server-github" beats a bare "github" elsewhere.
    best: tuple[int, str] | None = None
    for name, entry in catalog.items():
        for pat in entry.get("match", []):
            if pat.lower() in hay and (best is None or len(pat) > best[0]):
                best = (len(pat), name)
    return best[1] if best else None


# --------------------------------------------------------------------------
# MCP client configs


def read_mcp_config(path: Path) -> dict[str, dict[str, Any]]:
    """Read the mcpServers block of a Claude Desktop / Claude Code / Cursor config.

    VS Code's `servers` key is accepted too.
    """
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise ConfigError(f"{path}: not valid JSON ({e})") from e
    block = data.get("mcpServers", data.get("servers"))
    if not isinstance(block, dict):
        raise ConfigError(f"{path}: no mcpServers block")
    return block


def read_tools_lock(root: Path) -> dict[str, list[dict[str, str]]]:
    lock = root / "tools.lock.json"
    if not lock.exists():
        return {}
    data = json.loads(lock.read_text(encoding="utf-8"))
    return {k: v.get("tools", v) if isinstance(v, dict) else v for k, v in data.get("servers", data).items()}


# --------------------------------------------------------------------------
# scenario


def _as_list(v: Any) -> list[Any]:
    if v is None:
        return []
    return v if isinstance(v, list) else [v]


def load_scenario(path: str | Path) -> Scenario:
    p = Path(path)
    yml = p / "prism.yaml" if p.is_dir() else p
    if not yml.exists():
        raise ConfigError(f"no prism.yaml at {yml}")
    root = yml.parent
    raw = yaml.safe_load(yml.read_text(encoding="utf-8")) or {}
    return build_scenario(raw, root)


def build_scenario(raw: dict[str, Any], root: Path) -> Scenario:
    catalog = load_catalog()
    sc = Scenario(
        name=str(raw.get("name") or root.name),
        root=root,
        description=str(raw.get("description", "")).strip(),
        costs={k: float(v) for k, v in (raw.get("costs") or {}).items()},
        expect=raw.get("expect") or {},
        meta={k: raw[k] for k in ("based_on", "source", "notes") if k in raw},
    )

    # 1. servers from MCP client config files
    for cfg in _as_list(raw.get("mcp_config")):
        for key, spec in read_mcp_config(root / cfg).items():
            sc.servers[key] = ServerDef(
                key=key,
                command=str(spec.get("command", "")),
                args=[str(a) for a in spec.get("args", [])],
                url=str(spec.get("url", "")),
            )

    # 2. servers declared (or extended) inline
    for key, spec in (raw.get("servers") or {}).items():
        spec = spec or {}
        s = sc.servers.setdefault(key, ServerDef(key=key))
        s.description = str(spec.get("description", s.description))
        s.command = str(spec.get("command", s.command))
        s.args = [str(a) for a in spec.get("args", s.args)]
        if spec.get("catalog"):
            s.catalog = str(spec["catalog"])
        for t in spec.get("tools") or []:
            t = {"name": t} if isinstance(t, str) else t
            s.tools.append(ToolDef(key, str(t["name"]), str(t.get("description", "")), "inline"))

    # 3. tool lists: inline > tools.lock.json (live probe) > built-in catalog
    lock = read_tools_lock(root)
    for key, s in sc.servers.items():
        if s.tools:
            continue
        if key in lock:
            s.tools = [ToolDef(key, t["name"], t.get("description", ""), "lock") for t in lock[key]]
            continue
        entry = s.catalog or match_catalog(key, s.command, s.args, catalog)
        if entry is None or entry not in catalog:
            raise ConfigError(
                f"server '{key}': no tools known. Add a tools list under servers.{key} in prism.yaml, "
                f"or run `prism probe {root}` to ask the server (tools/list)."
            )
        s.catalog = entry
        s.tools = [ToolDef(key, t["name"], t.get("description", ""), "catalog") for t in catalog[entry]["tools"]]

    tool_ids = sc.tools

    # 4. memory
    for key, spec in (raw.get("memory") or {}).items():
        spec = spec or {}
        sc.memory[key] = MemoryDef(
            id=key,
            name=str(spec.get("name", key)),
            description=str(spec.get("description", "")),
            untrusted=bool(spec.get("untrusted", False)),
            private=bool(spec.get("private", False)),
        )

    # 5. agents
    for key, spec in (raw.get("agents") or {}).items():
        spec = spec or {}
        a = AgentDef(
            id=key,
            name=str(spec.get("name", key)),
            role=str(spec.get("role", "")),
            description=str(spec.get("description", spec.get("goal", ""))).strip(),
            framework=str(spec.get("framework", raw.get("framework", ""))),
        )
        chosen: list[str] = []
        for srv in _as_list(spec.get("servers")):
            if srv not in sc.servers:
                raise ConfigError(f"agent '{key}': unknown server '{srv}'")
            chosen += [t.id for t in sc.servers[srv].tools]
        for tid in _as_list(spec.get("tools")):
            if tid not in tool_ids:
                raise ConfigError(f"agent '{key}': unknown tool '{tid}' (use server.tool)")
            chosen.append(tid)
        excluded = set(_as_list(spec.get("exclude")))
        a.tools = [t for i, t in enumerate(chosen) if t not in excluded and t not in chosen[:i]]
        for m in _as_list(spec.get("reads")):
            a.reads.append(_memory_ref(sc, key, m))
        for m in _as_list(spec.get("writes")):
            a.writes.append(_memory_ref(sc, key, m))
        for h in _as_list(spec.get("handoff_to")):
            if isinstance(h, str):
                a.handoffs.append(Handoff(to=h))
            else:
                a.handoffs.append(
                    Handoff(
                        to=str(h["to"]),
                        gated=bool(h.get("gate", False)),
                        via=str(h.get("via", "handoff")),
                        cut_cost=h.get("cut_cost"),
                    )
                )
        sc.agents[key] = a

    for a in sc.agents.values():
        for h in a.handoffs:
            if h.to not in sc.agents:
                raise ConfigError(f"agent '{a.id}': hands off to unknown agent '{h.to}'")

    # 6. gates
    for i, g in enumerate(raw.get("gates") or [], start=1):
        gid = str(g.get("id", f"gate{i}"))
        if "handoff" in g:
            src, _, dst = str(g["handoff"]).partition("->")
            src, dst = src.strip(), dst.strip()
            if src not in sc.agents or dst not in sc.agents:
                raise ConfigError(f"gate {gid}: handoff '{g['handoff']}' names an unknown agent")
            sc.gates.append(GateDef(gid, "handoff", src=src, dst=dst,
                                    approver=str(g.get("approver", "human")), note=str(g.get("note", ""))))
            for h in sc.agents[src].handoffs:
                if h.to == dst:
                    h.gated = True
        elif "tool" in g:
            tid = str(g["tool"])
            if tid not in tool_ids:
                raise ConfigError(f"gate {gid}: unknown tool '{tid}'")
            sc.gates.append(GateDef(gid, "tool", tool=tid, agent=g.get("agent"),
                                    approver=str(g.get("approver", "human")), note=str(g.get("note", ""))))
        else:
            raise ConfigError(f"gate {gid}: needs `tool:` or `handoff:`")

    # 7. human labels: labels.yaml beside prism.yaml, then inline `labels:`
    labels_file = root / "labels.yaml"
    if labels_file.exists():
        sc.labels.update(yaml.safe_load(labels_file.read_text(encoding="utf-8")) or {})
    sc.labels.update(raw.get("labels") or {})
    for tid in sc.labels:
        if tid not in tool_ids:
            raise ConfigError(f"labels: unknown tool '{tid}'")
    return sc


def _memory_ref(sc: Scenario, agent: str, m: str) -> str:
    if m not in sc.memory:
        sc.memory[m] = MemoryDef(id=m, name=m)
    return m
