"""`prism demo`: build every scenario into stores/ and export what the web app loads."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from .classify import classify, seed_exemplars
from .config import load_catalog, load_scenario
from .embed import words
from .export import export
from .graph import build, costs_for
from .report import bold, dim, white
from .store import Store, cypher


def catalog_labels() -> dict[str, list[dict[str, object]]]:
    """Classify every catalog server's tools, for the web app's 'add a server' action."""
    cat = load_catalog()
    s = Store(":memory:")
    s.run_script(cypher("schema"))
    seed_exemplars(s)
    rows = [{"id": f"{k}.{t['name']}", "name": t["name"], "server": k, "description": t.get("description", ""),
             "name_words": " ".join(words(t["name"]))} for k, e in cat.items() for t in e["tools"]]
    s.run("UNWIND $rows AS r CREATE (:Tool {id: r.id, name: r.name, server: r.server, "
          "description: r.description, name_words: r.name_words})", {"rows": rows})
    dec = classify(s)
    out: dict[str, list[dict[str, object]]] = {}
    for r in rows:
        d = dec[r["id"]]
        out.setdefault(r["server"], []).append({
            "id": r["id"], "name": r["name"], "description": r["description"],
            **{c: d.caps[c] for c in ("untrusted", "private", "external")},
            **{f"{c}_by": d.by[c] for c in ("untrusted", "private", "external")},
            **{f"{c}_conf": d.conf[c] for c in ("untrusted", "private", "external")},
        })
    s.close()
    return out


def build_all(repo: Path, only: str | None = None) -> int:
    scen_dir = repo / "scenarios"
    data_dir = repo / "web" / "public" / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    index = []
    for d in sorted(p for p in scen_dir.iterdir() if (p / "prism.yaml").exists()):
        sc = load_scenario(d)
        if only and sc.name != only:
            continue
        store_path = repo / "stores" / f"{sc.name}.rl"
        res = build(sc, store_path)
        out = data_dir / f"{sc.name}.json"
        data = export(res.store, out, costs_for(sc))
        res.store.close()
        a = data["analysis"]
        cross = sum(1 for p in a["leak_paths"] if p["kind"] == "cross-agent")
        index.append({"name": sc.name, "description": sc.description, "file": f"data/{sc.name}.json",
                      "leak_paths": len(a["leak_paths"]), "cross_agent": cross,
                      "agents": len(sc.agents), "fix_changes": len(a["fix"]["changes"])})
        print(f"  {bold(sc.name):<30} {white(str(len(a['leak_paths']))):>4} leak paths "
              f"({cross} cross-agent)  {dim('-> ' + str(store_path.relative_to(repo)))}")
    if not only:
        (data_dir / "index.json").write_text(json.dumps(index, indent=1), encoding="utf-8")
        (data_dir / "catalog.json").write_text(json.dumps(catalog_labels(), indent=1), encoding="utf-8")
        cy = repo / "web" / "public" / "cypher"
        cy.mkdir(parents=True, exist_ok=True)
        for f in (repo / "prism" / "cypher").glob("*.cypher"):
            shutil.copyfile(f, cy / f.name)
    return 0
