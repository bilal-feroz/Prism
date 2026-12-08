// The light map: the system laid out like an optics bench, left to right.
// Untrusted sources sit on the left edge, outbound sinks on the right, agents
// in between by how far data has travelled. Every leak path Relate returns is
// drawn as a thread of light. Light adds the colour of each capability it
// picks up (red untrusted, blue private, green sends out), and the threads are
// composited additively, so they really mix: red and blue make magenta, and a
// thread that has all three is white where it leaves the system.
//
// Everything that moves shows data moving: threads waver between stations and
// pinch to a point at each one, comets of light travel the threads, a station
// ripples when light passes through it, and a sink flashes when a leak lands.

export const R = 1; // untrusted
export const B = 2; // private
export const G = 4; // sends out

// Light colours on the navy bench, one per capability mix.
const LIGHT = {
  0: [130, 156, 204],
  1: [255, 84, 104],
  2: [86, 132, 255],
  3: [210, 96, 255],
  4: [64, 224, 150],
  5: [255, 196, 72],
  6: [72, 214, 255],
  7: [255, 255, 255],
};
const GATE = '#f2b84b';
const BENCH = '#0f1d3a';
const INK = { text: '#e8f0ff', soft: '#9fb2d6' };
const EASE = (k) => 1 - Math.pow(1 - k, 3);
const SANS = '"Geist Sans", "Geist", ui-sans-serif, system-ui, sans-serif';
const MONO = '"Geist Mono", ui-monospace, Consolas, monospace';
const AGENT_R = 19;

export function nodeBits(n) {
  if (n.kind === 'Source') return R;
  if (n.kind === 'DataStore') return B;
  if (n.kind === 'Sink') return G;
  if (n.kind === 'Agent') return (n.untrusted ? R : 0) | (n.private ? B : 0) | (n.external ? G : 0);
  return 0;
}

// What a node adds to light passing through it.
function adds(n) {
  if (!n) return 0;
  if (n.kind === 'Source') return R;
  if (n.kind === 'Sink') return G;
  if (n.kind === 'Agent' && n.private) return B;
  return 0;
}

const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function seeded(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

// -- layout -------------------------------------------------------------------
function layout(nodes, flows, W, H) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const side = (n) => n && (n.kind === 'DataStore' || n.kind === 'Memory');
  const succ = new Map(nodes.map((n) => [n.id, []]));
  for (const f of flows) {
    if (side(byId.get(f.src)) || side(byId.get(f.dst))) continue;
    if (succ.has(f.src) && byId.has(f.dst)) succ.get(f.src).push(f.dst);
  }
  const seen = new Set();
  const order = [];
  const visit = (id) => {
    seen.add(id);
    for (const n of succ.get(id) ?? []) if (!seen.has(n)) visit(n);
    order.push(id);
  };
  for (const n of nodes) if (n.kind === 'Source' && !seen.has(n.id)) visit(n.id);
  for (const n of nodes) if (!seen.has(n.id) && !side(n)) visit(n.id);
  order.reverse();
  const at = new Map(order.map((id, i) => [id, i]));
  const rank = new Map(order.map((id) => [id, byId.get(id).kind === 'Source' ? 0 : 1]));
  for (const id of order) {
    for (const n of succ.get(id) ?? []) if (at.get(n) > at.get(id)) rank.set(n, Math.max(rank.get(n), rank.get(id) + 1));
  }
  const inner = nodes.filter((n) => n.kind === 'Agent').map((n) => rank.get(n.id) ?? 1);
  const sinkRank = Math.max(1, ...inner) + 1;

  // Leave room for the longest source and sink labels.
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `400 12px ${MONO}`;
  const widest = (kind) => Math.max(60, ...nodes.filter((n) => n.kind === kind).map((n) => measure.measureText(n.tool ?? n.name ?? n.id).width));
  const pad = { l: Math.min(300, widest('Source') + 44), r: Math.min(320, widest('Sink') + 48), t: 104, b: 104 };
  const xOf = (r) => pad.l + (r / sinkRank) * (W - pad.l - pad.r);
  const mid = (pad.t + H - pad.b) / 2;
  const pos = new Map();
  const spread = (list, x, gap, y0, y1) => {
    const g = Math.min(gap, (y1 - y0) / Math.max(1, list.length - 1));
    list.forEach((n, i) => pos.set(n.id, { x, y: mid + (i - (list.length - 1) / 2) * g }));
  };
  spread(nodes.filter((n) => n.kind === 'Source'), xOf(0), 40, pad.t, H - pad.b);
  spread(nodes.filter((n) => n.kind === 'Sink'), xOf(sinkRank), 40, pad.t, H - pad.b);
  const columns = new Map();
  for (const n of nodes.filter((n) => n.kind === 'Agent')) {
    const r = rank.get(n.id) ?? 1;
    if (!columns.has(r)) columns.set(r, []);
    columns.get(r).push(n);
  }
  for (const [r, list] of columns) {
    list.sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0) || a.id.localeCompare(b.id));
    spread(list, xOf(r), 176, pad.t + 32, H - pad.b - 32);
  }
  // Memory sits in a band along the bottom, under the agents that use it;
  // data stores along the top, over the agents that read them.
  const users = new Map();
  for (const f of flows) {
    const a = byId.get(f.src);
    const b = byId.get(f.dst);
    const [s, other] = side(a) ? [a, b] : side(b) ? [b, a] : [];
    if (!s || !pos.has(other?.id)) continue;
    if (!users.has(s.id)) users.set(s.id, []);
    users.get(s.id).push(pos.get(other.id).x);
  }
  const bandX = (id) => {
    const xs = users.get(id) ?? [W / 2];
    return xs.reduce((a, b) => a + b, 0) / xs.length;
  };
  // Spread a band by the width of its labels; when it gets crowded, every
  // other label drops to a second row.
  const placeBand = (list, y, stagger) => {
    const width = (n) => measure.measureText(n.kind === 'Memory' ? n.name : (n.tool ?? n.name ?? n.id)).width + (n.kind === 'Memory' ? 28 : 16);
    const items = list.map((n) => ({ n, x: bandX(n.id), w: width(n) })).sort((a, b) => a.x - b.x);
    const span = items.reduce((s, it) => s + it.w, 0);
    const twoRows = stagger && span > (W - pad.l - pad.r) * 0.9;
    for (let i = 1; i < items.length; i++) {
      const prev = twoRows && i > 1 ? items[i - 2] : items[i - 1];
      const gap = twoRows && i > 1 ? (prev.w + items[i].w) / 2 + 12 : (items[i - 1].w + items[i].w) / 2 + (twoRows ? 0 : 12);
      items[i].x = Math.max(items[i].x, prev.x + gap, items[i - 1].x + (twoRows ? 24 : gap));
    }
    const over = items.length ? items[items.length - 1].x + items[items.length - 1].w / 2 - (W - 16) : 0;
    items.forEach((it, i) => pos.set(it.n.id, {
      x: Math.max(it.w / 2 + 16, it.x - Math.max(0, over)),
      y: y + (twoRows && i % 2 ? 30 : 0),
    }));
  };
  placeBand(nodes.filter((n) => n.kind === 'DataStore'), 44, true);
  placeBand(nodes.filter((n) => n.kind === 'Memory'), H - 48, false);
  return pos;
}

// -- the map ------------------------------------------------------------------
export class LightMap {
  constructor(canvas, { onPick, onHover } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onPick = onPick;
    this.onHover = onHover;
    this.nodes = [];
    this.flows = [];
    this.paths = [];
    this.rays = [];
    this.prev = null; // threads fading out after a change
    this.highlight = null;
    this.hoverKey = null;
    this.effects = [];
    this.reveal = null;
    this.stationsIn = 0;
    this.lastRipple = new Map();
    this.cost = { sum: 0, n: 0 }; // frame cost of the live threads
    this.live = true; // false: threads are baked into the base layer
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.base = document.createElement('canvas'); // bench, flows, gates
    this.top = document.createElement('canvas'); // stations and labels
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerleave', () => this.setHover(null));
    canvas.addEventListener('click', (e) => this.onPick?.(this.hit(e)));
    this.visible = true;
    new IntersectionObserver(([e]) => (this.visible = e.isIntersecting)).observe(canvas);
    const loop = (t) => {
      requestAnimationFrame(loop);
      if (this.visible && !document.hidden) this.frame(t);
    };
    requestAnimationFrame(loop);
  }

  resize() {
    const box = this.canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(640, Math.round(box.width));
    this.H = Math.round(box.height) || 640;
    for (const c of [this.canvas, this.base, this.top]) {
      c.width = this.W * dpr;
      c.height = this.H * dpr;
    }
    this.canvas.style.width = `${this.W}px`;
    this.canvas.style.height = `${this.H}px`;
    this.dpr = dpr;
    if (this.nodes.length) {
      this.pos = layout(this.nodes, this.flows, this.W, this.H);
      this.rays = this.buildRays(this.paths);
      this.prev = null;
      this.renderLayers();
    }
  }

  setGraph(nodes, flows) {
    this.nodes = nodes;
    this.flows = flows;
    this.byId = new Map(nodes.map((n) => [n.id, n]));
    this.pos = layout(nodes, flows, this.W, this.H);
  }

  // Draw the threads again from Relate's leak paths. `reveal` draws the given
  // rays in from source to sink; `crossfade` fades the old threads out.
  setLeaks(paths, flows, { reveal = null, crossfade = false } = {}) {
    const now = performance.now();
    if (crossfade && this.rays.length) this.prev = { rays: this.rays, start: now, dur: 1000 };
    this.paths = paths;
    this.flows = flows;
    this.rays = this.buildRays(paths);
    if (reveal && !this.reduced) {
      const ids = reveal === 'all' ? new Set(this.rays.map((r) => r.key)) : reveal;
      this.reveal = { start: now + (reveal === 'all' ? 350 : 0), dur: 1800, rays: ids };
      if (reveal === 'all') this.stationsIn = now;
    } else this.reveal = null;
    this.renderLayers();
  }

  setHighlight(path) {
    this.highlight = path ? path.flows.join('|') : null;
    this.renderLayers();
  }

  // -- geometry -------------------------------------------------------------
  buildRays(paths) {
    const pos = this.pos;
    // Lanes: where several threads pass one station they run side by side.
    const through = new Map();
    paths.forEach((p, i) => p.nodes.forEach((id, j) => {
      if (!through.has(id)) through.set(id, []);
      through.get(id).push(`${i}:${j}`);
    }));
    const lane = (id, key) => {
      const list = through.get(id) ?? [];
      const n = list.length;
      const k = list.indexOf(key);
      const node = this.byId.get(id);
      const width = node?.kind === 'Agent' ? 30 : node?.kind === 'Memory' ? 22 : 8;
      const gap = n > 1 ? Math.min(3.4, width / (n - 1)) : 0;
      return (k - (n - 1) / 2) * gap;
    };
    const comets = paths.length > 48 ? 2 : 3;
    return paths.map((p, i) => {
      const rnd = seeded(p.flows.join('|'));
      const pts = p.nodes.map((id, j) => {
        const q = pos.get(id) ?? { x: 0, y: 0 };
        return { x: q.x, y: q.y + lane(id, `${i}:${j}`) };
      });
      let acc = 0;
      let len = 0;
      const segs = [];
      const nodeS = [0];
      const line = [];
      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j];
        const b = pts[j + 1];
        const startBits = acc | adds(this.byId.get(p.nodes[j]));
        const endBits = startBits | adds(this.byId.get(p.nodes[j + 1]));
        acc = startBits;
        const dx = b.x - a.x;
        const k = Math.max(Math.abs(dx) * 0.5, 50);
        const c1 = { x: a.x + k, y: a.y };
        const c2 = { x: b.x - k, y: b.y };
        const n = Math.max(14, Math.round(Math.hypot(dx, b.y - a.y) / 9));
        const samples = [];
        let prev = null;
        for (let s = 0; s <= n; s++) {
          const t = s / n;
          const u = 1 - t;
          const x = u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x;
          const y = u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y;
          if (prev) len += Math.hypot(x - prev.x, y - prev.y);
          const q = { x, y, s: len, t, nx: 0, ny: 1 };
          if (prev) {
            const nl = Math.hypot(y - prev.y, x - prev.x) || 1;
            q.nx = -(y - prev.y) / nl;
            q.ny = (x - prev.x) / nl;
            if (s === 1) { prev.nx = q.nx; prev.ny = q.ny; }
          }
          samples.push(q);
          line.push({ x, y, s: len, seg: j, t });
          prev = q;
        }
        nodeS.push(len);
        segs.push({ samples, c0: LIGHT[startBits], c1: LIGHT[endBits], bits: endBits, flow: p.flows[j], grads: new Map() });
      }
      return {
        key: p.flows.join('|'),
        path: p,
        segs,
        line,
        len,
        nodeS,
        seedA: rnd() * 10,
        seedB: rnd() * 10,
        speed: 80 + rnd() * 50,
        comets: Array.from({ length: comets }, (_, c) => ({ phase: (c + rnd() * 0.6) / comets, last: -1 })),
      };
    });
  }

  pointAt(ray, s) {
    const L = ray.line;
    let lo = 0;
    let hi = L.length - 1;
    while (lo < hi - 1) {
      const m = (lo + hi) >> 1;
      if (L[m].s < s) lo = m;
      else hi = m;
    }
    const a = L[lo];
    const b = L[hi];
    const t = b.s === a.s ? 0 : (s - a.s) / (b.s - a.s);
    const seg = ray.segs[b.seg];
    const tt = a.seg === b.seg ? a.t + (b.t - a.t) * t : b.t;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, c: mix(seg.c0, seg.c1, tt) };
  }

  // -- the threads ---------------------------------------------------------------
  grad(ctx, seg, alpha) {
    const key = Math.round(alpha * 50);
    let g = seg.grads.get(key);
    if (!g) {
      const a = seg.samples[0];
      const b = seg.samples[seg.samples.length - 1];
      g = ctx.createLinearGradient(a.x, a.y, b.x, b.y === a.y && b.x === a.x ? b.y + 0.01 : b.y);
      g.addColorStop(0, rgba(seg.c0, key / 50));
      g.addColorStop(1, rgba(seg.c1, key / 50));
      seg.grads.set(key, g);
    }
    return g;
  }

  // One strand of a thread. It wavers with time between stations and pinches
  // to a point at each station, like light focused through a lens.
  strand(ctx, ray, amp, seed, width, alpha, time, upto = Infinity) {
    if (alpha < 0.01) return;
    ctx.lineWidth = width;
    for (const seg of ray.segs) {
      const pts = seg.samples;
      if (pts[0].s > upto) return;
      ctx.strokeStyle = this.grad(ctx, seg, alpha);
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const q = pts[i];
        if (q.s > upto) break;
        const pinch = Math.sin(Math.PI * q.t);
        const w = amp * pinch * (Math.sin(q.s * 0.042 + seed + time * 0.9) * 0.7 + Math.sin(q.s * 0.11 + seed * 2.3 - time * 1.5) * 0.3);
        const x = q.x + q.nx * w;
        const y = q.y + q.ny * w;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  drawRay(ctx, ray, fade, time, upto) {
    // Many threads add up to white on their own; keep dense systems readable.
    const density = Math.max(0.45, Math.min(1, Math.sqrt(24 / Math.max(1, this.rays.length))));
    const dim = this.highlight && this.highlight !== ray.key;
    const lit = this.highlight === ray.key || this.hoverKey === ray.key;
    const a = fade * density * (dim ? 0.12 : lit ? 1.8 : 1);
    this.strand(ctx, ray, 2.2, ray.seedA, lit ? 1.8 : 1.2, Math.min(1, 0.44 * a), time, upto);
    this.strand(ctx, ray, 4.2, ray.seedB, 0.8, Math.min(1, 0.18 * a), time, upto);
    if (lit) this.strand(ctx, ray, 0, 0, 7, 0.08 * fade, time, upto);
  }

  drawThreads(ctx, now) {
    const time = this.reduced || !this.live ? 0 : now / 1000;
    if (this.prev) {
      const k = Math.min(1, (now - this.prev.start) / this.prev.dur);
      for (const ray of this.prev.rays) this.drawRay(ctx, ray, 1 - EASE(k), time);
      if (k >= 1) this.prev = null;
    }
    let i = 0;
    for (const ray of this.rays) {
      let upto = Infinity;
      if (this.reveal?.rays.has(ray.key)) {
        const k = Math.max(0, (now - this.reveal.start) / this.reveal.dur);
        const local = Math.max(0, Math.min(1, k * 1.4 - (i++ % 14) * 0.03));
        upto = ray.len * EASE(local);
        if (upto <= 0) continue;
      }
      this.drawRay(ctx, ray, 1, time, upto);
    }
    if (this.reveal && now - this.reveal.start > this.reveal.dur * 1.1) this.reveal = null;
  }

  // -- static layers ----------------------------------------------------------------
  renderLayers() {
    this.renderBase();
    this.renderTop();
  }

  renderBase() {
    const ctx = this.base.getContext('2d');
    const { W, H } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = BENCH;
    ctx.fillRect(0, 0, W, H);
    // The bench: a fine grid of holes, the only texture on the panel.
    ctx.fillStyle = 'rgba(159,178,214,0.07)';
    for (let x = 12; x < W; x += 24) for (let y = 12; y < H; y += 24) ctx.fillRect(x, y, 1, 1);
    this.drawFlows(ctx);
    if (!this.live) {
      ctx.globalCompositeOperation = 'lighter';
      for (const ray of this.rays) this.drawRay(ctx, ray, 1, 0);
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  curve(ctx, a, b, vertical) {
    ctx.moveTo(a.x, a.y);
    if (vertical) {
      const k = (b.y - a.y) * 0.5;
      ctx.bezierCurveTo(a.x, a.y + k, b.x, b.y - k, b.x, b.y);
    } else {
      const k = Math.max(Math.abs(b.x - a.x) * 0.5, 50);
      ctx.bezierCurveTo(a.x + k, a.y, b.x - k, b.y, b.x, b.y);
    }
  }

  midpoint(a, b, vertical) {
    if (vertical) return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const k = Math.max(Math.abs(b.x - a.x) * 0.5, 50);
    return { x: 0.125 * a.x + 0.375 * (a.x + k) + 0.375 * (b.x - k) + 0.125 * b.x, y: (a.y + b.y) / 2 };
  }

  drawFlows(ctx) {
    const onLeak = new Set(this.paths.flatMap((p) => p.flows));
    for (const f of this.flows) {
      const a = this.pos.get(f.src);
      const b = this.pos.get(f.dst);
      if (!a || !b) continue;
      const fromStore = this.byId.get(f.src)?.kind === 'DataStore';
      ctx.beginPath();
      this.curve(ctx, a, b, fromStore);
      ctx.setLineDash(fromStore ? [2, 4] : []);
      ctx.strokeStyle = fromStore ? 'rgba(86,132,255,0.32)' : onLeak.has(f.id) ? 'rgba(159,178,214,0.10)' : 'rgba(159,178,214,0.18)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
      if (f.gated || f.cut) this.drawGate(ctx, this.midpoint(a, b, fromStore), f.cut);
    }
  }

  // A human gate: two short bars across the flow, like a slit in the bench.
  drawGate(ctx, p, fresh) {
    ctx.save();
    ctx.translate(p.x, p.y);
    if (fresh) {
      ctx.fillStyle = 'rgba(242,184,75,0.16)';
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = GATE;
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    for (const dx of [-3.5, 3.5]) {
      ctx.beginPath();
      ctx.moveTo(dx, -8);
      ctx.lineTo(dx, 8);
      ctx.stroke();
    }
    ctx.restore();
  }

  ticks(ctx, x, y, bits) {
    [[R, '255,84,104'], [B, '86,132,255'], [G, '64,224,150']].forEach(([bit, c], i) => {
      ctx.fillStyle = bits & bit ? `rgb(${c})` : 'rgba(159,178,214,0.18)';
      ctx.fillRect(x + i * 6, y, 3.5, 12);
    });
  }

  renderTop() {
    const ctx = this.top.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const hiNodes = this.highlight ? new Set(this.rays.find((r) => r.key === this.highlight)?.path.nodes ?? []) : null;
    ctx.textBaseline = 'middle';
    for (const n of this.nodes) {
      const p = this.pos.get(n.id);
      if (!p) continue;
      ctx.globalAlpha = hiNodes && !hiNodes.has(n.id) ? 0.35 : 1;
      const bits = nodeBits(n);
      if (n.kind === 'Agent') {
        const all = bits === 7;
        ctx.fillStyle = all ? '#ffffff' : '#16294f';
        ctx.strokeStyle = all ? '#ffffff' : 'rgba(232,240,255,0.75)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, AGENT_R, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // The prism glyph inside every agent station.
        ctx.strokeStyle = all ? BENCH : 'rgba(232,240,255,0.9)';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y - 7.5);
        ctx.lineTo(p.x + 7.5, p.y + 5.5);
        ctx.lineTo(p.x - 7.5, p.y + 5.5);
        ctx.closePath();
        ctx.stroke();
        // Names sit on a small plate of bench colour so threads never run through text.
        const plate = (text, font, y, color) => {
          ctx.font = font;
          const w = ctx.measureText(text).width + 14;
          ctx.fillStyle = 'rgba(15,29,58,0.88)';
          ctx.beginPath();
          ctx.roundRect(p.x - w / 2, y - 11, w, 22, 6);
          ctx.fill();
          ctx.fillStyle = color;
          ctx.textAlign = 'center';
          ctx.fillText(text, p.x, y + 0.5);
        };
        plate(n.id, `500 14px ${SANS}`, p.y - AGENT_R - 18, INK.text);
        ctx.fillStyle = 'rgba(15,29,58,0.88)';
        ctx.fillRect(p.x - 12, p.y + AGENT_R + 4, 24, 18);
        this.ticks(ctx, p.x - 8.5, p.y + AGENT_R + 7, bits);
        if (n.role) plate(n.role, `400 12px ${SANS}`, p.y + AGENT_R + 36, INK.soft);
      } else if (n.kind === 'Memory') {
        ctx.font = `400 12px ${MONO}`;
        const w = ctx.measureText(n.name).width + 28;
        ctx.strokeStyle = 'rgba(232,240,255,0.5)';
        ctx.fillStyle = '#132447';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(p.x - w / 2, p.y - 14, w, 28, 8);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = INK.text;
        ctx.textAlign = 'center';
        ctx.fillText(n.name, p.x, p.y + 0.5);
      } else {
        const c = n.kind === 'Source' ? LIGHT[1] : n.kind === 'Sink' ? LIGHT[4] : LIGHT[2];
        ctx.fillStyle = rgba(c, 1);
        ctx.beginPath();
        if (n.kind === 'DataStore') ctx.rect(p.x - 4, p.y - 4, 8, 8);
        else ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = `400 12px ${MONO}`;
        ctx.fillStyle = INK.soft;
        const label = n.tool ?? n.name ?? n.id;
        if (n.kind === 'Source') { ctx.textAlign = 'right'; ctx.fillText(label, p.x - 14, p.y); }
        else if (n.kind === 'Sink') { ctx.textAlign = 'left'; ctx.fillText(label, p.x + 14, p.y); }
        else { ctx.textAlign = 'center'; ctx.fillText(label, p.x, p.y - 18); }
      }
      ctx.globalAlpha = 1;
    }
  }

  // -- frame ------------------------------------------------------------------------
  frame(now) {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.base, 0, 0);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = 'lighter';

    if (this.live) {
      const t0 = performance.now();
      this.drawThreads(ctx, now);
      this.watchCost(performance.now() - t0);
    }
    if (!this.reduced && !this.reveal) this.drawComets(ctx, now);
    this.effects = this.effects.filter((fx) => {
      const k = (now - fx.start) / fx.dur;
      if (k < 0) return true;
      fx.draw(ctx, Math.min(1, k));
      return k < 1;
    });

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    // Stations arrive first on load, then the threads draw in.
    const k = this.stationsIn ? Math.min(1, (now - this.stationsIn) / 500) : 1;
    ctx.globalAlpha = EASE(k);
    ctx.drawImage(this.top, 0, 0);
    ctx.globalAlpha = 1;
  }

  // If live threads cost too much on this machine, bake them into the base.
  watchCost(ms) {
    this.cost.sum += ms;
    this.cost.n += 1;
    if (this.cost.n < 120) return;
    if (this.cost.sum / this.cost.n > 12) {
      this.live = false;
      this.renderBase();
    }
    this.cost = { sum: 0, n: 0 };
  }

  // Comets of light travelling every leak thread, in the direction data flows.
  // Where one passes a station the station ripples; where it leaves through a
  // sink, the sink flashes in the colour the light ended up as.
  drawComets(ctx, now) {
    const sec = now / 1000;
    for (const ray of this.rays) {
      const dim = this.highlight && this.highlight !== ray.key;
      if (dim) continue;
      const lit = this.highlight === ray.key || this.hoverKey === ray.key;
      const loop = ray.len + 120;
      for (const c of ray.comets) {
        const s = ((sec * ray.speed + c.phase * loop) % loop) - 40;
        if (c.last >= 0 && s > c.last) {
          for (let j = 1; j < ray.nodeS.length; j++) {
            if (c.last < ray.nodeS[j] && s >= ray.nodeS[j]) this.arrive(ray, j, now);
          }
        }
        c.last = s;
        if (s > 0 && s < ray.len) this.comet(ctx, ray, s, lit ? 70 : 52, lit ? 1 : 0.8);
      }
    }
  }

  comet(ctx, ray, s, tail, strength) {
    const steps = 10;
    for (let i = steps; i >= 1; i--) {
      const q = this.pointAt(ray, Math.max(0, s - (tail * i) / steps));
      ctx.fillStyle = rgba(q.c, strength * (1 - i / steps) * 0.55);
      ctx.beginPath();
      ctx.arc(q.x, q.y, 1.2 + (1 - i / steps) * 1.2, 0, Math.PI * 2);
      ctx.fill();
    }
    const h = this.pointAt(ray, s);
    ctx.fillStyle = rgba(h.c, 0.16 * strength);
    ctx.beginPath();
    ctx.arc(h.x, h.y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = rgba(mix(h.c, [255, 255, 255], 0.5), strength);
    ctx.beginPath();
    ctx.arc(h.x, h.y, 2.3, 0, Math.PI * 2);
    ctx.fill();
  }

  arrive(ray, j, now) {
    const id = ray.path.nodes[j];
    const node = this.byId.get(id);
    const last = this.lastRipple.get(id) ?? 0;
    if (now - last < (node?.kind === 'Sink' ? 520 : 380) || this.effects.length > 90) return;
    this.lastRipple.set(id, now);
    const p = this.pos.get(id);
    if (!p || !node) return;
    const c = this.pointAt(ray, Math.min(ray.len, ray.nodeS[j])).c;
    if (node.kind === 'Sink') {
      this.effects.push({ start: now, dur: 650, draw: (ctx, k) => this.burst(ctx, p.x, p.y, c, k, 8, 0.75) });
    } else {
      const r0 = node.kind === 'Agent' ? AGENT_R + 2 : 16;
      this.effects.push({
        start: now,
        dur: 900,
        draw: (ctx, k) => {
          ctx.strokeStyle = rgba(c, 0.45 * (1 - k));
          ctx.lineWidth = 1.4 * (1 - k) + 0.4;
          ctx.beginPath();
          if (node.kind === 'Memory') ctx.ellipse(p.x, p.y, r0 * 3 + k * 18, 14 + k * 12, 0, 0, Math.PI * 2);
          else ctx.arc(p.x, p.y, r0 + EASE(k) * 20, 0, Math.PI * 2);
          ctx.stroke();
        },
      });
    }
  }

  burst(ctx, x, y, c, k, n, strength = 1) {
    const r0 = 5 + k * 10;
    const r1 = 9 + k * 24;
    ctx.strokeStyle = rgba(c, strength * (1 - k));
    ctx.lineWidth = 1.3;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + 0.3;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
      ctx.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
      ctx.stroke();
    }
    ctx.fillStyle = rgba(c, 0.25 * strength * (1 - k));
    ctx.beginPath();
    ctx.arc(x, y, 6 + k * 6, 0, Math.PI * 2);
    ctx.fill();
  }

  // An injected instruction entering at each source and travelling every leak
  // thread; stations ripple as it passes and the sink flashes when it lands.
  inject(paths) {
    const keys = new Set(paths.map((p) => p.flows.join('|')));
    const rays = this.rays.filter((r) => keys.has(r.key)).slice(0, 48);
    const start = performance.now();
    rays.forEach((ray, i) => {
      const dur = 1500 + ray.len * 1.1;
      let last = -1;
      this.effects.push({
        start: start + i * 60,
        dur,
        draw: (ctx, k) => {
          const s = ray.len * EASE(k);
          for (let j = 1; j < ray.nodeS.length; j++) if (last < ray.nodeS[j] && s >= ray.nodeS[j]) this.arrive(ray, j, performance.now());
          last = s;
          this.comet(ctx, ray, s, 90, 1);
        },
      });
      const end = ray.line[ray.line.length - 1];
      this.effects.push({
        start: start + i * 60 + dur * 0.94,
        dur: 800,
        draw: (ctx, k) => this.burst(ctx, end.x, end.y, LIGHT[7], k, 12),
      });
    });
  }

  // A fix lands: at every cut flow the light scatters and stops.
  cut(flowIds) {
    const start = performance.now();
    const seen = new Set();
    for (const ray of this.rays) {
      for (const seg of ray.segs) {
        if (!flowIds.includes(seg.flow)) continue;
        const q = seg.samples[Math.floor(seg.samples.length / 2)];
        const rnd = seeded(ray.key + seg.flow);
        const sparks = Array.from({ length: 8 }, () => ({ a: rnd() * Math.PI * 2, v: 12 + rnd() * 34 }));
        this.effects.push({
          start: start + rnd() * 220,
          dur: 1200,
          draw: (ctx, k) => {
            ctx.strokeStyle = rgba(seg.c1, 0.9 * (1 - k));
            ctx.lineWidth = 1.1;
            for (const sp of sparks) {
              const d0 = sp.v * EASE(k);
              const d1 = d0 + 7 * (1 - k);
              ctx.beginPath();
              ctx.moveTo(q.x + Math.cos(sp.a) * d0, q.y + Math.sin(sp.a) * d0 + k * k * 12);
              ctx.lineTo(q.x + Math.cos(sp.a) * d1, q.y + Math.sin(sp.a) * d1 + k * k * 12);
              ctx.stroke();
            }
          },
        });
        if (seen.has(seg.flow)) continue;
        seen.add(seg.flow);
        // One shock ring per cut flow, in the gate's amber.
        this.effects.push({
          start,
          dur: 1100,
          draw: (ctx, k) => {
            ctx.strokeStyle = `rgba(242,184,75,${0.7 * (1 - k)})`;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(q.x, q.y, 8 + EASE(k) * 40, 0, Math.PI * 2);
            ctx.stroke();
          },
        });
      }
    }
  }

  // -- pointer ------------------------------------------------------------------
  hit(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    for (const n of this.nodes) {
      const p = this.pos.get(n.id);
      if (p && Math.hypot(p.x - x, p.y - y) < (n.kind === 'Agent' ? AGENT_R + 4 : 10)) return { type: 'node', node: n, x, y };
    }
    let best = null;
    let bestD = 8;
    for (const ray of this.rays) {
      for (let i = 0; i < ray.line.length; i += 2) {
        const d = Math.hypot(ray.line[i].x - x, ray.line[i].y - y);
        if (d < bestD) { bestD = d; best = ray; }
      }
    }
    return best ? { type: 'path', path: best.path, key: best.key, x, y } : null;
  }

  onMove(e) {
    const h = this.hit(e);
    this.canvas.style.cursor = h ? 'pointer' : 'default';
    this.setHover(h);
  }

  setHover(h) {
    this.hoverKey = h?.type === 'path' ? h.key : null;
    this.onHover?.(h);
  }
}
