// Layout on the ground plane, read in an isometric view: untrusted sources on
// the left, sinks on the right, agents in between by how far data has
// travelled through handoffs; private data stores in a row behind the agents
// that read them, shared memory in a row in front of the agents that use it.
// Returns {x, y, z} per node id, with y = 0 (every pedestal stands on the floor).

const COL = 8.2; // x distance between layers
const BIG = 7.2; // z gap between agents in one layer
const SMALL = 2.45; // z gap between tool nodes in one layer

export function layout(nodes, flows) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map();
  const succ = new Map(nodes.map((n) => [n.id, []]));
  const side = (n) => n && (n.kind === 'DataStore' || n.kind === 'Memory');
  for (const f of flows) {
    // Data stores and shared memory are side rows; they do not set the layers.
    if (side(byId.get(f.src)) || side(byId.get(f.dst))) continue;
    if (succ.has(f.src) && byId.has(f.dst)) succ.get(f.src).push(f.dst);
  }

  // Longest-path layering with back edges ignored.
  const state = new Map();
  const order = [];
  const visit = (id) => {
    state.set(id, 1);
    for (const nxt of succ.get(id) ?? []) if (!state.has(nxt)) visit(nxt);
    state.set(id, 2);
    order.push(id);
  };
  for (const n of nodes) if (n.kind === 'Source' && !state.has(n.id)) visit(n.id);
  for (const n of nodes) if (!state.has(n.id) && !side(n)) visit(n.id);
  order.reverse();
  const pos = new Map(order.map((id, i) => [id, i]));
  const rank = new Map();
  for (const id of order) rank.set(id, byId.get(id).kind === 'Source' ? 0 : 1);
  for (const id of order) {
    for (const nxt of succ.get(id) ?? []) {
      if (pos.get(nxt) > pos.get(id)) rank.set(nxt, Math.max(rank.get(nxt) ?? 0, rank.get(id) + 1));
    }
  }
  const inner = nodes.filter((n) => n.kind !== 'Sink' && !side(n)).map((n) => rank.get(n.id) ?? 1);
  const maxRank = Math.max(1, ...inner) + 1;
  for (const n of nodes) if (n.kind === 'Sink') rank.set(n.id, maxRank);

  const layers = new Map();
  for (const n of nodes) {
    if (side(n)) continue;
    const r = rank.get(n.id) ?? 1;
    if (!layers.has(r)) layers.set(r, []);
    layers.get(r).push(n);
  }
  const kindOrder = { Source: 0, Agent: 1, Memory: 2, Sink: 3 };
  for (const [r, list] of layers) {
    list.sort((a, b) => (kindOrder[a.kind] - kindOrder[b.kind]) || ((a.ord ?? 0) - (b.ord ?? 0)) || a.id.localeCompare(b.id));
    const big = (n) => n.kind === 'Agent' || n.kind === 'Memory';
    // Stack big and small nodes with their own gaps, centred on z = 0.
    const gaps = list.map((n, i) => (i === 0 ? 0 : (big(n) || big(list[i - 1]) ? BIG : SMALL)));
    let z = 0;
    const zs = gaps.map((g) => (z += g));
    const mid = zs[zs.length - 1] / 2;
    list.forEach((n, i) => out.set(n.id, { x: (r - maxRank / 2) * COL, y: 0, z: zs[i] - mid }));
  }

  // Data stores stand in a row behind the agents they feed.
  const feeds = new Map();
  for (const f of flows) {
    if (byId.get(f.src)?.kind === 'DataStore' && out.has(f.dst)) {
      if (!feeds.has(f.src)) feeds.set(f.src, []);
      feeds.get(f.src).push(out.get(f.dst));
    }
  }
  // Shared memory stands in a row in front of the agents that read or write it.
  const users = new Map();
  for (const f of flows) {
    const [m, a] = byId.get(f.src)?.kind === 'Memory' ? [f.src, f.dst] : byId.get(f.dst)?.kind === 'Memory' ? [f.dst, f.src] : [];
    if (m && out.has(a)) {
      if (!users.has(m)) users.set(m, []);
      users.get(m).push(out.get(a));
    }
  }
  const front = Math.max(0, ...[...out.values()].map((p) => p.z)) + 6.5;
  nodes.filter((n) => n.kind === 'Memory').forEach((n, i) => {
    const us = users.get(n.id) ?? [{ x: 0 }];
    const x = us.reduce((s, p) => s + p.x, 0) / us.length;
    out.set(n.id, { x: x + i * 3.6, y: 0, z: front });
  });

  const back = Math.min(0, ...[...out.values()].map((p) => p.z)) - 6.5;
  const slots = new Map();
  for (const n of nodes.filter((n) => n.kind === 'DataStore')) {
    const targets = feeds.get(n.id) ?? [{ x: 0, z: back }];
    const x = targets.reduce((s, p) => s + p.x, 0) / targets.length;
    const key = Math.round(x);
    const k = slots.get(key) ?? 0;
    slots.set(key, k + 1);
    const off = k % 2 ? Math.ceil(k / 2) : -Math.ceil(k / 2);
    out.set(n.id, { x: x + off * 2.8, y: 0, z: back - (k % 2) * 1.6 });
  }
  return out;
}
