// The Prism view, isometric: every agent, tool and memory stands on a layered
// pedestal on the floor; data flows are glass pipes with light inside. The
// light adds the colour of each capability it picks up along a leak path (red
// untrusted, blue private, green external); with all three it turns white.
// A crystal is white only if that one agent holds all three itself.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { layout } from './layout.js';

export const R = 1; // untrusted
export const B = 2; // private
export const G = 4; // external
export const PALETTE = {
  0: new THREE.Color('#8f9bd6'),
  1: new THREE.Color('#ff2a4a'),
  2: new THREE.Color('#3a6dff'),
  3: new THREE.Color('#c23cff'),
  4: new THREE.Color('#22e38a'),
  5: new THREE.Color('#ffb52e'),
  6: new THREE.Color('#22d8ff'),
  7: new THREE.Color('#ffffff'),
};
const GATE = new THREE.Color('#f2b84b');
const PIPE_Y = 0.32;

// Pedestal tiers [width, height] per kind, bottom first.
const TIERS = {
  Agent: [[3.4, 0.42], [2.7, 0.34], [2.0, 0.28]],
  Memory: [[3.0, 0.4], [2.3, 0.32]],
  Source: [[1.9, 0.32], [1.4, 0.26]],
  DataStore: [[1.9, 0.32], [1.4, 0.26]],
  Sink: [[1.9, 0.32], [1.4, 0.26]],
};

export function nodeBits(n) {
  if (n.kind === 'Source') return R;
  if (n.kind === 'DataStore') return B;
  if (n.kind === 'Sink') return G;
  if (n.kind === 'Agent') return (n.untrusted ? R : 0) | (n.private ? B : 0) | (n.external ? G : 0);
  return 0;
}

// What a node adds to light passing through it on a path.
function adds(n) {
  if (!n) return 0;
  if (n.kind === 'Source') return R;
  if (n.kind === 'Sink') return G;
  if (n.kind === 'Agent' && n.private) return B;
  return 0;
}

const coreVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const coreFragment = /* glsl */ `
  uniform vec3 c0; uniform vec3 c1; uniform float time; uniform float intensity;
  uniform float flow; uniform float opacity; uniform float phase;
  varying vec2 vUv;
  void main() {
    vec3 col = mix(c0, c1, smoothstep(0.05, 0.95, vUv.x));
    float bands = 0.55 + 0.45 * sin(vUv.x * 30.0 - time * 3.0 + phase);
    gl_FragColor = vec4(col * intensity * mix(1.0, bands, flow), opacity);
  }`;
// Glass pipe: clear in the middle, coloured at the rim (Fresnel).
const shellVertex = /* glsl */ `
  varying vec3 vN; varying vec3 vV;
  void main() {
    vN = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }`;
const shellFragment = /* glsl */ `
  uniform vec3 rim; uniform float opacity;
  varying vec3 vN; varying vec3 vV;
  void main() {
    float f = pow(clamp(1.0 - abs(dot(normalize(vN), normalize(vV))), 0.0, 1.0), 2.2);
    vec3 col = mix(vec3(0.05, 0.07, 0.17), rim, f);
    gl_FragColor = vec4(col, (0.16 + 0.6 * f) * opacity);
  }`;

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// Circuit traces for the pedestal tops.
function circuitTexture() {
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  return canvasTexture(256, 256, (g, w, h) => {
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.fillStyle = 'rgba(255,255,255,0.95)';
    g.lineWidth = 2;
    g.strokeRect(10, 10, w - 20, h - 20);
    g.lineWidth = 1.6;
    for (let i = 0; i < 26; i++) {
      let x = 20 + Math.floor(rnd() * 11) * 20;
      let y = 20 + Math.floor(rnd() * 11) * 20;
      g.beginPath();
      g.moveTo(x, y);
      for (let k = 0; k < 4; k++) {
        if (rnd() > 0.5) x = Math.min(w - 20, Math.max(20, x + (rnd() > 0.5 ? 1 : -1) * 20 * (1 + Math.floor(rnd() * 3))));
        else y = Math.min(h - 20, Math.max(20, y + (rnd() > 0.5 ? 1 : -1) * 20 * (1 + Math.floor(rnd() * 3))));
        g.lineTo(x, y);
      }
      g.stroke();
      g.fillRect(x - 3, y - 3, 6, 6);
    }
    g.strokeRect(w / 2 - 34, h / 2 - 34, 68, 68);
  });
}

// A small holographic data card.
function holoTexture() {
  return canvasTexture(200, 260, (g, w, h) => {
    g.strokeStyle = 'rgba(255,255,255,0.9)';
    g.fillStyle = 'rgba(255,255,255,0.10)';
    g.lineWidth = 3;
    g.beginPath();
    g.roundRect(6, 6, w - 12, h - 12, 14);
    g.fill();
    g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.fillRect(22, 24, 90, 10);
    g.fillStyle = 'rgba(255,255,255,0.5)';
    [60, 80, 100, 120].forEach((y, i) => g.fillRect(22, y, [150, 120, 140, 96][i], 6));
    [38, 64, 50, 82, 58, 90, 70].forEach((v, i) => g.fillRect(24 + i * 22, 230 - v, 12, v));
  });
}

export class PrismScene {
  constructor(container, { onPick } = {}) {
    this.container = container;
    this.onPick = onPick;
    this.nodes = new Map();
    this.beams = new Map();
    this.effects = [];
    this.highlight = null;
    this.clock = new THREE.Clock();

    const w = container.clientWidth;
    const h = container.clientHeight;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    container.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.setSize(w, h);
    Object.assign(this.labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
    container.appendChild(this.labels.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#05060b');
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    this.camera = new THREE.PerspectiveCamera(34, w / h, 0.1, 500);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 10;
    this.controls.maxDistance = 140;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    // A slow sway rather than a full orbit; it pauses while someone drags the view.
    this.sway = { on: true, base: 0, resumeAt: 0 };
    this.controls.addEventListener('start', () => { this.sway.on = false; });
    this.controls.addEventListener('end', () => { this.sway.resumeAt = this.clock.elapsedTime + 6; });

    this.scene.add(new THREE.AmbientLight('#9aa6ff', 0.35));
    const key = new THREE.DirectionalLight('#ffffff', 1.5);
    key.position.set(10, 22, 14);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight('#4a6dff', 0.9);
    fill.position.set(-20, 8, 6);
    this.scene.add(fill);
    const rim = new THREE.DirectionalLight('#8a5cff', 1.0);
    rim.position.set(0, 10, -30);
    this.scene.add(rim);

    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.glow = canvasTexture(128, 128, (g) => {
      const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      grd.addColorStop(0, 'rgba(255,255,255,1)');
      grd.addColorStop(0.3, 'rgba(255,255,255,0.4)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, 128, 128);
    });
    this.circuit = circuitTexture();
    this.holo = holoTexture();

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // Kept low on purpose: a soft edge on the light, not a haze over the scene.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.34, 0.35, 0.55);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.renderer.domElement.addEventListener('pointerdown', (e) => (this.down = [e.clientX, e.clientY]));
    this.renderer.domElement.addEventListener('pointerup', (e) => this.pick(e));
    window.addEventListener('resize', () => this.resize());
    this.renderer.setAnimationLoop(() => this.tick());
  }

  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.composer.setSize(w, h);
    if (this.box) {
      const off = this.camera.position.clone().sub(this.controls.target);
      this.fit(Math.atan2(off.x, off.z));
    }
  }

  // -- building ---------------------------------------------------------------
  clear() {
    for (const n of this.nodes.values()) {
      n.div.remove(); // CSS2D labels live in the DOM, not in the scene graph
      n.group.traverse((o) => o.geometry?.dispose?.());
      this.world.remove(n.group);
    }
    for (const b of this.beams.values()) {
      b.group.traverse((o) => o.geometry?.dispose?.());
      this.world.remove(b.group);
    }
    this.nodes.clear();
    this.beams.clear();
  }

  pedestal(n) {
    const bits = nodeBits(n);
    const tint = n.kind === 'Memory' ? new THREE.Color('#5a6aa8') : PALETTE[bits].clone(); // memory: muted slate, never white
    const group = new THREE.Group();
    const mats = [];
    const track = (m, base = 1) => { m.transparent = true; m.opacity = base; m.userData.base = base; mats.push(m); return m; };

    const metal = track(new THREE.MeshStandardMaterial({ color: '#141a35', metalness: 0.65, roughness: 0.32, envMapIntensity: 0.55 }));
    const rimMat = track(new THREE.MeshBasicMaterial({ color: tint.clone().multiplyScalar(0.62) }));
    const traceMat = track(new THREE.MeshBasicMaterial({ map: this.circuit, color: tint.clone().multiplyScalar(0.55), blending: THREE.AdditiveBlending, depthWrite: false }));

    let y = 0;
    let topW = 1;
    for (const [w, h] of TIERS[n.kind]) {
      const tier = new THREE.Mesh(new RoundedBoxGeometry(w, h, w, 3, Math.min(0.12, h / 3)), metal);
      tier.position.y = y + h / 2;
      tier.userData = { kind: 'node', id: n.id };
      group.add(tier);
      // A glowing strip around the top edge of each tier (a square torus).
      const strip = new THREE.Mesh(new THREE.TorusGeometry((w * 0.97) / Math.SQRT2, 0.028, 4, 4), rimMat);
      strip.rotation.set(-Math.PI / 2, 0, Math.PI / 4);
      strip.position.y = y + h - 0.02;
      group.add(strip);
      y += h;
      topW = w;
    }
    const traces = new THREE.Mesh(new THREE.PlaneGeometry(topW * 0.86, topW * 0.86), traceMat);
    traces.rotation.x = -Math.PI / 2;
    traces.position.y = y + 0.006;
    group.add(traces);

    const big = n.kind === 'Agent' || n.kind === 'Memory';
    let ring = null;
    if (big) {
      const r0 = TIERS[n.kind][0][0] * 0.78;
      ring = new THREE.Mesh(
        new THREE.RingGeometry(r0, r0 + 0.07, 96, 1, 0, Math.PI * 1.55),
        track(new THREE.MeshBasicMaterial({ color: tint.clone().multiplyScalar(0.6), side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.04;
      group.add(ring);
    }

    // The crystal (agents), a glass cube (tools) or a glass slab (memory).
    let geo;
    let lift;
    if (n.kind === 'Agent') { geo = new THREE.OctahedronGeometry(0.95, 0); lift = 1.75; }
    else if (n.kind === 'Memory') { geo = new THREE.BoxGeometry(1.7, 0.55, 1.7); lift = 0.62; }
    else { geo = new THREE.BoxGeometry(0.78, 0.78, 0.78); lift = 0.75; }
    // Solid tinted glass, no refraction: a crystal must never pick up the
    // white of a leak pipe behind it and look like it holds all three.
    const glass = track(new THREE.MeshPhysicalMaterial({
      color: tint.clone().multiplyScalar(0.75), metalness: 0.1, roughness: 0.22, clearcoat: 0.35, clearcoatRoughness: 0.2,
      emissive: tint, emissiveIntensity: n.kind === 'Memory' ? 0.05 : 0.22, envMapIntensity: 0.45,
    }), n.kind === 'Memory' ? 0.75 : 0.93);
    const crystal = new THREE.Mesh(geo, glass);
    if (n.kind === 'Agent') crystal.scale.set(0.85, 1.45, 0.85);
    crystal.position.y = y + lift;
    crystal.userData = { kind: 'node', id: n.id };
    group.add(crystal);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), track(new THREE.LineBasicMaterial({ color: tint }), 0.75));
    edges.scale.copy(crystal.scale);
    edges.position.copy(crystal.position);
    group.add(edges);
    const core = new THREE.Mesh(
      n.kind === 'Agent' ? new THREE.OctahedronGeometry(0.3, 0) : new THREE.SphereGeometry(0.13, 14, 10),
      track(new THREE.MeshBasicMaterial({ color: tint.clone().multiplyScalar(0.38) })),
    );
    if (n.kind === 'Agent') core.scale.set(1, 1.45, 1);
    core.position.copy(crystal.position);
    group.add(core);
    // A soft pool of light under the crystal, on the pedestal top.
    const pool = new THREE.Mesh(
      new THREE.CircleGeometry(topW * 0.42, 40),
      track(new THREE.MeshBasicMaterial({ map: this.glow, color: tint.clone().multiplyScalar(0.22), blending: THREE.AdditiveBlending, depthWrite: false })),
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.y = y + 0.012;
    group.add(pool);

    // Holographic card behind the crystal.
    const cardW = big ? 1.3 : 0.9;
    const card = new THREE.Mesh(
      new THREE.PlaneGeometry(cardW, cardW * 1.3),
      track(new THREE.MeshBasicMaterial({ map: this.holo, color: tint.clone().multiplyScalar(0.55), blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }), 0.85),
    );
    card.position.set(-topW * 0.18, y + cardW * 0.65 + 0.15, -topW * 0.36);
    card.rotation.y = 0.35;
    group.add(card);

    let sparks = null;
    if (n.kind === 'Agent' && bits) {
      // One orbiting spark per capability: two capabilities read as two colours.
      sparks = [R, B, G].filter((c) => bits & c).map((c, i, arr) => {
        const s = new THREE.Sprite(track(new THREE.SpriteMaterial({ map: this.glow, color: PALETTE[c].clone().multiplyScalar(0.8), blending: THREE.AdditiveBlending, depthWrite: false })));
        s.scale.setScalar(0.32);
        s.userData.phase = (i / arr.length) * Math.PI * 2;
        group.add(s);
        return s;
      });
    }

    const div = document.createElement('div');
    div.className = `label k-${n.kind.toLowerCase()}`;
    if (n.kind === 'Agent') {
      div.innerHTML = `<span class="name"></span><span class="caps">${[[R, 'r'], [B, 'b'], [G, 'g']].filter(([c]) => bits & c).map(([, k]) => `<i class="${k}"></i>`).join('')}</span>`;
      div.querySelector('.name').textContent = n.id;
    } else {
      div.innerHTML = `<i class="dot"></i><span class="name"></span>`;
      div.querySelector('.name').textContent = n.kind === 'Memory' ? n.name : (n.tool ?? n.name ?? n.id);
    }
    const label = new CSS2DObject(div);
    label.position.set(0, crystal.position.y + (n.kind === 'Agent' ? 1.9 : 0.85), 0);
    label.center.set(0.5, 1);
    group.add(label);

    return { group, crystal, edges, core, ring, sparks, label, div, mats, radius: TIERS[n.kind][0][0] / 2, crystalY: crystal.position.y };
  }

  setGraph(nodes, flows, { fadeIn = new Set() } = {}) {
    this.clear();
    const pos = layout(nodes, flows);
    this.nodeData = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes) {
      const p = pos.get(n.id) ?? { x: 0, y: 0, z: 0 };
      const c = this.pedestal(n);
      c.group.position.set(p.x, 0, p.z);
      c.group.userData.seed = Math.random() * 10;
      this.world.add(c.group);
      const entry = { data: n, ...c };
      if (fadeIn.has(n.id)) {
        entry.group.scale.setScalar(0.01);
        this.effects.push({ t: 0, dur: 1.4, step: (k) => entry.group.scale.setScalar(Math.max(0.01, easeOutBack(k))) });
      }
      this.nodes.set(n.id, entry);
    }
    // Pipes that share both ends are spread apart sideways.
    const seen = new Map();
    for (const f of flows) {
      const key = [f.src, f.dst].sort().join('|');
      const k = seen.get(key) ?? 0;
      seen.set(key, k + 1);
      this.addBeam(f, k);
    }
    this.frame();
  }

  // A smooth S-curve along the floor from pedestal edge to pedestal edge.
  curveFor(f, a, b, lane = 0) {
    const pa = a.group.position.clone().setY(PIPE_Y);
    const pb = b.group.position.clone().setY(PIPE_Y);
    const d = pb.clone().sub(pa);
    const alongX = f.kind !== 'read_private' && Math.abs(d.x) > 0.8;
    const axis = alongX ? new THREE.Vector3(Math.sign(d.x), 0, 0) : new THREE.Vector3(0, 0, Math.sign(d.z) || 1);
    const p0 = pa.clone().addScaledVector(axis, a.radius * 0.98);
    const p3 = pb.clone().addScaledVector(axis, -b.radius * 0.98);
    const reach = Math.max(1.0, Math.abs(alongX ? p3.x - p0.x : p3.z - p0.z) * 0.5);
    const side = alongX ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const shift = lane ? (lane % 2 ? 1 : -1) * Math.ceil(lane / 2) * 0.55 : 0;
    p0.addScaledVector(side, shift);
    p3.addScaledVector(side, shift);
    const p1 = p0.clone().addScaledVector(axis, reach);
    const p2 = p3.clone().addScaledVector(axis, -reach);
    return new THREE.CubicBezierCurve3(p0, p1, p2, p3);
  }

  addBeam(f, lane = 0) {
    const a = this.nodes.get(f.src);
    const b = this.nodes.get(f.dst);
    if (!a || !b) return;
    const curve = this.curveFor(f, a, b, lane);
    const group = new THREE.Group();
    const shellMat = new THREE.ShaderMaterial({
      vertexShader: shellVertex, fragmentShader: shellFragment, transparent: true, depthWrite: false,
      uniforms: { rim: { value: PALETTE[0].clone() }, opacity: { value: 1 } },
    });
    const shell = new THREE.Mesh(new THREE.TubeGeometry(curve, 72, 0.17, 14, false), shellMat);
    shell.userData = { kind: 'flow', id: f.id };
    group.add(shell);
    const material = new THREE.ShaderMaterial({
      vertexShader: coreVertex, fragmentShader: coreFragment, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: {
        c0: { value: PALETTE[0].clone() }, c1: { value: PALETTE[0].clone() }, time: { value: 0 },
        intensity: { value: 0.3 }, flow: { value: 0 }, opacity: { value: 1 }, phase: { value: (hash(f.id) % 100) / 10 },
      },
    });
    const core = new THREE.Mesh(new THREE.TubeGeometry(curve, 72, 0.05, 8, false), material);
    group.add(core);
    // A ring around the pipe marks a human gate; a fix applied in the tab adds one too.
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.05, 10, 40), new THREE.MeshBasicMaterial({ color: GATE.clone().multiplyScalar(1.2), transparent: true }));
    ring.position.copy(curve.getPoint(0.5));
    ring.lookAt(ring.position.clone().add(curve.getTangent(0.5)));
    ring.visible = !!f.gated;
    group.add(ring);
    this.world.add(group);
    this.beams.set(f.id, { flow: f, group, mesh: shell, shell: shellMat, core, material, curve, ring, radius: -1 });
  }

  // Colour every pipe from the leak paths Relate returned.
  setLeaks(leakPaths, flows) {
    this.leakPaths = leakPaths;
    const onLeak = new Map();
    for (const p of leakPaths) {
      let acc = 0;
      p.nodes.forEach((id, i) => {
        if (i === p.nodes.length - 1) return;
        const startBits = acc | adds(this.nodeData.get(id));
        const endBits = startBits | adds(this.nodeData.get(p.nodes[i + 1]));
        acc = startBits;
        const fid = p.flows[i];
        const cur = onLeak.get(fid) ?? { start: 0, end: 0 };
        onLeak.set(fid, { start: cur.start | startBits, end: cur.end | endBits });
      });
    }
    // Off-path pipes carry the light that reaches them, but never white.
    const reach = new Map();
    for (const n of this.nodeData.values()) reach.set(n.id, adds(n) & (R | B));
    for (let k = 0; k < 8; k++) {
      for (const f of flows) {
        if (f.gated || f.cut) continue;
        reach.set(f.dst, (reach.get(f.dst) ?? 0) | (reach.get(f.src) ?? 0) | (adds(this.nodeData.get(f.dst)) & (R | B)));
      }
    }
    for (const f of flows) {
      const b = this.beams.get(f.id);
      if (!b) continue;
      b.flow = f;
      const u = b.material.uniforms;
      const leak = onLeak.get(f.id);
      b.leak = !!leak;
      if (leak) {
        u.c0.value.copy(PALETTE[leak.start]);
        u.c1.value.copy(PALETTE[leak.end]);
        u.intensity.value = leak.end === 7 ? 1.0 : 0.75;
        u.flow.value = 1;
        b.shell.uniforms.rim.value.copy(PALETTE[leak.end]).multiplyScalar(0.55);
        this.setRadius(b, leak.end === 7 ? 0.075 : 0.06);
      } else {
        const s = (reach.get(f.src) ?? 0) | adds(this.nodeData.get(f.src));
        const start = s === 7 ? 3 : s;
        let end = start | (adds(this.nodeData.get(f.dst)) & (R | B));
        if (f.kind === 'send') end = start | G;
        if (end === 7) end = 3;
        u.c0.value.copy(PALETTE[start]);
        u.c1.value.copy(PALETTE[end]);
        u.intensity.value = f.cut ? 0.1 : f.gated ? 0.18 : 0.28;
        u.flow.value = 0;
        b.shell.uniforms.rim.value.copy(PALETTE[end]).multiplyScalar(0.32);
        this.setRadius(b, 0.035);
      }
      const showRing = !!(f.gated || f.cut);
      if (showRing && !b.ring.visible) {
        b.ring.scale.setScalar(0.01);
        this.effects.push({ t: 0, dur: 0.9, step: (k) => b.ring.scale.setScalar(Math.max(0.01, easeOutBack(k))) });
      }
      b.ring.visible = showRing;
    }
    this.applyHighlight();
  }

  setRadius(b, r) {
    if (Math.abs(b.radius - r) < 1e-4) return;
    b.core.geometry.dispose();
    b.core.geometry = new THREE.TubeGeometry(b.curve, 72, r, 8, false);
    b.radius = r;
  }

  highlightPath(path) {
    this.highlight = path;
    this.applyHighlight();
  }

  applyHighlight() {
    const p = this.highlight;
    const on = p ? new Set(p.flows) : null;
    const nodesOn = p ? new Set(p.nodes) : null;
    for (const [id, b] of this.beams) {
      const dim = on && !on.has(id);
      b.material.uniforms.opacity.value = dim ? 0.08 : 1;
      b.shell.uniforms.opacity.value = dim ? 0.25 : 1;
    }
    for (const [id, n] of this.nodes) {
      const dim = nodesOn && !nodesOn.has(id);
      for (const m of n.mats) m.opacity = m.userData.base * (dim ? 0.22 : 1);
      n.div.classList.toggle('dim', !!dim);
    }
  }

  // -- effects ------------------------------------------------------------------
  inject(paths, { stagger = 0.35, speed = 3.4 } = {}) {
    let delay = 0;
    for (const p of paths) {
      const curves = p.flows.map((fid) => this.beams.get(fid)?.curve).filter(Boolean);
      if (!curves.length) continue;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: PALETTE[R].clone().multiplyScalar(1.3), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      sprite.scale.setScalar(0.9);
      sprite.visible = false;
      this.world.add(sprite);
      const lengths = curves.map((c) => c.getLength());
      const total = lengths.reduce((x, y) => x + y, 0);
      let acc = 0;
      const bitsAt = p.nodes.map((id) => (acc |= adds(this.nodeData.get(id))));
      const sink = this.nodes.get(p.nodes[p.nodes.length - 1]);
      this.effects.push({
        t: -delay,
        dur: total / speed,
        step: (k) => {
          sprite.visible = k > 0;
          let d = k * total;
          let i = 0;
          while (i < curves.length - 1 && d > lengths[i]) { d -= lengths[i]; i++; }
          sprite.position.copy(curves[i].getPoint(Math.min(1, d / lengths[i])));
          sprite.material.color.copy(PALETTE[bitsAt[Math.min(i + (d / lengths[i] > 0.5 ? 1 : 0), bitsAt.length - 1)]]).multiplyScalar(1.3);
        },
        done: () => {
          this.world.remove(sprite);
          if (sink) this.flash(sink.group.position.clone().setY(sink.crystalY), bitsAt[bitsAt.length - 1]);
        },
      });
      delay += stagger;
    }
    return delay + 3;
  }

  flash(position, bits) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: PALETTE[bits].clone().multiplyScalar(1.5), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    s.position.copy(position);
    this.world.add(s);
    this.effects.push({ t: 0, dur: 0.9, step: (k) => { s.scale.setScalar(0.5 + k * 4); s.material.opacity = 1 - k; }, done: () => this.world.remove(s) });
  }

  shatter(flowIds) {
    for (const fid of flowIds) {
      const b = this.beams.get(fid);
      if (!b) continue;
      const shards = [];
      const colour = b.material.uniforms.c1.value.clone();
      for (let i = 0; i < 70; i++) {
        const m = new THREE.Mesh(new THREE.TetrahedronGeometry(0.06 + Math.random() * 0.09), new THREE.MeshBasicMaterial({ color: colour.clone().multiplyScalar(1.4), transparent: true }));
        m.position.copy(b.curve.getPoint(0.2 + Math.random() * 0.6));
        m.userData.v = new THREE.Vector3((Math.random() - 0.5) * 5, Math.random() * 6, (Math.random() - 0.5) * 5);
        m.userData.spin = new THREE.Vector3(Math.random() * 8, Math.random() * 8, Math.random() * 8);
        this.world.add(m);
        shards.push(m);
      }
      let last = 0;
      this.effects.push({
        t: 0,
        dur: 1.6,
        step: (k) => {
          const dt = k - last;
          last = k;
          for (const m of shards) {
            m.position.addScaledVector(m.userData.v, dt * 1.6);
            m.userData.v.y -= dt * 9;
            m.rotation.x += m.userData.spin.x * dt;
            m.rotation.y += m.userData.spin.y * dt;
            m.material.opacity = 1 - k;
          }
        },
        done: () => shards.forEach((m) => this.world.remove(m)),
      });
    }
  }

  frame() {
    const box = new THREE.Box3();
    for (const n of this.nodes.values()) {
      const p = n.group.position;
      box.expandByPoint(new THREE.Vector3(p.x - n.radius, 0, p.z - n.radius));
      box.expandByPoint(new THREE.Vector3(p.x + n.radius, n.data.kind === 'Agent' ? 5 : 3, p.z + n.radius));
    }
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    this.world.position.set(-c.x, 0, -c.z);
    this.box = box.translate(new THREE.Vector3(-c.x, 0, -c.z));
    this.fit(THREE.MathUtils.degToRad(-16));
  }

  // Fit the graph into the screen area the header, HUD and panel leave free:
  // place the camera, project the bounding box, then correct distance and aim.
  fit(az) {
    const box = this.box;
    if (!box) return;
    const W = this.container.clientWidth;
    const H = this.container.clientHeight;
    // The page's overlays: the side panel on the right, the HUD card bottom-left.
    const panelEl = document.querySelector('.panel');
    const hudEl = document.querySelector('.hud');
    const panelLeft = panelEl && W > 900 ? panelEl.getBoundingClientRect().left : W;
    const hudTop = hudEl ? hudEl.getBoundingClientRect().top : H;
    const free = {
      x0: -1 + (2 * 30) / W,
      x1: -1 + (2 * (panelLeft - 24)) / W,
      y0: 1 - (2 * (hudTop - 14)) / H,
      y1: 1 - (2 * 86) / H,
    };
    const el = THREE.MathUtils.degToRad(32);
    const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    const target = new THREE.Vector3(0, 1.2, 0);
    let dist = 40;
    const corners = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
    const v = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      this.camera.position.copy(target).addScaledVector(dir, dist);
      this.camera.lookAt(target);
      this.camera.updateMatrixWorld();
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const k of corners) {
        v.copy(k).project(this.camera);
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      }
      const used = Math.max((x1 - x0) / (free.x1 - free.x0), (y1 - y0) / (free.y1 - free.y0));
      const halfH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * dist;
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
      target.addScaledVector(right, (((x0 + x1) / 2 - (free.x0 + free.x1) / 2) * halfH * this.camera.aspect) * 0.9);
      target.addScaledVector(up, (((y0 + y1) / 2 - (free.y0 + free.y1) / 2) * halfH) * 0.9);
      dist *= used / 0.94;
    }
    this.camera.position.copy(target).addScaledVector(dir, dist);
    this.controls.target.copy(target);
    this.controls.update();
    this.sway.base = az;
    this.sway.on = true;
  }

  pick(e) {
    if (!this.down || Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) > 5) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = [];
    for (const n of this.nodes.values()) n.group.traverse((o) => { if (o.userData?.kind === 'node') targets.push(o); });
    for (const b of this.beams.values()) targets.push(b.mesh);
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    this.onPick?.(hit ? hit.object.userData : null);
  }

  tick() {
    const dt = Math.min(0.05, this.clock.getDelta());
    const t = this.clock.elapsedTime;
    if (!this.sway.on && this.sway.resumeAt && t > this.sway.resumeAt) {
      const off = this.camera.position.clone().sub(this.controls.target);
      this.sway.base = Math.atan2(off.x, off.z) - 0.12 * Math.sin(t * 0.07);
      this.sway.on = true;
      this.sway.resumeAt = 0;
    }
    if (this.sway.on) {
      const off = this.camera.position.clone().sub(this.controls.target);
      const r = Math.hypot(off.x, off.z);
      const a = this.sway.base + 0.12 * Math.sin(t * 0.07);
      this.camera.position.set(this.controls.target.x + Math.sin(a) * r, this.camera.position.y, this.controls.target.z + Math.cos(a) * r);
    }
    for (const b of this.beams.values()) b.material.uniforms.time.value = t;
    for (const n of this.nodes.values()) {
      const s = n.group.userData.seed;
      const bob = Math.sin(t * 0.8 + s) * 0.06;
      n.crystal.position.y = n.crystalY + bob;
      n.edges.position.y = n.crystal.position.y;
      n.core.position.y = n.crystal.position.y;
      n.crystal.rotation.y = t * 0.3 + s;
      n.edges.rotation.y = n.crystal.rotation.y;
      n.core.rotation.y = -t * 0.6;
      if (n.ring) n.ring.rotation.z = t * 0.25 + s;
      if (n.sparks) n.sparks.forEach((sp) => {
        const a = t * 1.1 + sp.userData.phase;
        sp.position.set(Math.cos(a) * 1.15, n.crystalY + Math.sin(a * 0.7) * 0.5, Math.sin(a) * 1.15);
      });
    }
    this.effects = this.effects.filter((fx) => {
      fx.t += dt;
      if (fx.t < 0) return true;
      const k = Math.min(1, fx.t / fx.dur);
      fx.step(k);
      if (k >= 1) { fx.done?.(); return false; }
      return true;
    });
    this.controls.update();
    this.composer.render();
    this.labels.render(this.scene, this.camera);
  }
}

function easeOutBack(k) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
