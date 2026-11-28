import '@fontsource-variable/inter';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import './style.css';
import * as db from './db.js';
import { PrismScene } from './scene.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const short = (id) => String(id).replace(/^(src|sink|data):/, '');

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
  shown: 0,
};

const scene = new PrismScene($('#stage'), { onPick });
if (import.meta.env.DEV) window.__prism = { scene, state, db };

// -- boot --------------------------------------------------------------------
async function boot() {
  try {
    const { version } = await db.init();
    state.version = version;
  } catch (e) {
    $('#count-sub').textContent = `Relate WASM failed to start: ${e.message}`;
    return;
  }
  const [index, catalog] = await Promise.all([
    fetch('./data/index.json').then((r) => r.json()),
    fetch('./data/catalog.json').then((r) => r.json()).catch(() => ({})),
  ]);
  state.index = index;
  state.catalog = catalog;
  const sel = $('#scenario');
  sel.innerHTML = index.map((s) => `<option value="${esc(s.name)}">${esc(s.name)} · ${s.leak_paths}</option>`).join('');
  const wanted = decodeURIComponent(location.hash.slice(1)) || 'support-desk';
  sel.value = index.some((s) => s.name === wanted) ? wanted : index[0].name;
  sel.addEventListener('change', () => openScenario(sel.value));
  setupTabs();
  setupCypher();
  setupButtons();
  await openScenario(sel.value);
}

const openScenario = exclusive(async (name) => {
  setBusy(true);
  location.hash = name;
  const entry = state.index.find((s) => s.name === name);
  $('#count-sub').textContent = 'Loading the graph into Relate…';
  const snap = await fetch(`./${entry.file}`).then((r) => r.json());
  state.snapshot = snap;
  state.fixed = false;
  state.selected = null;
  const t0 = performance.now();
  await db.load(snap);
  const loadMs = performance.now() - t0;
  await refresh({ animate: false });
  $('#scenario-desc').textContent = snap.scenario.description || '';
  const cli = snap.analysis.leak_paths.length;
  const same = sameRoutes(state.paths, snap.analysis.leak_paths);
  $('#engine').innerHTML =
    `Relate ${esc(state.version)} (WASM) in this tab · ${snap.graph.nodes.length} nodes, ${snap.graph.rels.length} rels loaded in ${loadMs.toFixed(0)} ms · ` +
    `leak query ${same ? `matches the CLI (${cli})` : `differs from the CLI (${cli})`}`;
  toast('');
  setBusy(false);
});

function sameRoutes(a, b) {
  const k = (p) => p.flows.join('|');
  const sa = new Set(a.map(k));
  return a.length === b.length && b.every((p) => sa.has(k(p)));
}

// Serialise everything that touches the store, so two clicks never interleave.
let queue = Promise.resolve();
function exclusive(fn) {
  return (...args) => {
    const run = queue.then(() => fn(...args));
    queue = run.catch((e) => toast(`Error: ${e.message}`));
    return run;
  };
}
function setBusy(b) {
  document.querySelectorAll('.actions button, #scenario').forEach((x) => (x.disabled = b));
}

// Re-run Prism's queries in Relate and redraw.
async function refresh({ animate = true, fadeIn = new Set(), rebuild = true } = {}) {
  const [nodes, flows, paths, gated] = await Promise.all([db.graphNodes(), db.graphFlows(), db.leakPaths(), db.gatedPaths()]);
  state.nodes = nodes;
  state.flows = flows;
  state.paths = paths;
  state.gated = gated;
  if (rebuild) scene.setGraph(nodes, flows, { fadeIn });
  scene.setLeaks(paths, flows);
  updateCounter(paths.length, animate);
  const agents = nodes.filter((n) => n.kind === 'Agent');
  const flagged = agents.filter((a) => a.trifecta).map((a) => a.id);
  const cross = paths.filter((p) => !p.trifecta_agents.length).length;
  $('#count-sub').innerHTML =
    `<b>${cross}</b> cross-agent · per-agent check flags <b>${flagged.length}</b> of ${agents.length} agents` +
    (gated.length ? ` · ${gated.length} held by a human gate` : '');
  renderPaths();
  renderFix();
  renderAgents();
}

function updateCounter(n, animate) {
  const el = $('#count');
  $('.count').classList.toggle('safe', n === 0);
  $('#count-label').textContent = n === 1 ? 'Leak Path' : 'Leak Paths';
  const from = state.shown;
  state.shown = n;
  if (!animate || from === n) {
    el.textContent = n;
    return;
  }
  const t0 = performance.now();
  const dur = 1300;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    el.textContent = Math.round(from + (n - from) * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// -- panels ----------------------------------------------------------------
function routeHtml(p) {
  const priv = new Set(p.private_agents);
  return p.nodes
    .map((id) => {
      const cls = id.startsWith('src:') ? 'src' : id.startsWith('sink:') ? 'sink' : priv.has(id) ? 'priv' : '';
      return `<span class="n ${cls}">${esc(short(id))}</span>`;
    })
    .join('<span class="sep">→</span>');
}

const HOPS = '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2.2"/><circle cx="19" cy="12" r="2.2"/><path d="M7.2 12h9.6"/></svg>';

function renderPaths() {
  const el = $('#tab-paths');
  if (!state.paths.length) {
    el.innerHTML = `<div class="verdict">No leak paths. Every route from untrusted input past private data to an outside channel is cut or gated.</div>` +
      (state.gated.length ? `<p class="hint">${state.gated.length} route(s) rely on a human approval gate.</p>` : '');
    return;
  }
  el.innerHTML =
    `<p class="hint">Each path runs from untrusted input (red) through an agent holding private data (blue) to an outside channel. Click one to trace it.</p>` +
    state.paths
      .map((p, i) => `<div class="path ${state.selected === i ? 'on' : ''}" data-i="${i}">
        <div class="head"><span class="num">#${i + 1}</span><span>${HOPS}${p.hops} hops · ${p.agents.length} agent${p.agents.length === 1 ? '' : 's'}</span>${p.relay ? '<span class="tag" title="passes some node twice, e.g. back through a supervisor or shared memory">relay</span>' : ''}<span class="tag ${p.trifecta_agents.length ? 'single' : ''}">${p.trifecta_agents.length ? 'single-agent' : 'cross-agent'}</span></div>
        <div class="route">${routeHtml(p)}</div>
        ${state.selected === i ? '<div class="explain" id="explain">Asking Relate…</div>' : ''}
      </div>`)
      .join('');
  el.querySelectorAll('.path').forEach((d) => d.addEventListener('click', () => selectPath(Number(d.dataset.i))));
  if (state.selected != null) explainSelected();
}

async function selectPath(i) {
  if (state.selected === i) {
    state.selected = null;
    scene.highlightPath(null);
  } else {
    state.selected = i;
    scene.highlightPath(state.paths[i]);
  }
  renderPaths();
}

async function explainSelected() {
  const p = state.paths[state.selected];
  const steps = await db.explainPath(p.flows);
  const priv = {};
  for (const a of p.private_agents) priv[a] = await db.explainPrivate(a);
  const prov = (labels, cap) => {
    const l = (labels || []).filter((x) => x && (x.capability ?? cap) === cap).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0];
    return l ? `<span class="prov">${esc(cap)} · labelled by ${esc(l.labeled_by)} (${Number(l.confidence).toFixed(2)}): ${esc(l.evidence)}</span>` : '';
  };
  const out = [];
  for (const s of steps) {
    if (s.kind === 'ingest' || s.kind === 'seed') out.push(`<div class="step r">Untrusted content enters through <code>${esc(s.tool)}</code> and reaches <b>${esc(s.to)}</b>.${prov(s.labels, 'untrusted')}</div>`);
    else if (s.kind === 'handoff') out.push(`<div class="step"><b>${esc(s.from)}</b> hands its output to <b>${esc(s.to)}</b>, with no approval gate.</div>`);
    else if (s.kind === 'mem_write') out.push(`<div class="step"><b>${esc(s.from)}</b> writes it into shared memory <b>${esc(s.to)}</b>.</div>`);
    else if (s.kind === 'mem_read') out.push(`<div class="step"><b>${esc(s.to)}</b> reads <b>${esc(s.from)}</b>, so the content reaches it.</div>`);
    else if (s.kind === 'send') out.push(`<div class="step g"><b>${esc(s.from)}</b> can send data out through <code>${esc(s.tool)}</code>.${prov(s.labels, 'external')}</div>`);
    if (['ingest', 'seed', 'handoff', 'mem_read'].includes(s.kind) && priv[s.to]?.length) {
      const tools = priv[s.to].map((x) => `<code>${esc(x.tool)}</code>`).join(', ');
      const labels = priv[s.to].flatMap((x) => x.labels.map((l) => ({ ...l, capability: 'private' })));
      out.push(`<div class="step b"><b>${esc(s.to)}</b> can read private data through ${tools}.${prov(labels, 'private')}</div>`);
    }
  }
  const cross = !p.trifecta_agents.length;
  out.push(`<p>${cross ? `No single agent on this path holds all three. The chain does, so a per-agent check passes it.` : `<b>${esc(p.trifecta_agents.join(', '))}</b> holds all three on its own; a per-agent check finds this one too.`}</p>`);
  const q = await db.cypher('leak_paths');
  out.push(`<details><summary>The Cypher behind it</summary><pre>${esc(q)}</pre><pre>${esc(await db.cypher('explain_path'))}</pre></details>`);
  const el = $('#explain');
  if (el) el.innerHTML = out.join('');
}

function renderFix() {
  const el = $('#tab-fix');
  const fix = state.snapshot.analysis.fix;
  const before = state.snapshot.analysis.leak_paths.length;
  if (!before) {
    el.innerHTML = `<div class="verdict">Nothing to fix: the CLI found no leak paths in this system.</div>`;
    return;
  }
  const verdict = state.fixed
    ? `<div class="verdict">Applied in this tab. Relate reran the leak query: <b>${before} → ${state.paths.length}</b>.</div>`
    : `<div class="verdict bad">${fix.changes.length} change(s), total cost ${fix.cost}, close all ${before} (${fix.method} minimum cut, computed by <code>prism fix</code>).</div>`;
  el.innerHTML =
    verdict +
    fix.changes
      .map((c) => `<div class="change"><div class="what">${esc(c.remedy)}</div>
        <div class="why">closes ${c.closes} of ${before} · cost ${c.cost}</div>
        <div class="bar"><i style="width:${(100 * c.closes) / before}%"></i></div>
        ${c.yaml_hint ? `<pre>${esc(c.yaml_hint)}</pre>` : ''}</div>`)
      .join('') +
    `<h3>Where the paths concentrate, live from Relate</h3><p class="hint">edge_load.cypher: leak paths through each FLOW edge right now. Cut one to see the count change.</p><div id="cands">…</div>` +
    `<h3>Naive fix, for comparison</h3><p class="hint">Taking the sending tool away from every agent at the end of a leak path would take ${new Set(state.snapshot.analysis.leak_paths.map((p) => p.flows[p.flows.length - 1])).size} change(s).</p>`;
  renderCandidates();
}

async function renderCandidates() {
  const el = $('#cands');
  if (!el) return;
  const rows = state.paths.length ? await db.edgeLoad() : [];
  const cut = state.flows.filter((f) => f.cut);
  el.innerHTML =
    rows.map((r) => `<div class="cand"><div><code>${esc(r.flow)}</code><div>${r.paths_through} path(s) · cost ${r.cut_cost}</div></div><button data-cut="${esc(r.flow)}">Cut</button></div>`).join('') +
    cut.map((f) => `<div class="cand"><div><code>${esc(f.id)}</code><div>cut in this tab</div></div><button data-uncut="${esc(f.id)}">Restore</button></div>`).join('');
  el.querySelectorAll('[data-cut]').forEach((b) => b.addEventListener('click', () => cutFlows([b.dataset.cut])));
  el.querySelectorAll('[data-uncut]').forEach((b) => b.addEventListener('click', async () => {
    await db.setCut([b.dataset.uncut], false);
    await refresh({ rebuild: false });
  }));
}

const cutFlows = exclusive(async (ids) => {
  scene.shatter(ids);
  await db.setCut(ids, true);
  await refresh({ rebuild: false });
});

async function renderAgents() {
  const el = $('#tab-agents');
  const tools = await db.agentTools();
  const agents = state.nodes.filter((n) => n.kind === 'Agent');
  const pip = (o) => `<span class="pips"><i class="${o.untrusted ? 'r' : ''}"></i><i class="${o.private ? 'b' : ''}"></i><i class="${o.external ? 'g' : ''}"></i></span>`;
  el.innerHTML =
    `<p class="hint">What each agent can do on its own. A per-agent check looks only at this list.</p>` +
    agents
      .map((a) => `<div class="agent"><div class="name">${pip(a)}${esc(a.id)}${a.trifecta ? ' <span class="tag single">holds all three</span>' : ''}</div>
        <div class="role">${esc(a.role || '')}</div>
        <ul>${tools.filter((t) => t.agent === a.id).map((t) => {
          const by = ['untrusted', 'private', 'external'].filter((c) => t[c]).map((c) => `${c[0]}:${t[`${c}_by`]}`).join(' ');
          return `<li>${pip(t)}${esc(t.tool)}<span class="by">${esc(by)}</span></li>`;
        }).join('')}</ul></div>`)
      .join('');
}

// -- cypher console ------------------------------------------------------------
const EXAMPLES = [
  ['Leak paths', null, 'leak_paths'],
  ['Edge load', null, 'edge_load'],
  ['Agents', 'MATCH (a:Agent)\nRETURN a.id AS agent, a.untrusted AS untrusted, a.private AS private,\n       a.external AS external, a.trifecta AS holds_all_three\nORDER BY a.ord'],
  ['Label provenance', "MATCH (t:Tool)-[h:HAS_CAPABILITY {final: true}]->(c:Capability)\nWHERE EXISTS { MATCH (:Agent)-[:CAN_CALL]->(t) }\nRETURN t.id AS tool, c.name AS capability, h.labeled_by AS by,\n       h.confidence AS confidence, h.evidence AS evidence\nORDER BY tool, capability"],
  ['Who reaches a sink?', 'MATCH p = ACYCLIC (a:Agent)-[:FLOW]->{1,6}(x:Sink)\nRETURN a.id AS agent, collect(DISTINCT x.tool) AS can_reach\nORDER BY agent'],
  ['Shared memory', 'MATCH (w:Agent)-[:WRITES]->(m:Memory)<-[:READS]-(r:Agent)\nWHERE w <> r\nRETURN m.id AS memory, w.id AS writer, collect(r.id) AS readers'],
  ['What-if: give analyst a sink', null, 'whatif_gain_external', { agent: 'analyst' }],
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
    $('#cypher-meta').textContent = `${rows.length} row(s) · ${(performance.now() - t0).toFixed(1)} ms in Relate WASM`;
    if (!rows.length) { out.innerHTML = '<p class="hint">(no rows)</p>'; return; }
    const cols = Object.keys(rows[0]);
    const cell = (v) => esc(typeof v === 'object' ? JSON.stringify(v) : v);
    out.innerHTML = `<table><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${rows.slice(0, 200).map((r) => `<tr>${cols.map((c) => `<td>${cell(r[c])}</td>`).join('')}</tr>`).join('')}</table>`;
  } catch (e) {
    out.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    $('#cypher-meta').textContent = '';
  }
}

// -- buttons -----------------------------------------------------------------
function setupButtons() {
  $('#btn-inject').addEventListener('click', () => {
    const paths = state.selected != null ? [state.paths[state.selected]] : state.paths.slice(0, 40);
    if (!paths.length) { toast('Nothing to inject into: no leak paths.'); return; }
    scene.inject(paths);
    toast(paths.length === 1 ? 'One injected instruction, carried along this path.' : `An injected instruction enters at each untrusted source and runs down ${paths.length} leak paths.`);
  });
  $('#btn-fix').addEventListener('click', applyFix);
  $('#btn-reset').addEventListener('click', () => openScenario(state.snapshot.scenario.name));
  $('#btn-add').addEventListener('click', openAdd);
  $('#add-confirm').addEventListener('click', (e) => { e.preventDefault(); confirmAdd(); });
  $('#add-server').addEventListener('change', renderAddTools);
}

const applyFix = exclusive(async () => {
  const fix = state.snapshot.analysis.fix;
  if (!fix.changes.length) { toast('This system has nothing to fix.'); return; }
  const ids = fix.changes.flatMap((c) => c.flows);
  const before = state.paths.length;
  scene.shatter(ids);
  await db.setCut(ids, true);
  state.fixed = true;
  state.selected = null;
  scene.highlightPath(null);
  await refresh({ rebuild: false });
  toast(`${fix.changes.map((c) => c.remedy).join('; ')}. Relate reran the leak query: ${before} → ${state.paths.length}.`);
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
  $('#add-tools').innerHTML = tools.map((t) => `<li><span class="pips"><i class="${t.untrusted ? 'r' : ''}"></i><i class="${t.private ? 'b' : ''}"></i><i class="${t.external ? 'g' : ''}"></i></span>${esc(t.name)}</li>`).join('');
}

const confirmAdd = exclusive(async () => {
  const server = $('#add-server').value;
  const agent = $('#add-agent').value;
  const tools = state.catalog[server] ?? [];
  $('#add-dialog').close();
  const before = state.paths.length;
  const oldNodes = new Set(state.nodes.map((n) => n.id));
  const key = server;
  await db.addServer(key, tools.map((t) => ({ ...t, id: `${key}.${t.name}` })), agent, state.snapshot.costs);
  state.fixed = false;
  const nodes = await db.graphNodes();
  const fadeIn = new Set(nodes.filter((n) => !oldNodes.has(n.id)).map((n) => n.id));
  await refresh({ fadeIn });
  const delta = state.paths.length - before;
  toast(`Gave ${agent} ${tools.length} tool(s) from ${server}: ${delta > 0 ? `${delta} new leak path(s)` : delta < 0 ? `${-delta} fewer` : 'no new leak paths'} (${before} → ${state.paths.length}). Relate derived the flows again in this tab.`);
  const fresh = state.paths.filter((p) => p.nodes.some((n) => fadeIn.has(n)));
  if (fresh.length) setTimeout(() => scene.inject(fresh.slice(0, 20), { stagger: 0.25 }), 900);
});

// -- misc --------------------------------------------------------------------
function setupTabs() {
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.tab-body').forEach((x) => (x.hidden = x.id !== `tab-${b.dataset.tab}`));
    if (b.dataset.tab === 'fix') renderCandidates();
  }));
}

function onPick(hit) {
  if (!hit) return;
  if (hit.kind === 'flow') {
    const i = state.paths.findIndex((p) => p.flows.includes(hit.id));
    if (i >= 0) {
      document.querySelector('.tabs button[data-tab="paths"]').click();
      selectPath(i);
      requestAnimationFrame(() => document.querySelector(`.path[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' }));
    } else toast(`${hit.id}: not on any leak path.`);
  } else if (hit.kind === 'node') {
    const i = state.paths.findIndex((p) => p.nodes.includes(hit.id));
    const n = state.nodes.find((x) => x.id === hit.id);
    toast(`${short(hit.id)}${n?.role ? ` (${n.role})` : ''}: on ${state.paths.filter((p) => p.nodes.includes(hit.id)).length} leak path(s).`);
    if (i >= 0) selectPath(i);
  }
}

let toastTimer;
function toast(text) {
  const el = $('#toast');
  clearTimeout(toastTimer);
  if (!text) { el.hidden = true; return; }
  // Numbers and arrows stand out; everything else stays plain text.
  $('#toast-text').innerHTML = esc(text).replace(/(\d+ → \d+|\d+ new leak path\(s\)|Relate)/g, '<b>$1</b>');
  el.hidden = false;
  toastTimer = setTimeout(() => (el.hidden = true), 10000);
}

boot();
