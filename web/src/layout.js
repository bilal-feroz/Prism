// Layered 3D layout: untrusted sources on the left, sinks on the right,
// agents and memory in between by how far data has travelled, private data
// stores floating above the agents that read them.

const COL = 6.2; // x distance between layers
const ROW = 2.6; // y distance inside a layer

export function layout(nodes, flows) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map();
  const succ = new Map(nodes.map((n) => [n.id, []]));
  for (const f of flows) {
    const a = byId.get(f.src);
    if (!a || a.kind === 'DataStore') continue; // side inputs do not set the layer
    if (succ.has(f.src) && byId.has(f.dst)) succ.get(f.src).push(f.dst);
  }

  // Longest-path layering on the flow graph with back edges ignored.
  const rank = new Map();
  const state = new Map(); // 1 = on stack, 2 = done
  const order = [];
  const visit = (id) => {
    state.set(id, 1);
    for (const nxt of succ.get(id) ?? []) {
      if (!state.has(nxt)) visit(nxt);
    }
    state.set(id, 2);
    order.push(id);
  };
  const roots = nodes.filter((n) => n.kind === 'Source').map((n) => n.id);
  for (const r of roots) if (!state.has(r)) visit(r);
  for (const n of nodes) if (!state.has(n.id) && n.kind !== 'DataStore') visit(n.id);
  order.reverse(); // topological order (back edges point backwards)
  const pos = new Map(order.map((id, i) => [id, i]));
  for (const id of order) rank.set(id, byId.get(id).kind === 'Source' ? 0 : rank.get(id) ?? 1);
  for (const id of order) {
    for (const nxt of succ.get(id) ?? []) {
      if (pos.get(nxt) > pos.get(id)) rank.set(nxt, Math.max(rank.get(nxt) ?? 0, rank.get(id) + 1));
    }
  }
  const inner = nodes.filter((n) => n.kind !== 'Sink' && n.kind !== 'DataStore').map((n) => rank.get(n.id) ?? 1);
  const maxRank = Math.max(1, ...inner) + 1;
  for (const n of nodes) if (n.kind === 'Sink') rank.set(n.id, maxRank);

  // Group by layer, then spread each layer in y with a gentle arc in z.
  const layers = new Map();
  for (const n of nodes) {
    if (n.kind === 'DataStore') continue;
    const r = rank.get(n.id) ?? 1;
    if (!layers.has(r)) layers.set(r, []);
    layers.get(r).push(n);
  }
  const kindOrder = { Source: 0, Agent: 1, Memory: 2, Sink: 3 };
  for (const [r, list] of layers) {
    list.sort((a, b) => (kindOrder[a.kind] - kindOrder[b.kind]) || ((a.ord ?? 0) - (b.ord ?? 0)) || a.id.localeCompare(b.id));
    const big = list.some((n) => n.kind === 'Agent' || n.kind === 'Memory');
    const gap = big ? ROW * 1.6 : ROW * 0.72;
    list.forEach((n, i) => {
      const y = (i - (list.length - 1) / 2) * gap;
      const z = Math.cos((i / Math.max(1, list.length - 1)) * Math.PI) * (big ? 1.6 : 0.9) * (list.length > 1 ? 1 : 0);
      out.set(n.id, { x: (r - maxRank / 2) * COL, y, z });
    });
  }

  // Data stores sit above the agents they feed.
  const feeds = new Map();
  for (const f of flows) {
    if (byId.get(f.src)?.kind === 'DataStore' && out.has(f.dst)) {
      if (!feeds.has(f.src)) feeds.set(f.src, []);
      feeds.get(f.src).push(out.get(f.dst));
    }
  }
  const top = Math.max(0, ...[...out.values()].map((p) => p.y));
  const slots = new Map();
  for (const n of nodes.filter((n) => n.kind === 'DataStore')) {
    const targets = feeds.get(n.id) ?? [{ x: 0, y: top, z: 0 }];
    const x = targets.reduce((s, p) => s + p.x, 0) / targets.length;
    const key = Math.round(x);
    const k = slots.get(key) ?? 0;
    slots.set(key, k + 1);
    const off = k % 2 ? Math.ceil(k / 2) : -Math.ceil(k / 2);
    out.set(n.id, { x: x + off * 2.3, y: top + 3.8 + (k % 2) * 0.9, z: -2.4 - (k % 3) * 0.8 });
  }
  return out;
}
