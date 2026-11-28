// The Prism view: agents and tools as glass crystals, data flows as bundles
// of light fibres. A beam adds the colour of each capability it picks up along
// a leak path (red untrusted, blue private, green external); with all three it
// is white. No crystal is white unless that one agent holds all three itself.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { layout } from './layout.js';
import { sky, planet, landscape, heightAt, HAZE } from './backdrop.js';

export const R = 1; // untrusted
export const B = 2; // private
export const G = 4; // external
export const PALETTE = {
  0: new THREE.Color('#a3acc4'),
  1: new THREE.Color('#ff2a4a'),
  2: new THREE.Color('#2f6bff'),
  3: new THREE.Color('#d93cff'),
  4: new THREE.Color('#22e38a'),
  5: new THREE.Color('#ffb52e'),
  6: new THREE.Color('#22d8ff'),
  7: new THREE.Color('#ffffff'),
};
const GATE = new THREE.Color('#f2b84b');
const FIBRES = 4;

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

const beamVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const beamFragment = /* glsl */ `
  uniform vec3 c0;
  uniform vec3 c1;
  uniform float time;
  uniform float intensity;
  uniform float flow;
  uniform float opacity;
  uniform float phase;
  varying vec2 vUv;
  void main() {
    float t = smoothstep(0.05, 0.95, vUv.x);
    vec3 col = mix(c0, c1, t);
    float bands = 0.6 + 0.4 * sin(vUv.x * 22.0 - time * 3.0 + phase);
    float k = mix(1.0, bands, flow);
    float ends = smoothstep(0.0, 0.06, vUv.x) * smoothstep(1.0, 0.94, vUv.x);
    gl_FragColor = vec4(col * intensity * k * (0.35 + 0.65 * ends), opacity);
  }`;

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.22, 'rgba(255,255,255,0.5)');
  grd.addColorStop(0.55, 'rgba(255,255,255,0.12)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

const KIND_RADIUS = { Agent: 1.3, Memory: 1.0, DataStore: 0.6, Source: 0.6, Sink: 0.65 };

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
    this.renderer.toneMappingExposure = 1.1;
    container.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.setSize(w, h);
    Object.assign(this.labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
    container.appendChild(this.labels.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(HAZE, 0.0042);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    this.camera = new THREE.PerspectiveCamera(48, w / h, 0.1, 700);
    this.camera.layers.enable(1); // layer 1: seen by the camera, skipped by the water's reflection
    this.applyViewOffset(w, h);
    this.camera.position.set(2, 5, 34);
    this.scene.add(this.camera);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    // A slow sway rather than a full orbit, so the skyline and planet stay in
    // frame; it pauses while someone drags the view.
    this.controls.autoRotate = false;
    this.sway = { on: true, base: 0, resumeAt: 0 };
    this.controls.addEventListener('start', () => { this.sway.on = false; });
    this.controls.addEventListener('end', () => { this.sway.resumeAt = this.clock.elapsedTime + 6; });
    this.controls.minDistance = 8;
    this.controls.maxDistance = 90;
    this.controls.maxPolarAngle = Math.PI * 0.56;

    this.scene.add(new THREE.AmbientLight('#8fa0ff', 0.22));
    const key = new THREE.DirectionalLight('#ffffff', 1.0);
    key.position.set(8, 14, 10);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight('#7b5cff', 1.1);
    rim.position.set(-10, 12, -40);
    this.scene.add(rim);
    const rim2 = new THREE.DirectionalLight('#3d6bff', 1.2);
    rim2.position.set(40, 8, -20);
    this.scene.add(rim2);

    // Backdrop: sky and planet stay fixed in view; the landscape belongs to the world.
    this.sky = sky();
    this.scene.add(this.sky);
    this.planet = planet();
    this.planet.position.set(66, 90, -250);
    this.planet.scale.setScalar(0.72);
    this.planet.traverse((o) => o.layers.set(1));
    this.camera.add(this.planet);
    this.land = landscape(this.renderer);
    this.scene.add(this.land.group);
    this.pillars = new THREE.Group();
    this.scene.add(this.pillars);

    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.glow = glowTexture();

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.68, 0.48, 0.26);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.renderer.domElement.addEventListener('pointerdown', (e) => (this.down = [e.clientX, e.clientY]));
    this.renderer.domElement.addEventListener('pointerup', (e) => this.pick(e));
    window.addEventListener('resize', () => this.resize());
    this.renderer.setAnimationLoop(() => this.tick());
  }

  // Keep the graph centred in the space the panel and HUD leave free.
  applyViewOffset(w, h) {
    const panel = w > 900 ? Math.min(430, w * 0.3) : 0;
    this.camera.setViewOffset(w, h, panel * 0.6, h > 600 ? h * 0.08 : 0, w, h);
  }

  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.applyViewOffset(w, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.composer.setSize(w, h);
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

  crystal(n) {
    const bits = nodeBits(n);
    const tint = PALETTE[bits].clone();
    let geo;
    if (n.kind === 'Agent') geo = new THREE.OctahedronGeometry(1.05, 0);
    else if (n.kind === 'Memory') geo = new THREE.BoxGeometry(1.35, 1.0, 1.35);
    else if (n.kind === 'DataStore') geo = new THREE.BoxGeometry(0.78, 0.78, 0.78);
    else if (n.kind === 'Sink') geo = new THREE.IcosahedronGeometry(0.56, 0);
    else geo = new THREE.OctahedronGeometry(0.5, 0);

    const group = new THREE.Group();
    const glass = n.kind === 'Memory' ? new THREE.Color('#cfd8ff') : tint.clone();
    const mat = new THREE.MeshPhysicalMaterial({
      color: glass,
      metalness: 0,
      roughness: 0.05,
      transmission: n.kind === 'Agent' ? 0.62 : 0.85,
      thickness: 1.4,
      ior: 1.5,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      attenuationColor: glass,
      attenuationDistance: 1.0,
      emissive: tint,
      emissiveIntensity: n.kind === 'Memory' ? 0.05 : n.kind === 'Agent' ? 0.22 : 0.35,
      transparent: true,
      envMapIntensity: 0.9,
    });
    const mesh = new THREE.Mesh(geo, mat);
    if (n.kind === 'Agent') mesh.scale.set(0.9, 1.6, 0.9);
    mesh.userData = { kind: 'node', id: n.id };
    group.add(mesh);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
      new THREE.LineBasicMaterial({ color: n.kind === 'Memory' ? '#e8eeff' : tint.clone().multiplyScalar(1.4), transparent: true, opacity: 0.85 }),
    );
    edges.scale.copy(mesh.scale);
    group.add(edges);

    const core = new THREE.Mesh(
      n.kind === 'Agent' ? new THREE.OctahedronGeometry(0.36, 0) : new THREE.SphereGeometry(0.15, 16, 12),
      new THREE.MeshBasicMaterial({ color: tint.clone().multiplyScalar(bits ? 0.8 : 0.5), transparent: true }),
    );
    if (n.kind === 'Agent') core.scale.set(1, 1.6, 1);
    group.add(core);

    // A soft halo in the crystal's own colour.
    const haloColour = (n.kind === 'Memory' ? new THREE.Color('#9fb0ff') : tint).clone().multiplyScalar(n.kind === 'Agent' ? 0.4 : 0.38);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: haloColour, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    halo.scale.setScalar(n.kind === 'Agent' ? 5.2 : n.kind === 'Memory' ? 3.4 : 2.2);
    group.add(halo);

    if (n.kind === 'Agent' && bits) {
      // One orbiting spark per capability: two capabilities read as two colours.
      const sparks = [];
      [R, B, G].filter((c) => bits & c).forEach((c, i, arr) => {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: PALETTE[c].clone().multiplyScalar(1.1), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
        s.scale.setScalar(0.45);
        s.userData.phase = (i / arr.length) * Math.PI * 2;
        group.add(s);
        sparks.push(s);
      });
      group.userData.sparks = sparks;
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
    const below = { Agent: -2.25, Memory: -1.25, DataStore: 0.85, Source: -0.85, Sink: -0.9 }[n.kind] ?? -1;
    label.position.set(n.kind === 'Sink' ? 0.4 : 0, below, 0);
    label.center.set(n.kind === 'Sink' ? 0 : 0.5, n.kind === 'DataStore' ? 1 : 0);
    group.add(label);
    return { group, mesh, core, edges, halo, label, div, mat };
  }

  setGraph(nodes, flows, { fadeIn = new Set() } = {}) {
    this.clear();
    const pos = layout(nodes, flows);
    this.nodeData = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes) {
      const p = pos.get(n.id) ?? { x: 0, y: 0, z: 0 };
      const c = this.crystal(n);
      c.group.position.set(p.x, p.y, p.z);
      c.group.userData.base = c.group.position.clone();
      c.group.userData.seed = Math.random() * 10;
      this.world.add(c.group);
      const entry = { data: n, ...c, pos: c.group.position };
      if (fadeIn.has(n.id)) {
        entry.group.scale.setScalar(0.01);
        this.effects.push({ t: 0, dur: 1.4, step: (k) => entry.group.scale.setScalar(Math.max(0.01, easeOutBack(k))) });
      }
      this.nodes.set(n.id, entry);
    }
    for (const f of flows) this.addBeam(f);
    this.frame();
  }

  // A smooth S-curve from crystal surface to crystal surface: mostly
  // horizontal for flows along the chain, vertical for private-data inputs.
  curveFor(f, a, b, offset = 0) {
    const pa = a.group.position;
    const pb = b.group.position;
    const vertical = f.kind === 'read_private';
    const dir = vertical ? new THREE.Vector3(0, -1, 0) : new THREE.Vector3(Math.sign(pb.x - pa.x) || 1, 0, 0);
    const p0 = pa.clone().addScaledVector(pb.clone().sub(pa).normalize(), KIND_RADIUS[a.data.kind] ?? 0.6);
    const p3 = pb.clone().addScaledVector(pa.clone().sub(pb).normalize(), KIND_RADIUS[b.data.kind] ?? 0.6);
    const reach = Math.max(1.2, (vertical ? Math.abs(p3.y - p0.y) : Math.abs(p3.x - p0.x)) * 0.45);
    const side = new THREE.Vector3(0, offset * 0.6, offset);
    const p1 = p0.clone().addScaledVector(dir, reach).add(side);
    const p2 = p3.clone().addScaledVector(dir, -reach).add(side);
    if (!vertical && Math.abs(pb.x - pa.x) < 1) {
      // Same column (a memory loop): bow outwards instead.
      p1.z += 2.5;
      p2.z += 2.5;
    }
    return new THREE.CubicBezierCurve3(p0, p1, p2, p3);
  }

  addBeam(f) {
    const a = this.nodes.get(f.src);
    const b = this.nodes.get(f.dst);
    if (!a || !b) return;
    const group = new THREE.Group();
    const material = new THREE.ShaderMaterial({
      vertexShader: beamVertex,
      fragmentShader: beamFragment,
      uniforms: {
        c0: { value: PALETTE[0].clone() },
        c1: { value: PALETTE[0].clone() },
        time: { value: 0 },
        intensity: { value: 0.3 },
        flow: { value: 0 },
        opacity: { value: 0.6 },
        phase: { value: (hash(f.id) % 100) / 10 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const seed = hash(f.id);
    const fibres = [];
    for (let i = 0; i < FIBRES; i++) {
      const off = i === 0 ? 0 : (((seed >> (i * 3)) & 7) / 7 - 0.5) * 0.9;
      const curve = this.curveFor(f, a, b, off);
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 64, 0.02, 6, false), material);
      mesh.userData = { kind: 'flow', id: f.id };
      group.add(mesh);
      fibres.push({ curve, mesh, core: i === 0 });
    }
    const curve = fibres[0].curve;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.055, 10, 40), new THREE.MeshBasicMaterial({ color: GATE.clone().multiplyScalar(1.5), transparent: true }));
    ring.position.copy(curve.getPoint(0.5));
    ring.lookAt(curve.getPoint(0.55));
    ring.visible = !!f.gated;
    group.add(ring);
    this.world.add(group);
    this.beams.set(f.id, { flow: f, group, mesh: fibres[0].mesh, fibres, material, curve, ring, radius: -1 });
  }

  // Colour every beam from the leak paths Relate returned.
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
    // Off-path beams carry the light that reaches them, but never white.
    const reach = new Map();
    for (const n of this.nodeData.values()) reach.set(n.id, adds(n) & (R | B));
    for (let k = 0; k < 8; k++) {
      for (const f of flows) {
        if (f.gated || f.cut) continue;
        const s = reach.get(f.src) ?? 0;
        reach.set(f.dst, (reach.get(f.dst) ?? 0) | s | (adds(this.nodeData.get(f.dst)) & (R | B)));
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
        u.intensity.value = leak.end === 7 ? 1.35 : 0.95;
        u.flow.value = 1;
        this.setRadius(b, leak.end === 7 ? 0.05 : 0.04);
      } else {
        const s = (reach.get(f.src) ?? 0) | adds(this.nodeData.get(f.src));
        const start = s === 7 ? 3 : s;
        let end = start | (adds(this.nodeData.get(f.dst)) & (R | B));
        if (f.kind === 'send') end = start | G;
        if (end === 7) end = 3;
        u.c0.value.copy(PALETTE[start]);
        u.c1.value.copy(PALETTE[end]);
        u.intensity.value = f.cut ? 0.14 : f.gated ? 0.2 : 0.3;
        u.flow.value = 0;
        this.setRadius(b, 0.016);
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
    for (const fb of b.fibres) {
      fb.mesh.geometry.dispose();
      fb.mesh.geometry = new THREE.TubeGeometry(fb.curve, 64, fb.core ? r * 1.6 : r, 6, false);
    }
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
      b.material.uniforms.opacity.value = dim ? 0.06 : b.leak ? 1 : 0.65;
    }
    for (const [id, n] of this.nodes) {
      const dim = nodesOn && !nodesOn.has(id);
      n.mat.opacity = dim ? 0.25 : 1;
      n.edges.material.opacity = dim ? 0.15 : 0.85;
      n.core.material.opacity = dim ? 0.2 : 1;
      n.halo.material.opacity = dim ? 0.15 : 1;
      n.div.classList.toggle('dim', !!dim);
    }
  }

  // -- effects ------------------------------------------------------------------
  inject(paths, { stagger = 0.35, speed = 3.2 } = {}) {
    let delay = 0;
    for (const p of paths) {
      const curves = p.flows.map((fid) => this.beams.get(fid)?.curve).filter(Boolean);
      if (!curves.length) continue;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: PALETTE[R].clone().multiplyScalar(2), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      sprite.scale.setScalar(1.2);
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
          sprite.material.color.copy(PALETTE[bitsAt[Math.min(i + (d / lengths[i] > 0.5 ? 1 : 0), bitsAt.length - 1)]]).multiplyScalar(2);
        },
        done: () => {
          this.world.remove(sprite);
          if (sink) this.flash(sink.group.position, bitsAt[bitsAt.length - 1]);
        },
      });
      delay += stagger;
    }
    return delay + 3;
  }

  flash(position, bits) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: PALETTE[bits].clone().multiplyScalar(3), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    s.position.copy(position);
    this.world.add(s);
    this.effects.push({ t: 0, dur: 0.9, step: (k) => { s.scale.setScalar(0.5 + k * 5); s.material.opacity = 1 - k; }, done: () => this.world.remove(s) });
  }

  shatter(flowIds) {
    for (const fid of flowIds) {
      const b = this.beams.get(fid);
      if (!b) continue;
      const shards = [];
      const colour = b.material.uniforms.c1.value.clone();
      for (let i = 0; i < 80; i++) {
        const m = new THREE.Mesh(new THREE.TetrahedronGeometry(0.06 + Math.random() * 0.09), new THREE.MeshBasicMaterial({ color: colour.clone().multiplyScalar(2), transparent: true }));
        m.position.copy(b.curve.getPoint(0.15 + Math.random() * 0.7));
        m.userData.v = new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.3) * 6, (Math.random() - 0.5) * 6);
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
            m.userData.v.y -= dt * 6;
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
    for (const n of this.nodes.values()) box.expandByPoint(n.group.position);
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    this.world.position.set(-c.x, -c.y + 0.6, -c.z);
    // Put the island's top a few units under the lowest crystal.
    const floor = -size.y / 2 - 1.6;
    this.land.group.position.set(0, floor - 3.5 - Math.max(0, heightAt(0, 0)), 0);
    this.land.group.updateMatrixWorld(true);
    this.world.updateMatrixWorld(true);
    this.buildPillars();
    const aspect = this.camera.aspect || 1.6;
    const usable = aspect * (1 - Math.min(0.3, 430 / Math.max(1, this.container.clientWidth)));
    const fit = Math.max((size.x / Math.max(1, usable)) * 1.95, size.y * 2.1, 17);
    this.camera.position.set(fit * 0.05, fit * 0.22, fit * 0.98);
    this.controls.target.set(0, -1.2, 0);
    this.controls.update();
    const off = this.camera.position.clone().sub(this.controls.target);
    this.sway.base = Math.atan2(off.x, off.z);
    this.sway.on = true;
  }

  // A thin column of light from each crystal down to the ground, and a pad
  // where it lands, so the graph reads as standing over the island.
  buildPillars() {
    for (const c of [...this.pillars.children]) {
      c.geometry?.dispose?.();
      this.pillars.remove(c);
    }
    const seaY = this.land.group.position.y;
    const p = new THREE.Vector3();
    for (const n of this.nodes.values()) {
      n.group.getWorldPosition(p);
      const ground = seaY + Math.max(0.05, heightAt(p.x, p.z));
      const top = p.y - (KIND_RADIUS[n.data.kind] ?? 0.6) * (n.data.kind === 'Agent' ? 1.3 : 1);
      const len = top - ground;
      if (len < 0.5) continue;
      const tint = n.data.kind === 'Memory' ? new THREE.Color('#9fb0ff') : PALETTE[nodeBits(n.data)].clone();
      const big = n.data.kind === 'Agent' || n.data.kind === 'Memory';
      const col = new THREE.Mesh(
        new THREE.CylinderGeometry(big ? 0.06 : 0.035, big ? 0.06 : 0.035, len, 8, 1, true),
        new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
          uniforms: { c: { value: tint.multiplyScalar(big ? 0.9 : 0.6) } },
          vertexShader: `varying float vY; void main() { vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
          fragmentShader: `uniform vec3 c; varying float vY; void main() { gl_FragColor = vec4(c * (0.15 + 0.85 * pow(clamp(vY, 0.0, 1.0), 1.6)), 1.0); }`,
        }),
      );
      col.position.set(p.x, ground + len / 2, p.z);
      this.pillars.add(col);
      const pad = new THREE.Mesh(
        new THREE.RingGeometry(0.1, big ? 1.4 : 0.7, 40),
        new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
          uniforms: { c: { value: tint.clone() } },
          vertexShader: `varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
          fragmentShader: `uniform vec3 c; varying vec2 vP; void main() { float r = length(vP) / ${big ? '1.4' : '0.7'}; float a = smoothstep(1.0, 0.75, r) * (0.25 + 0.75 * smoothstep(0.55, 0.9, r)); gl_FragColor = vec4(c * a * 0.9, 1.0); }`,
        }),
      );
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(p.x, ground + 0.08, p.z);
      this.pillars.add(pad);
    }
  }

  pick(e) {
    if (!this.down || Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) > 5) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = [...[...this.nodes.values()].map((n) => n.mesh), ...[...this.beams.values()].flatMap((b) => b.fibres.map((f) => f.mesh))];
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    this.onPick?.(hit ? hit.object.userData : null);
  }

  tick() {
    const raw = this.clock.getDelta();
    const dt = Math.min(0.05, raw);
    const t = this.clock.elapsedTime;
    // If frames stay slow for a few seconds, drop the water reflection.
    if (this.land.hasReflection && t > 3 && t < 12) {
      this.perf = this.perf ?? { n: 0, sum: 0 };
      this.perf.n += 1;
      this.perf.sum += raw;
      if (this.perf.n >= 90) {
        if (this.perf.sum / this.perf.n > 1 / 28) {
          this.land.dropReflection();
          this.land.hasReflection = false;
        }
        this.perf = { n: 0, sum: 0 };
      }
    }
    this.sky.position.copy(this.camera.position);
    this.sky.material.uniforms.time.value = t;
    this.land.update(t);
    if (!this.sway.on && this.sway.resumeAt && t > this.sway.resumeAt) {
      const off = this.camera.position.clone().sub(this.controls.target);
      this.sway.base = Math.atan2(off.x, off.z) - 0.16 * Math.sin(t * 0.06);
      this.sway.on = true;
      this.sway.resumeAt = 0;
    }
    if (this.sway.on) {
      const off = this.camera.position.clone().sub(this.controls.target);
      const r = Math.hypot(off.x, off.z);
      const a = this.sway.base + 0.16 * Math.sin(t * 0.06);
      this.camera.position.set(this.controls.target.x + Math.sin(a) * r, this.camera.position.y, this.controls.target.z + Math.cos(a) * r);
    }
    for (const b of this.beams.values()) b.material.uniforms.time.value = t;
    for (const n of this.nodes.values()) {
      const g = n.group;
      const s = g.userData.seed;
      g.position.y = g.userData.base.y + Math.sin(t * 0.6 + s) * 0.08;
      n.mesh.rotation.y = t * 0.25 + s;
      n.edges.rotation.y = n.mesh.rotation.y;
      n.core.rotation.y = -t * 0.6;
      const sparks = g.userData.sparks;
      if (sparks) sparks.forEach((sp) => {
        const a = t * 1.1 + sp.userData.phase;
        sp.position.set(Math.cos(a) * 1.3, Math.sin(a * 0.7) * 0.6, Math.sin(a) * 1.3);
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
