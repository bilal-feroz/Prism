// Promise wrapper around the Relate worker, plus the queries the view needs.
// Every query here is either one of Prism's .cypher files (the same text the
// CLI runs) or a small read written out below.

const worker = new Worker(new URL('./relate-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let nextId = 0;
export const stats = { statements: 0, lastMs: 0 };

worker.onmessage = (event) => {
  const { id, result, error } = event.data;
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (error) p.reject(new Error(error));
  else p.resolve(result);
};

function call(msg) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, ...msg });
  });
}

export async function init() {
  const base = new URL('./relate/', document.baseURI).href;
  return call({ op: 'init', base });
}

export async function run(statement, params) {
  const t = performance.now();
  const env = await call({ op: 'run', statement, params });
  stats.statements += 1;
  stats.lastMs = env.elapsed_ms ?? performance.now() - t;
  return env.rows;
}

export async function script(text, params) {
  const envs = await call({ op: 'script', script: text, params });
  stats.statements += envs.length;
  return envs;
}

export const reset = () => call({ op: 'reset' });

// -- Prism's Cypher files, fetched once -----------------------------------
const cypherCache = new Map();
export async function cypher(name) {
  if (!cypherCache.has(name)) {
    const res = await fetch(new URL(`./cypher/${name}.cypher`, document.baseURI));
    if (!res.ok) throw new Error(`missing cypher/${name}.cypher`);
    cypherCache.set(name, await res.text());
  }
  return cypherCache.get(name);
}

// -- loading a snapshot ----------------------------------------------------
// The WASM build cannot open a .rl file, so the CLI exports the store as
// rows and we replay them here. Labels and types are set dynamically.
export async function load(snapshot) {
  await reset();
  const { nodes, rels } = snapshot.graph;
  for (let i = 0; i < nodes.length; i += 200) {
    await run(
      'UNWIND $nodes AS n CREATE (x:$(n.labels)) SET x = n.props, x._key = n.key',
      { nodes: nodes.slice(i, i + 200) },
    );
  }
  for (let i = 0; i < rels.length; i += 200) {
    await run(
      'UNWIND $rels AS r MATCH (a {_key: r.start}), (b {_key: r.end}) CREATE (a)-[x:$(r.type)]->(b) SET x = r.props',
      { rels: rels.slice(i, i + 200) },
    );
  }
}

// -- reads the view uses -----------------------------------------------------
// Simple leak paths, then relay leaks for pairs with no simple path (the CLI does the same).
export const leakPaths = async () => {
  const simple = await run(await cypher('leak_paths'));
  const relay = (await run(await cypher('relay_paths'))).map((r) => ({ ...r, relay: true }));
  return [...simple, ...relay];
};
export const gatedPaths = async () => run(await cypher('gated_paths'));
export const edgeLoad = async () => run(await cypher('edge_load'));
export const explainPath = async (flows) => run(await cypher('explain_path'), { flows });
export const explainPrivate = async (agent) => run(await cypher('explain_private'), { agent });

export const graphNodes = () =>
  run(`MATCH (n) WHERE n:Agent OR n:Memory
         OR ((n:Source OR n:DataStore OR n:Sink) AND EXISTS { MATCH (n)-[:FLOW]-() })
       RETURN n.id AS id, labels(n)[0] AS kind, coalesce(n.name, n.id) AS name, n.role AS role,
              n.server AS server, n.tool AS tool, coalesce(n.untrusted, false) AS untrusted,
              coalesce(n.private, false) AS private, coalesce(n.external, false) AS external,
              coalesce(n.trifecta, false) AS trifecta, n.ord AS ord, n.description AS description
       ORDER BY kind, coalesce(n.ord, 0), id`);

export const graphFlows = () =>
  run(`MATCH (a)-[f:FLOW]->(b)
       RETURN f.id AS id, a.id AS src, b.id AS dst, f.kind AS kind, f.tool AS tool,
              f.gated AS gated, f.gate AS gate, f.cut AS cut, f.cut_cost AS cost
       ORDER BY id`);

export const agentTools = () =>
  run(`MATCH (a:Agent)-[:CAN_CALL]->(t:Tool)
       RETURN a.id AS agent, t.id AS tool, t.untrusted AS untrusted, t.private AS private,
              t.external AS external, t.untrusted_by AS untrusted_by, t.private_by AS private_by,
              t.external_by AS external_by
       ORDER BY agent, tool`);

export const setCut = (ids, cut) =>
  run('MATCH ()-[f:FLOW]->() WHERE f.id IN $ids SET f.cut = $cut', { ids, cut });

export const clearCuts = () => run('MATCH ()-[f:FLOW]->() WHERE f.cut SET f.cut = false');

export async function addServer(server, tools, agent, costs) {
  // A new MCP server: its tools (labelled by the CLI's classifier, shipped in
  // catalog.json) wired to one agent, then the FLOW layer is derived again.
  await run(
    `MERGE (s:MCPServer {id: $server}) ON CREATE SET s.name = $server, s.added_in_browser = true
     WITH s
     UNWIND $tools AS t
     MERGE (tool:Tool {id: t.id})
       ON CREATE SET tool.name = t.name, tool.server = $server, tool.description = t.description,
                     tool.untrusted = t.untrusted, tool.private = t.private, tool.external = t.external,
                     tool.untrusted_by = t.untrusted_by, tool.private_by = t.private_by,
                     tool.external_by = t.external_by
     MERGE (s)-[:PROVIDES]->(tool)
     WITH tool
     MATCH (a:Agent {id: $agent})
     MERGE (a)-[:CAN_CALL]->(tool)`,
    { server, tools, agent },
  );
  await run(
    `UNWIND $tools AS t
     MATCH (tool:Tool {id: t.id}), (c:Capability)
     WHERE (c.name = 'untrusted' AND t.untrusted) OR (c.name = 'private' AND t.private)
        OR (c.name = 'external' AND t.external)
     MERGE (tool)-[hc:HAS_CAPABILITY {final: true, labeled_by: coalesce(
        CASE c.name WHEN 'untrusted' THEN t.untrusted_by WHEN 'private' THEN t.private_by
                    ELSE t.external_by END, 'catalog')}]->(c)
       ON CREATE SET hc.confidence = 0.9, hc.evidence = 'catalog label from prism classify'`,
    { tools },
  );
  await script(await cypher('derive_flows'), { costs });
}
