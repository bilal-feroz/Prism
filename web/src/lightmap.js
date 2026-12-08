// The light map: the system laid out like an optics bench, left to right.
// Untrusted sources sit on the left edge, outbound sinks on the right, agents
// in between by how far data has travelled. Every leak path Relate returns is
// drawn as a thread of light. Light adds the colour of each capability it
// picks up (red untrusted, blue private, green sends out), and the threads are
// composited additively, so they really mix: red and blue make magenta, and a
// thread that has all three is white where it leaves the system.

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
const INK = { text: '#e8f0ff', soft: '#9fb2d6', faint: 'rgba(159,178,214,0.55)' };
const EASE = (k) => 1 - Math.pow(1 - k, 3);
const SANS = '"Geist Sans", "Geist", ui-sans-serif, system-ui, sans-serif';
const MONO = '"Geist Mono", ui-monospace, Consolas, monospace';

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

const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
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
  const maxInner = Math.max(1, ...inner);
  const sinkRank = maxInner + 1;

  // Leave room for the longest source and sink labels.
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `400 11px ${MONO}`;
  const widest = (kind) => Math.max(60, ...nodes.filter((n) => n.kind === kind).map((n) => measure.measureText(n.tool ?? n.name ?? n.id).width));
  const pad = { l: Math.min(280, widest('Source') + 40), r: Math.min(300, widest('Sink') + 44), t: 76, b: 76 };
  const xOf = (r) => pad.l + (r / sinkRank) * (W - pad.l - pad.r);
  const mid = (pad.t + H - pad.b) / 2;
  const pos = new Map();
  const spread = (list, x, gap, y0, y1) => {
    const g = Math.min(gap, (y1 - y0) / Math.max(1, list.length - 1));
    list.forEach((n, i) => pos.set(n.id, { x, y: mid + (i - (list.length - 1) / 2) * g }));
  };
  const sources = nodes.filter((n) => n.kind === 'Source');
  const sinks = nodes.filter((n) => n.kind === 'Sink');
  spread(sources, xOf(0), 30, pad.t, H - pad.b);
  spread(sinks, xOf(sinkRank), 30, pad.t, H - pad.b);
  const columns = new Map();
  for (const n of nodes.filter((n) => n.kind === 'Agent')) {
    const r = rank.get(n.id) ?? 1;
    if (!columns.has(r)) columns.set(r, []);
    columns.get(r).push(n);
  }
  for (const [r, list] of columns) {
    list.sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0) || a.id.localeCompare(b.id));
    spread(list, xOf(r), 132, pad.t + 24, H - pad.b - 24);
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
    const width = (n) => measure.measureText(n.kind === 'Memory' ? n.name : (n.tool ?? n.name ?? n.id)).width + (n.kind === 'Memory' ? 24 : 16);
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
      y: y + (twoRows && i % 2 ? 28 : 0),
    }));
  };
  placeBand(nodes.filter((n) => n.kind === 'DataStore'), 36, true);
  placeBand(nodes.filter((n) => n.kind === 'Memory'), H - 40, false);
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
    this.highlight = null;
    this.hover = null;
    this.effects = [];
    this.reveal = null; // {start, dur, rays:Set}
    this.fade = null; // previous base image crossfading out
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.base = document.createElement('canvas');
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerleave', () => this.setHover(null));
    canvas.addEventListener('click', (e) => this.onClick(e));
    this.visible = true;
    new IntersectionObserver(([e]) => (this.visible = e.isIntersecting)).observe(canvas);
    const loop = (t) => {
      requestAnimationFrame(loop);
      if (this.visible) this.frame(t);
    };
    requestAnimationFrame(loop);
  }

  resize() {
    const box = this.canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(640, Math.round(box.width));
    this.H = Math.round(box.height) || 480;
    for (const c of [this.canvas, this.base]) {
      c.width = this.W * dpr;
      c.height = this.H * dpr;
    }
    this.canvas.style.width = `${this.W}px`;
    this.canvas.style.height = `${this.H}px`;
    this.dpr = dpr;
    if (this.nodes.length) {
      this.pos = layout(this.nodes, this.flows, this.W, this.H);
      this.buildRays();
      this.renderBase();
    }
  }

  setGraph(nodes, flows) {
    this.nodes = nodes;
    this.flows = flows;
    this.byId = new Map(nodes.map((n) => [n.id, n]));
    this.pos = layout(nodes, flows, this.W, this.H);
  }

  // Draw the threads again from Relate's leak paths. `reveal` draws the given
  // rays in from source to sink; `crossfade` eases from the old picture.
  setLeaks(paths, flows, { reveal = null, crossfade = false } = {}) {
    if (crossfade && this.base.width) {
      const prev = document.createElement('canvas');
      prev.width = this.base.width;
      prev.height = this.base.height;
      prev.getContext('2d').drawImage(this.base, 0, 0);
      this.fade = { img: prev, start: performance.now(), dur: 900 };
    }
    this.paths = paths;
    this.flows = flows;
    this.buildRays();
    if (reveal && !this.reduced) {
      const ids = reveal === 'all' ? new Set(this.rays.map((r) => r.key)) : reveal;
      this.reveal = { start: performance.now(), dur: 1500, rays: ids };
    } else this.reveal = null;
    this.renderBase();
  }

  setHighlight(path) {
    this.highlight = path ? path.flows.join('|') : null;
    this.renderBase();
  }

  // -- geometry -------------------------------------------------------------
  buildRays() {
    const pos = this.pos;
    // Lanes: where several threads pass one station they run side by side.
    const through = new Map();
    this.paths.forEach((p, i) => p.nodes.forEach((id, j) => {
      if (!through.has(id)) through.set(id, []);
      through.get(id).push(`${i}:${j}`);
    }));
    const lane = (id, key) => {
      const list = through.get(id) ?? [];
      const n = list.length;
      const k = list.indexOf(key);
      const node = this.byId.get(id);
      const width = node?.kind === 'Agent' ? 26 : node?.kind === 'Memory' ? 18 : 8;
      const gap = n > 1 ? Math.min(3.2, width / (n - 1)) : 0;
      return (k - (n - 1) / 2) * gap;
    };
    this.rays = this.paths.map((p, i) => {
      const rnd = seeded(p.flows.join('|'));
      const pts = p.nodes.map((id, j) => {
        const q = pos.get(id) ?? { x: 0, y: 0 };
        return { x: q.x, y: q.y + lane(id, `${i}:${j}`) };
      });
      let acc = 0;
      const segs = [];
      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j];
        const b = pts[j + 1];
        const startBits = acc | adds(this.byId.get(p.nodes[j]));
        const endBits = startBits | adds(this.byId.get(p.nodes[j + 1]));
        acc = startBits;
        const dx = b.x - a.x;
        const k = Math.max(Math.abs(dx) * 0.5, 46);
        const c1 = { x: a.x + k, y: a.y };
        const c2 = { x: b.x - k, y: b.y };
        const n = Math.max(16, Math.round(Math.hypot(dx, b.y - a.y) / 7));
        const samples = [];
        for (let s = 0; s <= n; s++) {
          const t = s / n;
          const u = 1 - t;
          samples.push({
            x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
            y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
          });
        }
        segs.push({ samples, c0: LIGHT[startBits], c1: LIGHT[endBits], bits: endBits, flow: p.flows[j] });
      }
      // Arc length for photons and hit tests.
      const line = [];
      let len = 0;
      segs.forEach((s, si) => s.samples.forEach((q, qi) => {
        if (line.length) len += Math.hypot(q.x - line[line.length - 1].x, q.y - line[line.length - 1].y);
        line.push({ x: q.x, y: q.y, s: len, seg: si, t: qi / (s.samples.length - 1) });
      }));
      return { key: p.flows.join('|'), path: p, segs, line, len, phase: rnd(), speed: 70 + rnd() * 40, seedA: rnd() * 10, seedB: rnd() * 10 };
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
    const tt = a.t + (b.t - a.t) * t;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, c: mix(seg.c0, seg.c1, tt) };
  }

  // -- drawing ----------------------------------------------------------------
  strand(ctx, ray, amp, seed, width, alpha, upto = Infinity) {
    let s = 0;
    for (const seg of ray.segs) {
      const pts = seg.samples;
      const first = pts[0];
      const last = pts[pts.length - 1];
      const grad = ctx.createLinearGradient(first.x, first.y, last.x, last.y || first.y + 0.01);
      grad.addColorStop(0, rgba(seg.c0, alpha));
      grad.addColorStop(1, rgba(seg.c1, alpha));
      ctx.strokeStyle = grad;
      ctx.lineWidth = width;
      ctx.beginPath();
      let prev = null;
      let stop = false;
      for (let i = 0; i < pts.length; i++) {
        const q = pts[i];
        if (prev) s += Math.hypot(q.x - prev.x, q.y - prev.y);
        if (s > upto) { stop = true; break; }
        const nx = prev ? -(q.y - prev.y) : 0;
        const ny = prev ? q.x - prev.x : 1;
        const nl = Math.hypot(nx, ny) || 1;
        // A slow, seeded waver: each thread is its own strand of light.
        const w = amp * (Math.sin(s * 0.045 + seed) * 0.7 + Math.sin(s * 0.11 + seed * 2.3) * 0.3);
        const x = q.x + (nx / nl) * w;
        const y = q.y + (ny / nl) * w;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        prev = q;
      }
      ctx.stroke();
      if (stop) return;
    }
  }

  drawRay(ctx, ray, dim, upto) {
    // Many threads add up to white on their own; keep dense systems readable.
    const density = Math.max(0.45, Math.min(1, Math.sqrt(24 / Math.max(1, this.rays.length))));
    const a = (dim ? 0.12 : 1) * density;
    this.strand(ctx, ray, 1.4, ray.seedA, 1.1, 0.42 * a, upto);
    this.strand(ctx, ray, 2.6, ray.seedB, 0.8, 0.16 * a, upto);
  }

  renderBase() {
    const ctx = this.base.getContext('2d');
    const { W, H } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = BENCH;
    ctx.fillRect(0, 0, W, H);
    // The bench: a fine grid of holes, the only texture on the panel.
    ctx.fillStyle = 'rgba(159,178,214,0.07)';
    for (let x = 12; x < W; x += 24) for (let y = 12; y < H; y += 24) ctx.fillRect(x, y, 1, 1);

    this.drawFlows(ctx);
    ctx.globalCompositeOperation = 'lighter';
    for (const ray of this.rays) {
      if (this.reveal?.rays.has(ray.key)) continue;
      const dim = this.highlight && this.highlight !== ray.key;
      this.drawRay(ctx, ray, dim);
    }
    if (this.highlight) {
      const ray = this.rays.find((r) => r.key === this.highlight);
      if (ray) {
        this.strand(ctx, ray, 0.6, ray.seedA, 2.2, 0.85);
        this.strand(ctx, ray, 0, 0, 6, 0.1);
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    this.drawStations(ctx);
  }

  curve(ctx, a, b, vertical) {
    ctx.moveTo(a.x, a.y);
    if (vertical) {
      const k = (b.y - a.y) * 0.5;
      ctx.bezierCurveTo(a.x, a.y + k, b.x, b.y - k, b.x, b.y);
    } else {
      const k = Math.max(Math.abs(b.x - a.x) * 0.5, 46);
      ctx.bezierCurveTo(a.x + k, a.y, b.x - k, b.y, b.x, b.y);
    }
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
      if (f.gated || f.cut) this.drawGate(ctx, a, b, fromStore, f.cut);
    }
  }

  // A human gate: two short bars across the flow, like a slit in the bench.
  drawGate(ctx, a, b, vertical, fresh) {
    const t = 0.5;
    const u = 1 - t;
    let p;
    if (vertical) {
      const k = (b.y - a.y) * 0.5;
      p = { x: u * u * u * a.x + 3 * u * u * t * a.x + 3 * u * t * t * b.x + t * t * t * b.x, y: u * u * u * a.y + 3 * u * u * t * (a.y + k) + 3 * u * t * t * (b.y - k) + t * t * t * b.y };
    } else {
      const k = Math.max(Math.abs(b.x - a.x) * 0.5, 46);
      p = { x: u * u * u * a.x + 3 * u * u * t * (a.x + k) + 3 * u * t * t * (b.x - k) + t * t * t * b.x, y: u * u * u * a.y + 3 * u * u * t * a.y + 3 * u * t * t * b.y + t * t * t * b.y };
    }
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.strokeStyle = GATE;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    for (const dx of [-3, 3]) {
      ctx.beginPath();
      ctx.moveTo(dx, -7);
      ctx.lineTo(dx, 7);
      ctx.stroke();
    }
    if (fresh) {
      ctx.fillStyle = 'rgba(242,184,75,0.16)';
      ctx.beginPath();
      ctx.arc(0, 0, 12, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  ticks(ctx, x, y, bits, on = 1) {
    [[R, 'rgba(255,84,104,'], [B, 'rgba(86,132,255,'], [G, 'rgba(64,224,150,']].forEach(([bit, c], i) => {
      ctx.fillStyle = bits & bit ? `${c}${on})` : 'rgba(159,178,214,0.18)';
      ctx.fillRect(x + i * 5, y, 3, 10);
    });
  }

  drawStations(ctx) {
    const hiNodes = this.highlight ? new Set(this.rays.find((r) => r.key === this.highlight)?.path.nodes ?? []) : null;
    ctx.textBaseline = 'middle';
    for (const n of this.nodes) {
      const p = this.pos.get(n.id);
      if (!p) continue;
      const dim = hiNodes && !hiNodes.has(n.id);
      ctx.globalAlpha = dim ? 0.35 : 1;
      const bits = nodeBits(n);
      if (n.kind === 'Agent') {
        const all = bits === 7;
        ctx.fillStyle = all ? '#ffffff' : '#16294f';
        ctx.strokeStyle = all ? '#ffffff' : 'rgba(232,240,255,0.7)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // The prism glyph inside every agent station.
        ctx.strokeStyle = all ? BENCH : 'rgba(232,240,255,0.85)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y - 6);
        ctx.lineTo(p.x + 6, p.y + 4.5);
        ctx.lineTo(p.x - 6, p.y + 4.5);
        ctx.closePath();
        ctx.stroke();
        // Names sit on a small plate of bench colour so threads never run through text.
        const plate = (text, font, y, color) => {
          ctx.font = font;
          const w = ctx.measureText(text).width + 12;
          ctx.fillStyle = 'rgba(15,29,58,0.86)';
          ctx.beginPath();
          ctx.roundRect(p.x - w / 2, y - 10, w, 20, 6);
          ctx.fill();
          ctx.fillStyle = color;
          ctx.textAlign = 'center';
          ctx.fillText(text, p.x, y + 0.5);
        };
        plate(n.id, `500 13px ${SANS}`, p.y - 31, INK.text);
        ctx.fillStyle = 'rgba(15,29,58,0.86)';
        ctx.fillRect(p.x - 10, p.y + 19, 20, 16);
        this.ticks(ctx, p.x - 7, p.y + 22, bits);
        if (n.role) plate(n.role, `400 11px ${SANS}`, p.y + 46, INK.soft);
      } else if (n.kind === 'Memory') {
        ctx.strokeStyle = 'rgba(232,240,255,0.45)';
        ctx.fillStyle = '#132447';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(p.x - 52, p.y - 13, 104, 26, 6);
        ctx.fill();
        ctx.stroke();
        ctx.font = `400 11px ${MONO}`;
        ctx.fillStyle = INK.text;
        ctx.textAlign = 'center';
        ctx.fillText(n.name, p.x, p.y + 0.5);
      } else {
        const c = n.kind === 'Source' ? LIGHT[1] : n.kind === 'Sink' ? LIGHT[4] : LIGHT[2];
        ctx.fillStyle = rgba(c, 1);
        ctx.beginPath();
        if (n.kind === 'DataStore') ctx.rect(p.x - 3.5, p.y - 3.5, 7, 7);
        else ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = `400 11px ${MONO}`;
        ctx.fillStyle = INK.soft;
        const label = n.tool ?? n.name ?? n.id;
        if (n.kind === 'Source') { ctx.textAlign = 'right'; ctx.fillText(label, p.x - 12, p.y); }
        else if (n.kind === 'Sink') { ctx.textAlign = 'left'; ctx.fillText(label, p.x + 12, p.y); }
        else { ctx.textAlign = 'center'; ctx.fillText(label, p.x, p.y - 16); }
      }
      ctx.globalAlpha = 1;
    }
  }

  // -- animation ----------------------------------------------------------------
  frame(now) {
    const ctx = this.ctx;
    const { W, H } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.base, 0, 0);
    if (this.fade) {
      const k = Math.min(1, (now - this.fade.start) / this.fade.dur);
      ctx.globalAlpha = 1 - EASE(k);
      ctx.drawImage(this.fade.img, 0, 0);
      ctx.globalAlpha = 1;
      if (k >= 1) this.fade = null;
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = 'lighter';

    // Threads being drawn in, from the source towards the sink.
    if (this.reveal) {
      const k = Math.min(1, (now - this.reveal.start) / this.reveal.dur);
      let i = 0;
      for (const ray of this.rays) {
        if (!this.reveal.rays.has(ray.key)) continue;
        const local = Math.max(0, Math.min(1, (k * 1.35 - (i++ % 12) * 0.03)));
        this.drawRay(ctx, ray, this.highlight && this.highlight !== ray.key, ray.len * EASE(local));
      }
      if (k >= 1) {
        this.reveal = null;
        this.renderBase();
      }
    }

    // Photons: light moving along every leak thread, in the direction data flows.
    if (!this.reduced && !this.reveal) {
      for (const ray of this.rays) {
        if (this.highlight && this.highlight !== ray.key) continue;
        const s = ((now / 1000) * ray.speed + ray.phase * ray.len) % (ray.len + 80) - 40;
        if (s < 0 || s > ray.len) continue;
        this.photon(ctx, ray, s, 26, 0.9);
      }
    }

    this.effects = this.effects.filter((fx) => {
      const k = (now - fx.start) / fx.dur;
      if (k < 0) return true;
      fx.draw(ctx, Math.min(1, k));
      return k < 1;
    });
    ctx.globalCompositeOperation = 'source-over';
  }

  photon(ctx, ray, s, tail, strength) {
    const steps = 8;
    for (let i = steps; i >= 0; i--) {
      const q = this.pointAt(ray, Math.max(0, s - (tail * i) / steps));
      const a = strength * (1 - i / steps) * 0.7;
      ctx.fillStyle = rgba(q.c, a);
      ctx.beginPath();
      ctx.arc(q.x, q.y, i === 0 ? 2 : 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // An injected instruction entering at each source and travelling every leak
  // thread; where it leaves a sink it flashes in the colour it ended up as.
  inject(paths) {
    const keys = new Set(paths.map((p) => p.flows.join('|')));
    const rays = this.rays.filter((r) => keys.has(r.key)).slice(0, 40);
    const start = performance.now();
    rays.forEach((ray, i) => {
      const dur = 1600 + ray.len * 1.2;
      this.effects.push({
        start: start + i * 70,
        dur,
        draw: (ctx, k) => {
          const s = ray.len * EASE(k);
          this.photon(ctx, ray, s, 60, 1);
          ctx.fillStyle = 'rgba(255,255,255,0.9)';
          const head = this.pointAt(ray, s);
          ctx.beginPath();
          ctx.arc(head.x, head.y, 2.4, 0, Math.PI * 2);
          ctx.fill();
        },
      });
      const end = ray.line[ray.line.length - 1];
      this.effects.push({
        start: start + i * 70 + dur * 0.92,
        dur: 700,
        draw: (ctx, k) => this.burst(ctx, end.x, end.y, LIGHT[7], k, 10),
      });
    });
  }

  burst(ctx, x, y, c, k, n) {
    const r0 = 4 + k * 10;
    const r1 = 8 + k * 22;
    ctx.strokeStyle = rgba(c, 0.8 * (1 - k));
    ctx.lineWidth = 1.2;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
      ctx.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
      ctx.stroke();
    }
  }

  // A fix lands: at every cut flow the light scatters and stops.
  cut(flowIds) {
    const start = performance.now();
    const done = new Set();
    for (const ray of this.rays) {
      ray.segs.forEach((seg) => {
        if (!flowIds.includes(seg.flow) || done.has(seg.flow + ray.key)) return;
        done.add(seg.flow + ray.key);
        const q = seg.samples[Math.floor(seg.samples.length / 2)];
        const rnd = seeded(ray.key + seg.flow);
        const sparks = Array.from({ length: 7 }, () => ({ a: rnd() * Math.PI * 2, v: 10 + rnd() * 26 }));
        this.effects.push({
          start: start + rnd() * 200,
          dur: 1100,
          draw: (ctx, k) => {
            ctx.strokeStyle = rgba(seg.c1, 0.9 * (1 - k));
            ctx.lineWidth = 1;
            for (const sp of sparks) {
              const d0 = sp.v * EASE(k);
              const d1 = d0 + 6 * (1 - k);
              ctx.beginPath();
              ctx.moveTo(q.x + Math.cos(sp.a) * d0, q.y + Math.sin(sp.a) * d0 + k * k * 10);
              ctx.lineTo(q.x + Math.cos(sp.a) * d1, q.y + Math.sin(sp.a) * d1 + k * k * 10);
              ctx.stroke();
            }
          },
        });
      });
    }
  }

  // -- pointer ------------------------------------------------------------------
  hit(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    for (const n of this.nodes) {
      const p = this.pos.get(n.id);
      if (p && Math.hypot(p.x - x, p.y - y) < (n.kind === 'Agent' ? 18 : 9)) return { type: 'node', node: n, x, y };
    }
    let best = null;
    let bestD = 7;
    for (const ray of this.rays) {
      for (let i = 0; i < ray.line.length; i += 2) {
        const d = Math.hypot(ray.line[i].x - x, ray.line[i].y - y);
        if (d < bestD) { bestD = d; best = ray; }
      }
    }
    return best ? { type: 'path', path: best.path, x, y } : null;
  }

  onMove(e) {
    const h = this.hit(e);
    this.canvas.style.cursor = h ? 'pointer' : 'default';
    this.setHover(h);
  }

  setHover(h) {
    this.hover = h;
    this.onHover?.(h);
  }

  onClick(e) {
    this.onPick?.(this.hit(e));
  }
}
