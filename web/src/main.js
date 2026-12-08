import '@fontsource/geist-sans/400.css';
import '@fontsource/geist-sans/500.css';
import '@fontsource/geist-mono/400.css';
import './style.css';
import { createIcons, Database, RotateCcw, Plus, Play, Wrench, Check, CircleCheck, TriangleAlert, Scissors, Undo2 } from 'lucide';
import * as db from './db.js';
import { LightMap } from './lightmap.js';

const ICONS = { Database, RotateCcw, Plus, Play, Wrench, Check, CircleCheck, TriangleAlert, Scissors, Undo2 };
const icons = () => createIcons({ icons: ICONS });
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const short = (id) => String(id).replace(/^(src|sink|data):/, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ticks = (o) => `<span class="ticks" aria-hidden="true"><i class="${o.untrusted ? 'r' : ''}"></i><i class="${o.private ? 'b' : ''}"></i><i class="${o.external ? 'g' : ''}"></i></span>`;

const state = {
  index: [],
  catalog: {},
  snapshot: null,
  nodes: [],
  flows: [],
  paths: [],
  gated: [],
  selected: null,
  fixed: false,
  version: '',
  shown: null,
};

const map = new LightMap($('#map'), { onPick, onHover });
if (import.meta.env.DEV) window.__prism = { map, state, db };

// -- boot ---------------------------------------------------------------------
async function boot() {
  icons();
  try {
    state.version = (await db.init()).version;
  } catch (e) {
    $('#title').textContent = 'Relate could not start';
    $('#description').textContent = e.message;
    return;
  }
  const [index, catalog] = await Promise.all([
    fetch('./data/index.json').then((r) => r.json()),
    fetch('./data/catalog.json').then((r) => r.json()).catch(() => ({})),
    document.fonts.ready,
  ]);
  state.index = index;
  state.catalog = catalog;
  $('#engine-version').textContent = `Relate ${state.version} · WebAssembly`;
  renderSystems();
  setupTabs();
  setupCypher();
  setupButtons();
  const wanted = decodeURIComponent(location.hash.slice(1));
  await openSystem(index.some((s) => s.name === wanted) ? wanted : 'support-desk');
  // Back, forward and a pasted link switch the system too.
  addEventListener('hashchange', () => {
    const name = decodeURIComponent(location.hash.slice(1));
    if (name !== state.want && state.index.some((s) => s.name === name)) openSystem(name);
  });
}

function renderSystems() {
  const active = state.snapshot?.scenario.name;
  $('#systems').innerHTML = state.index
    .map((s) => `<button class="system ${s.name === active ? 'on' : ''}" data-name="${esc(s.name)}" aria-current="${s.name === active}">
        <span class="name">${esc(s.name)}</span><span class="count ${s.leak_paths ? '' : 'zero'}">${s.leak_paths}</span></button>`)
    .join('');
  $('#systems').querySelectorAll('.system').forEach((b) => b.addEventListener('click', () => openSystem(b.dataset.name)));
  $('#system-select').innerHTML = state.index.map((s) => `<option value="${esc(s.name)}">${esc(s.name)} · ${s.leak_paths}</option>`).join('');
  if (active) $('#system-select').value = active;
}

// Everything that touches the store runs one at a time.
let queue = Promise.resolve();
function exclusive(fn) {
  return (...args) => {
    const run = queue.then(() => fn(...args));
    queue = run.catch((e) => notice(`Something went wrong: ${e.message}`, 'triangle-alert'));
    return run;
  };
}
const setBusy = (b) => document.querySelectorAll('.actions button').forEach((x) => (x.disabled = b));

const openSystem = exclusive(async (name) => {
  setBusy(true);
  state.want = name;
  if (decodeURIComponent(location.hash.slice(1)) !== name) location.hash = name;
  const entry = state.index.find((s) => s.name === name);
  const snap = await fetch(`./${entry.file}`).then((r) => r.json());
  state.snapshot = snap;
  state.fixed = false;
  state.selected = null;
  state.shown = null;
  renderSystems();
  $('#title').textContent = snap.scenario.name;
  $('#description').textContent = snap.scenario.description || '';
  const t0 = performance.now();
  await db.load(snap);
  const loadMs = performance.now() - t0;
  await refresh({ reveal: 'all' });
  const same = sameRoutes(state.paths, snap.analysis.leak_paths);
  $("#engine-graph").textContent = `${snap.graph.nodes.length} nodes · ${snap.graph.rels.length} rels · ${loadMs.toFixed(0)} ms`;
  $('#engine-match').innerHTML = same
    ? `<i data-lucide="circle-check" class="ok"></i><span>Matches the CLI: ${plural(snap.analysis.leak_paths.length, 'path')}</span>`
    : `<i data-lucide="triangle-alert"></i><span>Differs from the CLI (${snap.analysis.leak_paths.length})</span>`;
  icons();
  hideNotice();
  setBusy(false);
});

function sameRoutes(a, b) {
  const k = (p) => p.flows.join('|');
  const sa = new Set(a.map(k));
  return a.length === b.length && b.every((p) => sa.has(k(p)));
}

// Ask Relate again and redraw.
async function refresh({ reveal = null, crossfade = false, graphChanged = true } = {}) {
  const [nodes, flows, paths, gated] = await Promise.all([db.graphNodes(), db.graphFlows(), db.leakPaths(), db.gatedPaths()]);
  Object.assign(state, { nodes, flows, paths, gated });
  if (graphChanged) map.setGraph(nodes, flows);
  map.setLeaks(paths, flows, { reveal, crossfade });
  map.setHighlight(state.selected != null ? paths[state.selected] : null);
  renderStats();
  renderPaths();
  renderExplain();
  renderFix();
  renderAgents();
}

// -- stats ----------------------------------------------------------------------
function renderStats() {
  const n = state.paths.length;
  const single = state.paths.filter((p) => p.trifecta_agents.length).length;
  tween($('#stat-paths'), state.shown ?? n, n);
  state.shown = n;
  $('#stat-paths').classList.toggle('safe', n === 0);
  $('#stat-paths-note').textContent = n ? `${n - single} cross-agent · ${single} single-agent` : 'nothing leaks';
  const agents = state.nodes.filter((x) => x.kind === 'Agent');
  const flagged = agents.filter((a) => a.trifecta).length;
  $('#stat-flagged').innerHTML = `${flagged}<small> of ${agents.length}</small>`;
  $('#stat-gated').textContent = state.gated.length;
  const fix = state.snapshot.analysis.fix;
  const before = state.snapshot.analysis.leak_paths.length;
  if (!before) {
    $('#stat-fix').textContent = '–';
    $('#stat-fix-note').textContent = 'nothing to fix';
  } else {
    $('#stat-fix').innerHTML = `${fix.changes.length}<small> ${fix.changes.length === 1 ? 'change' : 'changes'}</small>`;
    $('#stat-fix-note').textContent = state.fixed ? `applied · ${before} → ${n} in this tab` : `${before} → ${fix.after} · checked in Relate`;
  }
}

function tween(el, from, to) {
  if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = to;
    return;
  }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 900);
    el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// -- paths --------------------------------------------------------------------------
function routeHtml(p) {
  const priv = new Set(p.private_agents);
  return p.nodes
    .map((id) => {
      const cls = id.startsWith('src:') ? 'src' : id.startsWith('sink:') ? 'sink' : priv.has(id) ? 'priv' : '';
      return `<span class="${cls}">${esc(short(id))}</span>`;
    })
    .join('<span class="sep">→</span><wbr>');
}

function renderPaths() {
  const list = $('#paths');
  const n = state.paths.length;
  $('#paths-meta').textContent = n ? `${plural(n, 'path')} · click one to trace it` : '';
  if (!n) {
    list.innerHTML = `<p class="empty"><b>No leak paths.</b> Every route from untrusted input past private data to an outside channel is cut or held by a human gate${state.gated.length ? ` (${plural(state.gated.length, 'route')} rely on a gate)` : ''}.</p>`;
    return;
  }
  list.innerHTML = state.paths
    .map((p, i) => {
      const kind = p.trifecta_agents.length ? 'single-agent' : 'cross-agent';
      return `<button class="path ${state.selected === i ? 'on' : ''}" data-i="${i}">
        <span class="idx">${String(i + 1).padStart(2, '0')}</span>
        <span class="route">${routeHtml(p)}</span>
        <span class="kind ${p.trifecta_agents.length ? 'single' : ''}">${p.relay ? 'relay · ' : ''}${kind}</span>
      </button>`;
    })
    .join('');
  list.querySelectorAll('.path').forEach((b) => b.addEventListener('click', () => select(Number(b.dataset.i))));
}

function select(i, { scroll = false } = {}) {
  state.selected = state.selected === i ? null : i;
  map.setHighlight(state.selected != null ? state.paths[state.selected] : null);
  $('#paths').querySelectorAll('.path').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === state.selected));
  if (scroll && state.selected != null) $(`.path[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  showTab('explain');
  renderExplain();
}

// -- inspector ----------------------------------------------------------------------
async function renderExplain() {
  const el = $('#tab-explain');
  const p = state.paths[state.selected];
  if (!p) {
    const n = state.paths.length;
    const cross = state.paths.filter((x) => !x.trifecta_agents.length).length;
    el.innerHTML = n
      ? `<p class="hint">Pick a path in the list or a thread on the map to see each step and who labelled each tool</p>
         <div class="verdict"><b>${plural(cross, 'path')} of ${n}</b> leak only across agents. On those, no single agent holds all three, so a per-agent check passes the system.</div>`
      : `<div class="verdict safe"><b>Nothing leaks.</b> Prism found no route from untrusted input past private data to an outside channel.</div>`;
    return;
  }
  el.innerHTML = '<p class="hint">Asking Relate</p>';
  const steps = await db.explainPath(p.flows);
  const priv = {};
  for (const a of p.private_agents) priv[a] = await db.explainPrivate(a);
  if (state.paths[state.selected] !== p) return;
  const prov = (labels, cap) => {
    const l = (labels || []).filter((x) => x && (x.capability ?? cap) === cap).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0];
    return l ? `<span class="prov">${esc(cap)} · labelled by ${esc(l.labeled_by)}, ${Number(l.confidence).toFixed(2)} · ${esc(l.evidence)}</span>` : '';
  };
  const out = [];
  const step = (cls, html) => out.push(`<div class="step ${cls}"><span class="bar"></span><p>${html}</p></div>`);
  for (const s of steps) {
    if (s.kind === 'ingest' || s.kind === 'seed') step('r', `Untrusted content enters through <code>${esc(s.tool)}</code> and reaches <b>${esc(s.to)}</b>${prov(s.labels, 'untrusted')}`);
    else if (s.kind === 'handoff') step('', `<b>${esc(s.from)}</b> hands its output to <b>${esc(s.to)}</b>, with no approval gate`);
    else if (s.kind === 'mem_write') step('', `<b>${esc(s.from)}</b> writes it into shared memory <b>${esc(s.to)}</b>`);
    else if (s.kind === 'mem_read') step('', `<b>${esc(s.to)}</b> reads <b>${esc(s.from)}</b>, so the content reaches it`);
    else if (s.kind === 'send') step('g', `<b>${esc(s.from)}</b> can send data out through <code>${esc(s.tool)}</code>${prov(s.labels, 'external')}`);
    if (['ingest', 'seed', 'handoff', 'mem_read'].includes(s.kind) && priv[s.to]?.length) {
      const tools = priv[s.to].map((x) => `<code>${esc(x.tool)}</code>`).join(', ');
      const labels = priv[s.to].flatMap((x) => x.labels.map((l) => ({ ...l, capability: 'private' })));
      step('b', `<b>${esc(s.to)}</b> can read private data through ${tools}${prov(labels, 'private')}`);
    }
  }
  const verdict = p.trifecta_agents.length
    ? `<b>${esc(p.trifecta_agents.join(', '))}</b> holds all three on its own, so a per-agent check finds this one too.`
    : `<b>No single agent on this path holds all three.</b> The chain does, so a per-agent check passes it.`;
  el.innerHTML = `<div class="steps">${out.join('')}</div><div class="verdict">${verdict}</div>
    <details><summary>The Cypher behind it</summary><pre>${esc(await db.cypher(p.relay ? 'relay_paths' : 'leak_paths'))}</pre><pre>${esc(await db.cypher('explain_path'))}</pre></details>`;
}

function renderFix() {
  const el = $('#tab-fix');
  const fix = state.snapshot.analysis.fix;
  const before = state.snapshot.analysis.leak_paths.length;
  if (!before) {
    el.innerHTML = `<div class="verdict safe"><b>Nothing to fix.</b> The CLI found no leak paths in this system.</div>`;
    return;
  }
  const naive = new Set(state.snapshot.analysis.leak_paths.map((p) => p.flows[p.flows.length - 1])).size;
  el.innerHTML =
    (state.fixed
      ? `<div class="verdict safe" style="margin:0 0 12px"><b>Applied in this tab.</b> Relate reran the leak queries: ${before} → ${state.paths.length}.</div>`
      : `<p class="hint">The cheapest set of changes that closes all ${before}, from <code>prism fix</code>, checked in Relate</p>`) +
    fix.changes
      .map((c) => `<div class="change"><div class="what">${esc(c.remedy)}</div>
        <div class="why">closes ${c.closes} of ${before} · cost ${c.cost}</div>
        <div class="bar-track"><i style="width:${(100 * c.closes) / before}%"></i></div>
        ${c.yaml_hint ? `<pre>${esc(c.yaml_hint)}</pre>` : ''}</div>`)
      .join('') +
    `<h3 class="sub">Where the paths run, live from Relate</h3><div id="cands" class="hint">Asking Relate</div>
     <h3 class="sub">The naive fix</h3><p class="hint">Taking the sending tool away from every agent at the end of a leak path needs ${plural(naive, 'change')}, against ${fix.changes.length} for the cut above</p>`;
  renderCandidates();
}

async function renderCandidates() {
  const el = $('#cands');
  if (!el) return;
  const rows = state.paths.length ? await db.edgeLoad() : [];
  const cut = state.flows.filter((f) => f.cut);
  if (!rows.length && !cut.length) {
    el.textContent = 'No flow carries a leak path now';
    return;
  }
  el.className = '';
  el.innerHTML =
    rows.map((r) => `<div class="cand"><div><code>${esc(r.flow)}</code><div class="m">${plural(r.paths_through, 'path')} · cost ${r.cut_cost}</div></div>
      <button class="button small" data-cut="${esc(r.flow)}"><i data-lucide="scissors"></i>Cut</button></div>`).join('') +
    cut.map((f) => `<div class="cand"><div><code>${esc(f.id)}</code><div class="m">cut in this tab</div></div>
      <button class="button small" data-uncut="${esc(f.id)}"><i data-lucide="undo-2"></i>Restore</button></div>`).join('');
  icons();
  el.querySelectorAll('[data-cut]').forEach((b) => b.addEventListener('click', () => cutFlows([b.dataset.cut])));
  el.querySelectorAll('[data-uncut]').forEach((b) => b.addEventListener('click', () => restoreFlow(b.dataset.uncut)));
}

const cutFlows = exclusive(async (ids) => {
  map.cut(ids);
  await db.setCut(ids, true);
  state.selected = null;
  await refresh({ crossfade: true, graphChanged: false });
});

const restoreFlow = exclusive(async (id) => {
  await db.setCut([id], false);
  await refresh({ crossfade: true, graphChanged: false });
});

async function renderAgents() {
  const el = $('#tab-agents');
  const tools = await db.agentTools();
  const agents = state.nodes.filter((n) => n.kind === 'Agent');
  el.innerHTML =
    `<p class="hint">What each agent can do on its own. A per-agent check looks only at this</p>` +
    agents
      .map((a) => `<div class="agent"><div class="name">${ticks(a)}${esc(a.id)}${a.trifecta ? '<span class="flag">holds all three</span>' : ''}</div>
        <div class="role">${esc(a.role || '')}</div>
        <ul>${tools.filter((t) => t.agent === a.id).map((t) => {
          const by = ['untrusted', 'private', 'external'].filter((c) => t[c]).map((c) => `${c}: ${t[`${c}_by`]}`).join(' · ');
          return `<li>${ticks(t)}${esc(t.tool)}<span class="by">${esc(by)}</span></li>`;
        }).join('')}</ul></div>`)
      .join('');
}

// -- cypher console -------------------------------------------------------------------
const EXAMPLES = [
  ['Leak paths', null, 'leak_paths'],
  ['Relay paths', null, 'relay_paths'],
  ['Edge load', null, 'edge_load'],
  ['Agents', 'MATCH (a:Agent)\nRETURN a.id AS agent, a.untrusted AS untrusted, a.private AS private,\n       a.external AS external, a.trifecta AS holds_all_three\nORDER BY a.ord'],
  ['Label provenance', "MATCH (t:Tool)-[h:HAS_CAPABILITY {final: true}]->(c:Capability)\nWHERE EXISTS { MATCH (:Agent)-[:CAN_CALL]->(t) }\nRETURN t.id AS tool, c.name AS capability, h.labeled_by AS by,\n       h.confidence AS confidence, h.evidence AS evidence\nORDER BY tool, capability"],
  ['Shared memory', 'MATCH (w:Agent)-[:WRITES]->(m:Memory)<-[:READS]-(r:Agent)\nWHERE w <> r\nRETURN m.id AS memory, w.id AS writer, collect(r.id) AS readers'],
  ['What-if: analyst sends out', null, 'whatif_gain_external', { agent: 'analyst' }],
];

function setupCypher() {
  const chips = $('#cypher-examples');
  chips.innerHTML = EXAMPLES.map((e, i) => `<button data-i="${i}">${esc(e[0])}</button>`).join('');
  chips.querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
    const [, text, file, params] = EXAMPLES[Number(b.dataset.i)];
    $('#cypher-input').value = text ?? (await db.cypher(file));
    $('#cypher-input').dataset.params = params ? JSON.stringify(params) : '';
    runCypher();
  }));
  $('#cypher-run').addEventListener('click', runCypher);
  $('#cypher-input').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') runCypher();
  });
  db.cypher('leak_paths').then((t) => ($('#cypher-input').value = t));
}

async function runCypher() {
  const text = $('#cypher-input').value;
  const params = $('#cypher-input').dataset.params ? JSON.parse($('#cypher-input').dataset.params) : undefined;
  const out = $('#cypher-out');
  try {
    const t0 = performance.now();
    const rows = await db.run(text.replace(/^\s*\/\/.*$/gm, '').trim().replace(/;\s*$/, ''), params);
    $('#cypher-meta').textContent = `${plural(rows.length, 'row')} · ${(performance.now() - t0).toFixed(1)} ms in Relate`;
    if (!rows.length) {
      out.innerHTML = '<p class="hint">No rows</p>';
      return;
    }
    const cols = Object.keys(rows[0]);
    const cell = (v) => esc(typeof v === 'object' ? JSON.stringify(v) : v);
    out.innerHTML = `<table><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${rows.slice(0, 200).map((r) => `<tr>${cols.map((c) => `<td>${cell(r[c])}</td>`).join('')}</tr>`).join('')}</table>`;
  } catch (e) {
    out.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    $('#cypher-meta').textContent = '';
  }
}

// -- actions -----------------------------------------------------------------------
function setupButtons() {
  $('#btn-inject').addEventListener('click', () => {
    const paths = state.selected != null ? [state.paths[state.selected]] : state.paths;
    if (!paths.length) {
      notice('Nothing to inject into: no leak paths', 'check');
      return;
    }
    map.inject(paths);
    notice(paths.length === 1 ? 'An injected instruction runs down the selected path' : `An injected instruction enters at each untrusted source and runs down <b>${plural(Math.min(paths.length, 40), 'path')}</b>`, 'play');
  });
  $('#btn-fix').addEventListener('click', applyFix);
  $('#btn-reset').addEventListener('click', () => openSystem(state.snapshot.scenario.name));
  $('#btn-add').addEventListener('click', openAdd);
  $('#add-confirm').addEventListener('click', (e) => { e.preventDefault(); confirmAdd(); });
  $('#add-server').addEventListener('change', renderAddTools);
  $('#system-select').addEventListener('change', (e) => openSystem(e.target.value));
}

const applyFix = exclusive(async () => {
  const fix = state.snapshot.analysis.fix;
  if (!fix.changes.length) {
    notice('This system has nothing to fix', 'check');
    return;
  }
  const ids = fix.changes.flatMap((c) => c.flows);
  const before = state.paths.length;
  map.cut(ids);
  await db.setCut(ids, true);
  state.fixed = true;
  state.selected = null;
  await refresh({ crossfade: true, graphChanged: false });
  notice(`${esc(fix.changes.map((c) => c.remedy).join('; '))}. Relate reran the leak queries: <b>${before} → ${state.paths.length}</b>`, 'wrench');
});

function openAdd() {
  const servers = Object.keys(state.catalog).sort();
  $('#add-server').innerHTML = servers.map((s) => `<option>${esc(s)}</option>`).join('');
  $('#add-server').value = servers.includes('github') ? 'github' : servers[0];
  const agents = state.nodes.filter((n) => n.kind === 'Agent');
  $('#add-agent').innerHTML = agents.map((a) => `<option>${esc(a.id)}</option>`).join('');
  $('#add-agent').value = agents.find((a) => a.private)?.id ?? agents[0]?.id;
  renderAddTools();
  $('#add-dialog').showModal();
}

function renderAddTools() {
  const tools = state.catalog[$('#add-server').value] ?? [];
  $('#add-tools').innerHTML = tools.map((t) => `<li>${ticks(t)}${esc(t.name)}</li>`).join('');
}

const confirmAdd = exclusive(async () => {
  const server = $('#add-server').value;
  const agent = $('#add-agent').value;
  const tools = state.catalog[server] ?? [];
  $('#add-dialog').close();
  const before = state.paths.length;
  const oldKeys = new Set(state.paths.map((p) => p.flows.join('|')));
  await db.addServer(server, tools.map((t) => ({ ...t, id: `${server}.${t.name}` })), agent, state.snapshot.costs);
  state.fixed = false;
  state.selected = null;
  const paths = await db.leakPaths();
  const fresh = new Set(paths.map((p) => p.flows.join('|')).filter((k) => !oldKeys.has(k)));
  await refresh({ reveal: fresh });
  const delta = state.paths.length - before;
  notice(`Gave <b>${esc(agent)}</b> ${plural(tools.length, 'tool')} from ${esc(server)}: ${delta > 0 ? `<b>${plural(delta, 'new leak path')}</b>` : delta < 0 ? `${-delta} fewer` : 'no new leak paths'}, ${before} → ${state.paths.length}. Relate derived the flows again in this tab`, delta > 0 ? 'triangle-alert' : 'check');
});

// -- map pointer ----------------------------------------------------------------------
function onPick(hit) {
  if (!hit) return;
  if (hit.type === 'path') {
    const i = state.paths.indexOf(hit.path);
    if (i >= 0) select(i, { scroll: true });
  } else if (hit.type === 'node') {
    const i = state.paths.findIndex((p) => p.nodes.includes(hit.node.id));
    if (i >= 0) select(i, { scroll: true });
  }
}

function onHover(hit) {
  const tip = $('#tip');
  if (!hit) {
    tip.hidden = true;
    return;
  }
  if (hit.type === 'path') {
    const p = hit.path;
    tip.innerHTML = `<div class="t">${esc(short(p.source))} → ${esc(short(p.sink))}</div>
      <div class="m">${plural(p.hops, 'hop')} · ${p.trifecta_agents.length ? 'single-agent' : 'cross-agent'}${p.relay ? ' · relay' : ''}</div>`;
  } else {
    const n = hit.node;
    const on = state.paths.filter((p) => p.nodes.includes(n.id)).length;
    const what = { Agent: n.role || 'Agent', Source: 'Untrusted input', Sink: 'Sends data out', DataStore: 'Private data', Memory: 'Shared memory' }[n.kind];
    tip.innerHTML = `<div class="t">${esc(short(n.tool ?? n.name ?? n.id))}</div><div class="m">${esc(what)} · on ${plural(on, 'leak path')}</div>`;
  }
  tip.style.left = `${hit.x}px`;
  tip.style.top = `${hit.y}px`;
  tip.hidden = false;
}

// -- misc ----------------------------------------------------------------------------
function setupTabs() {
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
}

function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x.dataset.tab === name));
  document.querySelectorAll('.tab-body').forEach((x) => (x.hidden = x.id !== `tab-${name}`));
  if (name === 'fix') renderCandidates();
}

let noticeTimer;
function notice(html, icon = 'check') {
  const el = $('#notice');
  clearTimeout(noticeTimer);
  const i = document.createElement('i');
  i.setAttribute('data-lucide', icon);
  el.querySelector('svg, i')?.replaceWith(i);
  $('#notice-text').innerHTML = html;
  el.hidden = false;
  icons();
  noticeTimer = setTimeout(hideNotice, 12000);
}
function hideNotice() {
  $('#notice').hidden = true;
}

boot();
