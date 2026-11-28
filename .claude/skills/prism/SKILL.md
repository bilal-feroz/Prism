---
name: prism
description: Check whether a multi-agent AI setup (MCP servers, agents, handoffs, shared memory) has data-leak paths before deploying it, and whether adding a server or tool to an agent is safe. Use when someone adds or changes an MCP server, gives an agent a new tool, wires a handoff or shared memory, or asks "is it safe to add X?".
---

# Prism: leak paths across agents

Prism finds the lethal trifecta (untrusted input, private data, an outbound
channel) when it is split across several agents. The system is a Relate graph;
the questions are Cypher path queries.

## Before changing an agent's tools

Ask Prism first. Every command builds the graph in memory; nothing is written.

```bash
prism scan scenarios/<name>                          # leak paths now
prism whatif scenarios/<name> --agent <id> --add-server github
prism whatif scenarios/<name> --agent <id> --add-tool slack.slack_post_message
prism whatif scenarios/<name> --agent <id> --gain external   # read-only Cypher what-if
prism fix scenarios/<name>                           # cheapest set of changes to reach zero
prism explain scenarios/<name> --path 0 --cypher      # one path, step by step
```

`whatif` exits 1 when the change creates new leak paths. Report the headline it
prints (for example "gives analyst 9 tool(s) from github: creates 52 new leak
path(s)") and the fix it suggests, then let the person decide.

## Querying a committed store over MCP

`.mcp.json` serves `stores/support-desk.rl` and `stores/recruiting-crew.rl`
read-only through `relate serve --mcp stdio`. Use `read_cypher` with the files
in `prism/cypher/`:

- `leak_paths.cypher` and `relay_paths.cypher`: every leak path.
- `edge_load.cypher`: the FLOW edges most leak paths run through.
- `whatif_gain_external.cypher` with `{"agent": "<id>"}`: routes that would leak
  if that agent could send data out. Also `whatif_gain_private`, `whatif_gain_untrusted`.

The graph: `(:Agent)-[:CAN_CALL]->(:Tool)<-[:PROVIDES]-(:MCPServer)`,
`(:Tool)-[:HAS_CAPABILITY {labeled_by, confidence, evidence}]->(:Capability)`,
and derived `[:FLOW {kind, tool, gated, cut, cut_cost}]` edges between
`Source`, `Agent`, `Memory`, `DataStore` and `Sink` nodes.

## Rules

- Open stores `--read-only`. To change a system, edit `scenarios/<name>/prism.yaml`
  and rebuild with `prism build scenarios/<name>`; never write to a store directly.
- A human label in `labels.yaml` overrides the classifier. Do not add one to
  make a finding go away; add it only when the person confirms what a tool does.
