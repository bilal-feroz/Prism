"""Ask MCP servers for their real tools (tools/list over stdio).

The result is written to tools.lock.json beside prism.yaml, so later builds
(and CI) use the live tool names and descriptions without starting servers.
"""

from __future__ import annotations

import json
import os
import queue
import shutil
import subprocess
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROTOCOL = "2025-06-18"


class ProbeError(RuntimeError):
    pass


def _reader(stream, q: "queue.Queue[str | None]") -> None:
    for line in iter(stream.readline, ""):
        q.put(line)
    q.put(None)


def list_tools(command: str, args: list[str], env: dict[str, str] | None = None,
               timeout: float = 30.0, cwd: Path | None = None) -> list[dict[str, str]]:
    exe = shutil.which(command) or command
    proc = subprocess.Popen(
        [exe, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True, encoding="utf-8", env={**os.environ, **(env or {})}, cwd=cwd,
    )
    q: "queue.Queue[str | None]" = queue.Queue()
    threading.Thread(target=_reader, args=(proc.stdout, q), daemon=True).start()

    def send(msg: dict[str, Any]) -> None:
        assert proc.stdin is not None
        proc.stdin.write(json.dumps(msg) + "\n")
        proc.stdin.flush()

    def wait_for(msg_id: int) -> dict[str, Any]:
        while True:
            try:
                line = q.get(timeout=timeout)
            except queue.Empty as e:
                raise ProbeError(f"no answer from `{command}` within {timeout:g}s") from e
            if line is None:
                raise ProbeError(f"`{command}` exited before answering")
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue  # a server that logs to stdout
            if msg.get("id") == msg_id:
                if "error" in msg:
                    raise ProbeError(f"`{command}`: {msg['error']}")
                return msg["result"]

    try:
        send({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": PROTOCOL, "capabilities": {},
            "clientInfo": {"name": "prism-probe", "version": "0.1"}}})
        wait_for(1)
        send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        tools: list[dict[str, str]] = []
        cursor = None
        for i in range(2, 50):
            params = {"cursor": cursor} if cursor else {}
            send({"jsonrpc": "2.0", "id": i, "method": "tools/list", "params": params})
            res = wait_for(i)
            tools += [{"name": t["name"], "description": (t.get("description") or "").strip()}
                      for t in res.get("tools", [])]
            cursor = res.get("nextCursor")
            if not cursor:
                break
        return tools
    finally:
        try:
            proc.stdin.close()  # type: ignore[union-attr]
        except OSError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def probe_scenario(root: Path, only: str | None = None, timeout: float = 30.0) -> dict[str, Any]:
    from .config import read_mcp_config
    import yaml

    raw = yaml.safe_load((root / "prism.yaml").read_text(encoding="utf-8")) or {}
    cfgs = raw.get("mcp_config") or []
    cfgs = cfgs if isinstance(cfgs, list) else [cfgs]
    lock_path = root / "tools.lock.json"
    lock = json.loads(lock_path.read_text(encoding="utf-8")) if lock_path.exists() else {"servers": {}}
    report: dict[str, Any] = {}
    for cfg in cfgs:
        for key, spec in read_mcp_config(root / cfg).items():
            if only and key != only:
                continue
            if "command" not in spec:
                report[key] = "skipped: not a stdio server"
                continue
            try:
                tools = list_tools(spec["command"], [str(a) for a in spec.get("args", [])],
                                   {k: str(v) for k, v in (spec.get("env") or {}).items()}, timeout, cwd=root)
            except (ProbeError, OSError) as e:
                report[key] = f"failed: {e}"
                continue
            lock["servers"][key] = {
                "probed_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "command": " ".join([spec["command"], *map(str, spec.get("args", []))]),
                "tools": tools,
            }
            report[key] = f"{len(tools)} tools"
    lock_path.write_text(json.dumps(lock, indent=2) + "\n", encoding="utf-8")
    return report
