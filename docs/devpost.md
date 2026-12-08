# Devpost submission text

Copy each section into the matching Devpost field.

## Project name

Prism

## Elevator pitch (one line)

Finds the data-leak paths that run across your AI agents before you deploy, draws each one as a thread of light that turns white, and gives you the cheapest change that closes them.

## About the project

### Inspiration

Simon Willison's lethal trifecta: an agent with untrusted input, private data and a way to send data out can be made to leak by a prompt injection. Every check we found looks at one agent at a time. Real systems are crews of agents that hand work to each other and share memory, so the trifecta gets split: one agent reads the email, another holds the CRM, a third posts to Slack. Each passes a per-agent check. The chain does not.

### What it does

Prism reads the MCP configs you already have plus a small topology file (agents, handoffs, shared memory, approval gates), builds the system as a Relate graph, and asks one question with a variable-length path query: which routes carry untrusted content past an agent holding private data to an outside channel, with no human gate on the way?

- It tags each leak path single-agent or cross-agent (the ones per-agent checks miss), and finds relay leaks that pass a supervisor or shared memory twice.
- It computes the minimum set of changes that closes every path ("add an approval gate on the analyst → notifier handoff; restrict the researcher's fetch to an allowlist") and verifies it by re-running the query inside a Relate transaction that it rolls back.
- `prism check` runs in CI, fails a pull request that creates new leak paths, names the change that did it, and posts the fix.
- `prism whatif` answers "is it safe to give this agent the GitHub server?" before you do it: on the demo crew, 24 → 76 leak paths.
- A light map: every leak path is a thread of light that picks up red (untrusted), blue (private) and green (outbound) as it travels, mixed additively, and turns white where all three meet. No agent station is white. A thread is.

### How we built it

- Relate, embedded in Python (`relate-db`), builds one `.rl` store per system. Tool labels come from name rules, a Relate full-text index over tool descriptions, and a Relate vector index of labelled example tools, with every label stored as a relationship carrying who set it and why. Data flows are derived in Cypher.
- The core is two Cypher statements: an `ACYCLIC` variable-length path query with an `EXISTS {}` subquery, and a `TRAIL` query for relay leaks.
- Relate's WebAssembly build runs the same `.cypher` files in the browser; the page shows its result matches the CLI's.
- The `relate` CLI gates CI on the committed stores with JSON output and exit codes, and `relate serve --mcp` serves them read-only to coding agents, which also get a Prism skill.
- Importers turn CrewAI and LangGraph projects into Prism configs, and `prism probe` reads real tool lists from MCP servers with `tools/list`.

### How it uses Relate (single-file mode)

Each system is one `.rl` file in `stores/`: a portable snapshot of its security posture, committed next to its configs. CI rebuilds from changed configs and diffs leak paths against the committed store. Judges get the whole database by cloning the repo.

### Challenges

- The browser build cannot open `.rl` files, so stores are exported and replayed into an in-memory Relate in a Web Worker, and the page checks that its leak-path count matches the CLI's.
- Simple-path queries miss leaks that go back through a supervisor or shared memory. The relay query fixed two misses in our own benchmark.
- Keeping the light honest: many overlapping threads add up to white on their own, which would fake the very signal the map exists to show, so thread brightness scales with the number of paths and white is reserved for light that has picked up all three.

### Accomplishments

On 34 multi-agent systems modelled on CrewAI and LangGraph examples, Prism found 15/15 leaky systems; a per-agent check found 2/15, and 0 of the 13 that leak only across agents. No harmless system was flagged. The labels are the author's and the third run is not blind (the first run found 13/15); all three runs are published in the repo.

### What's next

Pull an organisation-wide agent registry from Neo4j Aura with `relate pull` so each team analyses its slice; more importers (Claude Agent SDK, OpenAI Agents SDK); runtime traces as evidence on the same graph.

## Built with

relate, relate-wasm, cypher, python, canvas, webassembly, vite, mcp, github-actions

## Statement of Relate capabilities, third-party tools and AI tools

- Relate: embedded Python client, single-file `.rl` stores, variable-length paths with `ACYCLIC` and `TRAIL` modes, `EXISTS` subqueries, transactions with rollback, full-text index and `SEARCH`, vector index and `SEARCH`, dynamic labels, WebAssembly build, `relate` CLI (JSON output, exit codes), `relate serve --mcp`, the agent skill convention.
- Third-party: Vite, lucide icons, PyYAML, Geist and Geist Mono fonts.
- No LLM or paid API at runtime; no keys needed.
- AI tools: built with substantial help from an AI coding assistant (Claude Code), which wrote much of the code, tests, scenarios, benchmark configs and documentation under the author's direction.

## Links

- Repository: https://github.com/bilal-feroz/Prism
- Live demo: https://bilal-feroz.github.io/Prism/
