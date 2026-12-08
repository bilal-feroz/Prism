# Prism

**Find the data-leak paths that run across your AI agents before you deploy them, see each one as light turning white, and get the cheapest change that closes them.**

> No single agent has all three. The chain does.

[Live demo (Relate running in your browser)](https://bilal-feroz.github.io/Prism/) · [Evaluation](bench/RESULTS.md) · [How the queries work](#how-it-works)

![Prism on a four-agent support crew: 24 leak paths, none visible to a per-agent check](docs/prism-support-desk.png)

## Use case

Simon Willison's *lethal trifecta*: an AI agent is exploitable when it has **untrusted input** (web pages, email, tickets), **private data**, and **a way to send data out** at the same time. A prompt injection hidden in the input makes it pull the private data and send it.

Everyone checks for this one agent at a time. Real systems are crews of agents that hand work to each other and share memory, so the trifecta gets split:

- `intake` reads the support inbox (untrusted) and writes case notes to shared memory.
- `analyst` reads those notes, joins them with CRM and billing data (private), and hands a digest on.
- `notifier` posts the digest to Slack (outbound).

No agent holds all three, so every per-agent check passes. The path `email → intake → analyst → notifier → Slack` holds all three, and that path is the vulnerability. Finding it means following variable-length paths through agents, handoffs and memory that pick up three properties along the way. That is a graph traversal, so Prism is built on a graph database.

**Who it is for:** teams wiring MCP servers into multi-agent systems (CrewAI, LangGraph, Claude Agent SDK and so on), and the reviewer who has to say yes to "can the analyst get the GitHub server too?".

**What connects to what:** MCP servers provide tools, agents can call tools, agents hand off to agents, agents read and write shared memory, human approval gates guard tools and handoffs. Prism derives the data flows from that and asks the graph which flows carry an injection past private data to the outside.

### What is new here

- **Leak paths across agents**, through handoffs, shared memory and supervisors that relay work, not just one agent's tools.
- **Before deployment**, from the configs you already have (MCP client JSON plus a small topology file), not by watching traffic.
- **The fix**: the minimum set of changes that closes every path, verified by re-running the query with the cut applied.
- **A CI gate** that fails a pull request when a config change creates new leak paths, and says which change did it.
- **A light map** where the mixing of capabilities is literal: each leak path is a thread of light that picks up red, blue and green as it passes through the system, and turns white where all three meet.

The closest project we found in the hackathon gallery, GraphSentinel, watches a single agent's tool calls at runtime and blocks risky sends. Prism is complementary: it works on configuration before anything runs, and across agents.

## How it uses Relate

- **Mode: single file.** Each system is one `.rl` store in [`stores/`](stores/).
- **Why this mode:**
  - One file is a portable snapshot of one system's security posture. It is committed next to the configs it was built from.
  - CI treats the committed store as the approved baseline: `prism check` rebuilds the graph from the changed configs and diffs its leak paths against the store (a binary file cannot be text-diffed, so the diff is a graph query, which is the point).
  - Judges get the full database by cloning the repo, and can open it with the `relate` CLI, the Python client, or over MCP.
  - The browser cannot open a `.rl` file (the WASM build opens `:memory:` and OPFS stores only), so `prism export` dumps each store to JSON and the page replays it into an in-memory Relate in a Web Worker. The same `.cypher` files then run there, and the page shows that its leak-path result matches the CLI's.
- **What the graph models:** agents, MCP servers, tools, capabilities with label provenance, shared memory, human gates, and derived `FLOW` edges from untrusted sources and private data stores through agents and memory to external sinks.

### Relate surfaces Prism uses

| Surface | Where | What for |
|---|---|---|
| Python client (`relate-db`, embedded) | `prism/` | Build each store, run every query, what-if transactions |
| Single-file `.rl` stores | `stores/*.rl` | The committed snapshots |
| Variable-length paths, `ACYCLIC` and `TRAIL` path modes, `EXISTS {}` subqueries | [`leak_paths.cypher`](prism/cypher/leak_paths.cypher), [`relay_paths.cypher`](prism/cypher/relay_paths.cypher) | The core finding |
| Transactions with rollback | `analyze.verify`, `greedy_in_relate` | "Cut this edge and re-run" on a temporary copy, never committed |
| `FULLTEXT INDEX` + `SEARCH` | [`classify.py`](prism/classify.py) | Labelling tools from their descriptions |
| `VECTOR INDEX` + `SEARCH` | `classify.py`, [`exemplars.yaml`](prism/catalog/exemplars.yaml) | Nearest labelled example tools vote |
| Dynamic labels and types (`CREATE (x:$(n.labels))`) | [`web/src/db.js`](web/src/db.js) | Replaying an exported store in the browser |
| WebAssembly build (`@relate/relate-wasm`) | `web/` | The light map: every query runs in the tab |
| `relate` CLI with `--mode json` and exit codes | [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | A CI gate on the stores with no Python at all |
| `relate serve --mcp stdio --read-only` | [`.mcp.json`](.mcp.json), `prism probe` | Coding agents query the stores; Prism also *probes* MCP servers with `tools/list`, and was tested against Relate's own MCP server |
| Agent skill | [`.claude/skills/prism`](.claude/skills/prism/SKILL.md), [`AGENTS.md`](AGENTS.md) | Coding agents check "is it safe to add this server?" before they do it |

## Setup and run

No API keys, no accounts, no model downloads. Everything runs locally.

**Prerequisites:** Python 3.10+. Optional: Node 18+ for the web view, the `relate` CLI for the raw-Cypher steps.

```bash
git clone https://github.com/bilal-feroz/Prism && cd Prism
python -m venv .venv && source .venv/bin/activate    # Windows: .venv\Scripts\activate
pip install -e .
```

**First result:**

```bash
prism scan scenarios/support-desk
```

```
Agents  (U untrusted input, P private data, E sends out)
  UP.  intake  Support intake
  U.E  researcher  Case researcher
  .P.  analyst  Account analyst
  ..E  notifier  Notifier

Per-agent check: 0 agent(s) hold all three on their own
Prism: 24 leak path(s)  (24 cross-agent, 0 single-agent), 10 more held only by a human gate
  #0  cross  gmail.read_email -> intake -> case_notes -> researcher -> fetch.fetch
  #1  cross  gmail.read_email -> intake -> analyst -> notifier -> slack.slack_post_message
  ...
Fix: 2 change(s), cost 4 (exact minimum cut)  24 -> 0 leak paths
  - Add a human approval gate on the analyst -> notifier handoff  closes 20, cost 2
  - Restrict fetch.fetch in researcher to an allowlist of domains  closes 4, cost 2
  verified: Relate reran the leak query with the cut applied (transaction rolled back)
```

**More:**

```bash
prism explain scenarios/support-desk --path 1 --cypher      # one path, step by step, with label provenance
prism fix scenarios/support-desk                            # min cut, best single changes, Relate's greedy cut, naive fix
prism whatif scenarios/support-desk --agent analyst --add-server github
#   UNSAFE gives analyst 9 tool(s) from github: creates 52 new leak path(s). 24 -> 76.
prism check scenarios/support-desk --against stores/support-desk-fixed.rl   # the CI gate, exits 1
prism labels scenarios/support-desk --used -v               # every label and the evidence behind it
prism bench                                                 # the evaluation below
prism demo                                                  # rebuild stores/ and the web data
```

**Open a store with the Relate CLI** (install: see [AGENTS.md](AGENTS.md)):

```bash
relate query --database stores/support-desk.rl --read-only --mode json < prism/cypher/leak_paths.cypher
relate serve --mcp stdio --database stores/support-desk.rl --read-only
```

**The light map:** open the [live demo](https://bilal-feroz.github.io/Prism/), or run it locally:

```bash
cd web && npm install && npm run dev      # http://localhost:5173
```

Pick a system in the sidebar, click a thread or a row to trace a path, **Inject** to send an injection down every leak path, **Apply fix** to apply the minimum cut in the tab (Relate re-runs the queries: 24 → 0), **Add server** to give an agent another MCP server and watch its new threads draw in, and **Cypher** to query the graph yourself.

## Where the data lives

- [`stores/`](stores/): one Relate store per system (`support-desk.rl`, `recruiting-crew.rl`, `github-triage.rl`, `graph-memory.rl`, `pr-pipeline.rl`, `support-desk-fixed.rl`).
- [`scenarios/`](scenarios/): the inputs each store is built from (`prism.yaml`, MCP config, `labels.yaml`, `tools.lock.json`).
- [`web/public/data/`](web/public/data/): the JSON snapshots the browser replays.
- [`bench/`](bench/): the evaluation configs and results.

## How it works

![Tracing one path: each step, the tool it goes through, and who labelled it](docs/prism-path-explained.png)

### 1. Ingest

- The `mcpServers` block of a Claude Desktop, Claude Code or Cursor config (VS Code's `servers` too).
- Tool names and descriptions from `prism probe`, which calls `tools/list` on each stdio server and writes `tools.lock.json`; or from a built-in catalog of well-known servers; or listed inline for in-house servers.
- A small `prism.yaml`: agents and which servers or tools each can call, handoffs, shared memory reads and writes, human approval gates.
- Importers: `prism import crewai` (agents.yaml + tasks.yaml; task `context` becomes handoffs, `memory=True` becomes shared crew memory) and `prism import langgraph` (the JSON of `graph.get_graph().to_json()`). [`recruiting-crew`](scenarios/recruiting-crew) and [`pr-pipeline`](scenarios/pr-pipeline) were generated this way.

### 2. Classify tools

Each tool gets up to three labels: untrusted input, private data, sends out. Every piece of evidence is stored as a `HAS_CAPABILITY` relationship with `labeled_by` and `confidence`:

1. **rule**: keywords in the tool name (`read_email`, `fetch`, `send_message`, `render_image`).
2. **fulltext**: queries against a Relate `FULLTEXT INDEX` over names and descriptions (`"written AND sender"`, `"private"`, `"any AND recipient"`).
3. **vector**: the tool's description is embedded (a dependency-free hashing embedder, no model or key) and the nearest labelled examples in a Relate `VECTOR INDEX` vote.
4. **human**: `labels.yaml` overrides everything; `prism labels --review` walks through the unconfirmed ones.

### 3. The graph

```
(MCPServer)-[:PROVIDES]->(Tool)-[:HAS_CAPABILITY {labeled_by, confidence, evidence}]->(Capability)
(Agent)-[:CAN_CALL]->(Tool)      (Agent)-[:HANDS_OFF_TO]->(Agent)      (Agent)-[:READS|WRITES]->(Memory)
(Gate)-[:GUARDS]->(Tool | Agent)
```

[`derive_flows.cypher`](prism/cypher/derive_flows.cypher) then derives the data-flow layer in Cypher: one `Source`, `DataStore` or `Sink` per tool with that capability, and `FLOW` edges `Source → Agent`, `DataStore → Agent`, `Agent → Agent`, `Agent → Memory → Agent`, `Agent → Sink`. Each `FLOW` records its tool, whether a human gate sits on it, and a `cut_cost` (how disruptive closing it would be). The same script runs again in the browser after **Add Server**.

### 4. The queries

**Leak paths** ([`leak_paths.cypher`](prism/cypher/leak_paths.cypher)):

```cypher
MATCH p = ACYCLIC (s:Source)-[:FLOW]->{1,8}(x:Sink)
WHERE none(r IN relationships(p) WHERE r.gated OR r.cut)
  AND any(a IN nodes(p) WHERE a:Agent
          AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(a) WHERE NOT f.cut })
RETURN ...
```

A path is **single-agent** if some agent on it holds all three on its own (a per-agent check finds it), **cross-agent** if none does. `ACYCLIC` stops a path looping `A → memory → A`.

**Relay paths** ([`relay_paths.cypher`](prism/cypher/relay_paths.cypher)): some leaks must pass a node twice, like a supervisor that hands work to a worker with private data and gets it back, or shared memory an agent reads and then writes again. A `TRAIL` query (no edge reused) finds these for source/sink pairs with no simple path, one shortest trail per pair.

**The fix:** every `FLOW` edge on a leak path is a candidate change ("add an approval gate on the B → C handoff", "restrict fetch to an allowlist", "take CRM access away from B"). Prism solves the minimum-cost set that hits every path exactly (branch and bound), applies it inside a Relate transaction, re-runs both queries, adds any path the cut uncovered, and rolls back. [`edge_load.cypher`](prism/cypher/edge_load.cypher) gives Relate's own greedy answer: the edge most paths run through, cut, re-run, repeat.

**Change check:** `prism check` diffs the leak paths of two builds, describes the structural change behind them ("gives analyst 9 tool(s) from github") and exits 1 on new paths. [`prism-check.yml`](.github/workflows/prism-check.yml) runs it on every pull request and posts the report.

**Explain:** [`explain_path.cypher`](prism/cypher/explain_path.cypher) returns each step with its tool and the labels behind it, which Prism turns into a paragraph.

**What-if, read-only:** [`whatif_gain_external.cypher`](prism/cypher/whatif_gain_external.cypher) answers "if agent X could send data out, which routes would leak?" without changing anything, so an agent can ask it over read-only MCP.

### 5. The light map

The system is laid out like an optics bench: untrusted sources on the left, outbound sinks on the right, agents in between by how far data has travelled, private data stores along the top and shared memory along the bottom. Every leak path Relate returns is drawn as a thread of light on a canvas, and the threads are composited additively, so they really mix. A thread is red where it leaves an untrusted source, turns magenta at an agent that adds private data, and is white where it leaves through a sink. Each agent carries three small spectral ticks for what it holds on its own, and its station turns white only if it holds all three itself. No station is white in the support desk. The threads are. That is the whole argument in one image.

The map is live. Threads waver and pinch to a point at every station, and light runs along them in the direction data flows: a station ripples when light reaches it and a sink flashes when light leaves through it. **Inject** sends a wavefront down every path; **Apply fix** scatters the light at each cut, sends an amber ring out from it and leaves a human-gate mark; **Add server** draws the new threads in. Hover a thread to light it up, or a station to see what it holds. The map takes most of the screen and the shell around it stays quiet, so the light is the one thing that carries colour. It holds still for `prefers-reduced-motion` and falls back to a still frame on a slow machine.

## Evaluation

Full tables: [`bench/RESULTS.md`](bench/RESULTS.md). Run it yourself with `prism bench`.

**Data:** 7 public prompt-injection incidents rebuilt as configs (GitHub MCP, Supabase MCP, EchoLeak, Slack AI, ForcedLeak, GitLab Duo, Notion agents), and 34 multi-agent systems modelled on CrewAI and LangGraph example projects (15 leaky, 13 of them only across agents, 19 harmless). The per-agent baseline gets the same tool labels as Prism and flags an agent only if it holds all three itself.

| | Prism | Per-agent check |
|---|---|---|
| Public incidents flagged | 7/7 | 7/7 |
| Leaky multi-agent systems found | 15/15 | 2/15 |
| Cross-agent-only systems found | 13/13 | 0/13 |
| Harmless systems wrongly flagged | 0/19 | 0/19 |

**Read these with care:**

- The `expect:` labels are the author's, written from what each tool does before running Prism. This is a sanity check, not an independent benchmark.
- These are the numbers from the third run. The first run found 13/15 leaky systems and 4/7 incidents, and flagged one harmless system. Relay paths and two classifier rules were then added after looking at those misses, on the same configs, so the third run is not blind. [`bench/HISTORY.md`](bench/HISTORY.md) shows all three runs.
- Most public incidents are single-agent, so there Prism only agrees with per-agent checks. The difference is in the cross-agent systems.
- Fix quality: on the small benchmark systems the minimum cut and the naive fix (strip the sending tool at the end of each path) both need 1 change. On the larger scenarios the cut is smaller: GitHub triage 1 change vs 4, support desk 2 vs 3, PR pipeline 1 vs 2. Every plan was re-checked in Relate and closes all paths.

## Limitations

- Labels are only as good as tool descriptions; review them (`prism labels --review`). A tool that is harmless in one deployment (pushing to a private repo) can be an exfiltration channel in another.
- A human gate is assumed to stop a leak. Gated routes are reported separately, not ignored.
- Prism analyses configuration. It does not see prompts, model behaviour or runtime traffic; pair it with a runtime guard.
- Path length is capped at 8 hops.

## Statement of tools and AI use

- **Relate** (relate-db 1.4.0, @relate/relate-wasm 1.4.0, relate CLI 1.4.0): the database for everything above.
- **Third-party:** Vite (web build), lucide icons, PyYAML, Geist and Geist Mono fonts (via Fontsource). The light map is plain Canvas 2D.
- **No LLM or paid API at runtime.** No keys needed.
- **AI-assisted development:** Prism was built with substantial help from an AI coding assistant (Claude Code), which wrote much of the code, tests, scenarios, benchmark configs and documentation under the author's direction.

## License

MIT. See [LICENSE](LICENSE).
