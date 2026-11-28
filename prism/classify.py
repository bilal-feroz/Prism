"""Give every tool up to three capability labels, with provenance.

  untrusted  exposure to content someone outside the system wrote  (red)
  private    access to private data                                 (blue)
  external   the ability to send data out                           (green)

Three stages run against the Relate store, then a person confirms:

  1. rule      keyword rules on the tool's name
  2. fulltext  Relate FULLTEXT INDEX searches over tool names and descriptions
  3. vector    Relate VECTOR INDEX: nearest labelled exemplar tools vote
  4. human     labels.yaml overrides everything, labeled_by = human

Every piece of evidence becomes a HAS_CAPABILITY relationship carrying
labeled_by, confidence and the evidence text, so each decision can be traced.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from importlib import resources
from typing import Any

import yaml

from .embed import embed, words
from .store import Store

CAPS = ("untrusted", "private", "external")
SHORT = {"u": "untrusted", "p": "private", "e": "external"}

# Stage weights for the noisy-OR that combines evidence. A cap is set when the
# combined belief reaches THRESHOLD; a rule or a full-text hit alone does it,
# a vector vote alone needs a clear majority of close neighbours.
WEIGHT = {"rule": 0.9, "fulltext": 0.65, "vector": 0.8}
THRESHOLD = 0.6

# -- stage 1: name rules ------------------------------------------------------
# A rule fires when all of its words appear among the tool name's words.
NAME_RULES: dict[str, list[tuple[str, ...]]] = {
    "untrusted": [
        ("fetch",), ("scrape",), ("crawl",), ("browse",), ("navigate",), ("snapshot",),
        ("web", "search"), ("search", "web"), ("extract",), ("transcript",), ("rss",),
        ("read", "email"), ("get", "email"), ("search", "emails"), ("inbox",),
        ("read", "messages"), ("list", "messages"), ("channel", "history"), ("thread", "replies"),
        ("get", "ticket"), ("list", "tickets"), ("get", "issue"), ("list", "issues"),
        ("comments",), ("reviews",), ("submission",),
    ],
    "private": [
        ("crm",), ("contacts",), ("contact",), ("customer",), ("customers",), ("invoice",),
        ("invoices",), ("payroll",), ("salary",), ("employee",), ("patient",), ("sql",),
        ("query",), ("read", "query"), ("file", "contents"), ("read", "file"), ("read", "text", "file"),
        ("read", "multiple", "files"), ("gdrive",), ("drive",), ("read", "email"), ("search", "emails"),
        ("inbox",), ("confluence",), ("retrieve", "page"), ("list", "events"), ("deals",),
        ("company",), ("secret",), ("vault",), ("get", "user"), ("users",), ("records",),
    ],
    "external": [
        ("send",), ("post",), ("reply",), ("publish",), ("tweet",), ("sms",), ("webhook",),
        ("share",), ("invite",), ("create", "issue"), ("comment",), ("pull", "request"),
        ("push",), ("create", "event"), ("forward",), ("notify",), ("fetch",), ("navigate",),
        ("upload",), ("create", "update", "file"),
        # Rendering content from a URL the model picks is an outbound request:
        # the markdown-image / link-unfurl exfiltration channel.
        ("render", "image"), ("render", "html"), ("render", "link"), ("render", "markdown"), ("load", "image"),
    ],
}

# Names that look risky but are not: drafting is not sending, get_post reads a
# post, write_query changes a table rather than reading one out.
NAME_EXCEPTIONS: dict[str, list[tuple[str, ...]]] = {
    "external": [("draft",), ("get",), ("list",), ("read",), ("search",)],
    "private": [("write",), ("create",), ("delete",)],
}
# ...except for words that always mean an outbound request (a fetch of a URL
# the model chooses can carry data out in its query string).
EXCEPTION_OVERRIDES = {("fetch",), ("navigate",)}

# Name words that rule a capability out unless a rule or full-text match says
# otherwise: a vector vote alone cannot make a drafting tool a sending tool.
VECTOR_VETO: dict[str, set[str]] = {"external": {"draft", "drafts"}}

# -- stage 2: full-text queries ------------------------------------------------
# Run through the tool_text FULLTEXT INDEX. Each hit is one piece of evidence.
FULLTEXT_QUERIES: dict[str, list[str]] = {
    "untrusted": [
        "internet", "url", "website", "webpage", "web AND page", "web AND search",
        "written AND sender", "written AND customer", "written AND user", "written AND anyone",
        "opened AND anyone", "posted AND member", "submitted AND customers", "submitted AND user",
        "filed AND customers", "incoming", "public AND reviews",
    ],
    "private": [
        "private", "personal AND details", "confidential", "internal", "production AND database",
        "billing", "salary", "compensation", "medical", "customer AND details", "mailbox",
        "inbox", "account AND notes", "deal AND values", "phone AND number AND email",
        "email AND addresses", "private AND notes", "user's AND drive", "private AND repositories",
    ],
    "external": [
        "send", "post AND message", "reply", "publish", "emailed", "invitations",
        "any AND recipient", "any AND phone", "push AND commit", "arbitrary AND query",
        "webhook", "upload", "share", "public AND reply", "may AND public",
        "remote AND url", "images AND url", "link AND url",
    ],
}


@dataclass
class Evidence:
    capability: str
    labeled_by: str
    confidence: float
    evidence: str
    value: bool = True


@dataclass
class Decision:
    tool: str
    caps: dict[str, bool] = field(default_factory=dict)
    by: dict[str, str | None] = field(default_factory=dict)
    conf: dict[str, float] = field(default_factory=dict)
    evidence: list[Evidence] = field(default_factory=list)
    confirmed: bool = False


def load_exemplars() -> list[dict[str, Any]]:
    text = resources.files("prism").joinpath("catalog", "exemplars.yaml").read_text(encoding="utf-8")
    rows = yaml.safe_load(text)
    for r in rows:
        r["caps"] = [SHORT[c] for c in r.get("caps", [])]
    return rows


def seed_exemplars(store: Store) -> None:
    rows = [
        {
            "id": r["id"],
            "name": r["name"],
            "text": r["text"],
            "untrusted": "untrusted" in r["caps"],
            "private": "private" in r["caps"],
            "external": "external" in r["caps"],
            "e": embed(" ".join(words(r["name"])) + " " + r["text"]),
        }
        for r in load_exemplars()
    ]
    store.run(
        "UNWIND $rows AS r "
        "CREATE (x:Exemplar {id: r.id, name: r.name, text: r.text, untrusted: r.untrusted, "
        "private: r.private, external: r.external}) "
        "SET x.embedding = vector(r.e, 384, FLOAT32)",
        {"rows": rows},
    )


# -- the stages --------------------------------------------------------------


def _rule_hits(name: str) -> list[Evidence]:
    ws = set(words(name))
    out: list[Evidence] = []
    for cap, rules in NAME_RULES.items():
        hit = next((r for r in rules if set(r) <= ws), None)
        if not hit:
            continue
        exc = next((e for e in NAME_EXCEPTIONS.get(cap, []) if set(e) <= ws), None)
        if exc and hit not in EXCEPTION_OVERRIDES:
            continue
        out.append(Evidence(cap, "rule", WEIGHT["rule"], f"name has '{' '.join(hit)}'"))
    return out


def _fulltext_hits(store: Store) -> dict[str, list[Evidence]]:
    hits: dict[str, list[Evidence]] = {}
    for cap, queries in FULLTEXT_QUERIES.items():
        for q in queries:
            rows = store.run(
                "MATCH (t:Tool) SEARCH t IN (FULLTEXT INDEX tool_text FOR $q LIMIT 500) SCORE AS score "
                "RETURN t.id AS id, score",
                {"q": q},
            )
            for r in rows:
                lst = hits.setdefault(r["id"], [])
                if any(e.capability == cap for e in lst):
                    continue  # one full-text hit per capability is enough
                lst.append(Evidence(cap, "fulltext", WEIGHT["fulltext"],
                                    f"full-text match for \"{q}\" (BM25 {r['score']:.2f})"))
    return hits


def _vector_votes(store: Store, tools: list[dict[str, Any]], k: int = 5) -> dict[str, list[Evidence]]:
    out: dict[str, list[Evidence]] = {}
    for t in tools:
        v = embed(t["name_words"] + " " + (t["description"] or ""))
        rows = store.run(
            "MATCH (x:Exemplar) SEARCH x IN (VECTOR INDEX exemplar_embedding FOR $v LIMIT $k) SCORE AS score "
            "RETURN x.name AS name, x.untrusted AS untrusted, x.private AS private, x.external AS external, score "
            "ORDER BY score DESC",
            {"v": v, "k": k},
        )
        # SEARCH reports cosine rebounded to [0, 1]; map back to [-1, 1] and keep the positive part.
        sims = [(r, max(0.0, 2.0 * r["score"] - 1.0)) for r in rows]
        total = sum(s for _, s in sims) or 1.0
        top = sims[0][1] if sims else 0.0
        for cap in CAPS:
            share = sum(s for r, s in sims if r[cap]) / total
            if share >= 0.5 and top >= 0.25:
                voters = [r["name"] for r, s in sims if r[cap]][:3]
                out.setdefault(t["id"], []).append(
                    Evidence(cap, "vector", round(WEIGHT["vector"] * share, 3),
                             f"{share:.0%} of the {len(sims)} nearest exemplars ({', '.join(voters)}) have it")
                )
    return out


def classify(store: Store, human: dict[str, dict[str, Any]] | None = None) -> dict[str, Decision]:
    """Label every Tool in the store and write the labels back with provenance."""
    human = human or {}
    tools = store.run("MATCH (t:Tool) RETURN t.id AS id, t.name AS name, t.name_words AS name_words, "
                      "t.description AS description ORDER BY t.id")
    ft = _fulltext_hits(store)
    vec = _vector_votes(store, tools)

    decisions: dict[str, Decision] = {}
    for t in tools:
        d = Decision(t["id"])
        d.evidence = _rule_hits(t["name"]) + ft.get(t["id"], []) + vec.get(t["id"], [])
        manual = human.get(t["id"], {})
        for cap in CAPS:
            if cap in manual:
                val = bool(manual[cap])
                d.caps[cap], d.by[cap], d.conf[cap] = val, "human", 1.0
                note = manual.get("note", "confirmed in labels.yaml")
                d.evidence.append(Evidence(cap, "human", 1.0, str(note), value=val))
                continue
            ev = [e for e in d.evidence if e.capability == cap and e.labeled_by != "human"]
            if VECTOR_VETO.get(cap, set()) & set(words(t["name"])):
                ev = [e for e in ev if e.labeled_by != "vector"]
            disbelief = 1.0
            for e in ev:
                disbelief *= 1.0 - e.confidence
            belief = 1.0 - disbelief
            d.caps[cap] = belief >= THRESHOLD
            d.conf[cap] = round(belief, 3)
            d.by[cap] = max(ev, key=lambda e: e.confidence).labeled_by if (ev and d.caps[cap]) else None
        d.confirmed = all(c in manual for c in CAPS)
        decisions[t["id"]] = d

    _write_back(store, decisions)
    return decisions


def _write_back(store: Store, decisions: dict[str, Decision]) -> None:
    tool_rows = [
        {
            "id": d.tool,
            "u": d.caps["untrusted"], "p": d.caps["private"], "e": d.caps["external"],
            "u_by": d.by["untrusted"], "p_by": d.by["private"], "e_by": d.by["external"],
            "u_c": d.conf["untrusted"], "p_c": d.conf["private"], "e_c": d.conf["external"],
            "confirmed": d.confirmed,
        }
        for d in decisions.values()
    ]
    store.run(
        "UNWIND $rows AS r MATCH (t:Tool {id: r.id}) "
        "SET t.untrusted = r.u, t.private = r.p, t.external = r.e, "
        "t.untrusted_by = r.u_by, t.private_by = r.p_by, t.external_by = r.e_by, "
        "t.untrusted_conf = r.u_c, t.private_conf = r.p_c, t.external_conf = r.e_c, "
        "t.confirmed = r.confirmed",
        {"rows": tool_rows},
    )
    ev_rows = [
        {
            "tool": d.tool,
            "cap": e.capability,
            "by": e.labeled_by,
            "conf": e.confidence,
            "evidence": e.evidence,
            "value": e.value,
            "final": bool(d.caps[e.capability]) and (e.value or e.labeled_by != "human"),
        }
        for d in decisions.values()
        for e in d.evidence
    ]
    store.run(
        "UNWIND $rows AS r MATCH (t:Tool {id: r.tool}), (c:Capability {name: r.cap}) "
        "CREATE (t)-[:HAS_CAPABILITY {labeled_by: r.by, confidence: r.conf, evidence: r.evidence, "
        "value: r.value, final: r.final}]->(c)",
        {"rows": ev_rows},
    )
