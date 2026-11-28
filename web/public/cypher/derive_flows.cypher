// Derive the data-flow layer (FLOW edges) from the structural graph.
// Runs as one script, in the CLI (Python client) and in the browser (WASM).
// $costs is a map of default cut costs per flow kind.

// 1. Reset anything derived earlier, so the script can rerun after an edit.
MATCH ()-[f:FLOW]->() DELETE f;
MATCH (n) WHERE n:Source OR n:DataStore OR n:Sink DETACH DELETE n;

// 2. One capability endpoint per tool that carries that capability.
MATCH (t:Tool) WHERE t.untrusted
CREATE (t)-[:EXPOSES]->(:Source {id: 'src:' + t.id, name: t.name, server: t.server, tool: t.id, untrusted: true});
MATCH (t:Tool) WHERE t.private
CREATE (t)-[:EXPOSES]->(:DataStore {id: 'data:' + t.id, name: t.name, server: t.server, tool: t.id, private: true});
MATCH (t:Tool) WHERE t.external
CREATE (t)-[:EXPOSES]->(:Sink {id: 'sink:' + t.id, name: t.name, server: t.server, tool: t.id, external: true});

// 3. Memory that is filled from outside the system, or that holds private data.
MATCH (m:Memory) WHERE m.untrusted
CREATE (m)-[:EXPOSES]->(:Source {id: 'src:' + m.id, name: m.name, tool: m.id, untrusted: true});
MATCH (m:Memory) WHERE m.private
CREATE (m)-[:EXPOSES]->(:DataStore {id: 'data:' + m.id, name: m.name, tool: m.id, private: true});

// 4. Source -> Agent: the agent can ingest untrusted content.
MATCH (a:Agent)-[:CAN_CALL]->(t:Tool)-[:EXPOSES]->(s:Source)
CREATE (s)-[:FLOW {id: 'ingest:' + t.id + '>' + a.id, kind: 'ingest', tool: t.id,
                   gated: false, cut: false, cut_cost: coalesce(t.ingest_cost, $costs.ingest)}]->(a);

// 5. DataStore -> Agent: the agent can read private data.
MATCH (a:Agent)-[:CAN_CALL]->(t:Tool)-[:EXPOSES]->(d:DataStore)
CREATE (d)-[:FLOW {id: 'private:' + t.id + '>' + a.id, kind: 'read_private', tool: t.id,
                   gated: false, cut: false, cut_cost: coalesce(t.private_cost, $costs.read_private)}]->(a);

// 6. Agent -> Sink: the agent can send data out. A tool gate (human approval) sits here.
MATCH (a:Agent)-[:CAN_CALL]->(t:Tool)-[:EXPOSES]->(x:Sink)
OPTIONAL MATCH (g:Gate {kind: 'tool', tool: t.id})
WHERE g.agent IS NULL OR g.agent = a.id
WITH a, t, x, collect(g.id) AS gates
CREATE (a)-[:FLOW {id: 'send:' + a.id + '>' + t.id, kind: 'send', tool: t.id,
                   gated: size(gates) > 0, gate: head(gates), cut: false,
                   cut_cost: coalesce(t.send_cost, $costs.send)}]->(x);

// 7. Agent -> Agent: a handoff. A handoff gate sits here.
MATCH (a:Agent)-[h:HANDS_OFF_TO]->(b:Agent)
CREATE (a)-[:FLOW {id: 'handoff:' + a.id + '>' + b.id, kind: 'handoff', tool: coalesce(h.via, 'handoff'),
                   gated: coalesce(h.gated, false), gate: h.gate, cut: false,
                   cut_cost: coalesce(h.cut_cost, $costs.handoff)}]->(b);

// 8. Agent -> Memory -> Agent: shared memory as a bridge.
MATCH (a:Agent)-[w:WRITES]->(m:Memory)
CREATE (a)-[:FLOW {id: 'mem_write:' + a.id + '>' + m.id, kind: 'mem_write', tool: coalesce(w.tool, m.id + '.write'),
                   gated: false, cut: false, cut_cost: coalesce(w.cut_cost, $costs.mem_write)}]->(m);
MATCH (a:Agent)-[r:READS]->(m:Memory)
CREATE (m)-[:FLOW {id: 'mem_read:' + m.id + '>' + a.id, kind: 'mem_read', tool: coalesce(r.tool, m.id + '.read'),
                   gated: false, cut: false, cut_cost: coalesce(r.cut_cost, $costs.mem_read)}]->(a);
MATCH (m:Memory)-[:EXPOSES]->(s:Source)
CREATE (s)-[:FLOW {id: 'seed:' + m.id, kind: 'seed', tool: m.id,
                   gated: false, cut: false, cut_cost: $costs.ingest}]->(m);
MATCH (a:Agent)-[:READS]->(m:Memory)-[:EXPOSES]->(d:DataStore)
CREATE (d)-[:FLOW {id: 'private:' + m.id + '>' + a.id, kind: 'read_private', tool: m.id,
                   gated: false, cut: false, cut_cost: $costs.read_private}]->(a);

// 9. What each agent holds on its own: the per-agent view other checkers use.
MATCH (a:Agent)
SET a.untrusted = EXISTS { MATCH (:Source)-[:FLOW]->(a) },
    a.private = EXISTS { MATCH (:DataStore)-[:FLOW]->(a) },
    a.external = EXISTS { MATCH (a)-[:FLOW]->(:Sink) },
    a.trifecta = EXISTS { MATCH (:Source)-[:FLOW]->(a) } AND EXISTS { MATCH (:DataStore)-[:FLOW]->(a) }
                 AND EXISTS { MATCH (a)-[:FLOW]->(:Sink) }
