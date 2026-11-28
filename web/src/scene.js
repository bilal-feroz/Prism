// The Prism view: agents and tools as glass crystals, data flows as beams of
// light. A beam adds the colour of each capability it picks up along a leak
// path (red untrusted, blue private, green external); with all three it is white.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { layout } from './layout.js';

export const R = 1; // untrusted
export const B = 2; // private
export const G = 4; // external
export const PALETTE = {
  0: new THREE.Color('#9aa3b8'),
  1: new THREE.Color('#ff2438'),
  2: new THREE.Color('#2f6bff'),
  3: new THREE.Color('#e23bff'),
  4: new THREE.Color('#1fe06a'),
  5: new THREE.Color('#ffd21f'),
  6: new THREE.Color('#1fd8ff'),
  7: new THREE.Color('#ffffff'),
};
const GATE = new THREE.Color('#f2b84b');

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
  varying vec2 vUv;
  void main() {
    float t = smoothstep(0.08, 0.92, vUv.x);
    vec3 col = mix(c0, c1, t);
    float bands = 0.55 + 0.45 * sin(vUv.x * 26.0 - time * 3.2);
    float k = mix(1.0, bands, flow);
    float rim = 0.55 + 0.45 * sin(vUv.y * 6.2831);
    gl_FragColor = vec4(col * intensity * k * (0.75 + 0.25 * rim), opacity);
  }`;

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

export class PrismScene {
  constructor(container, { onPick } = {}) {
    this.container = container;
    this.onPick = onPick;
    this.nodes = new Map(); // id -> {data, group, mesh, core, label, pos}
    this.beams = new Map(); // flow id -> {flow, mesh, material, curve}
    this.effects = [];
    this.highlight = null;
    this.clock = new THREE.Clock();

    const w = container.clientWidth;
    const h = container.clientHeight;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.setSize(w, h);
    Object.assign(this.labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
    container.appendChild(this.labels.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#05060a');
    this.scene.fog = new THREE.FogExp2('#05060a', 0.012);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 400);
    this.applyViewOffset(w, h);
    this.camera.position.set(2, 5, 34);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.18;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 90;

    this.scene.add(new THREE.AmbientLight('#ffffff', 0.25));
    const key = new THREE.DirectionalLight('#ffffff', 1.2);
    key.position.set(8, 14, 10);
    this.scene.add(key);

    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.addStars();
    this.glow = glowTexture();

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.62, 0.42, 0.28);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.renderer.domElement.addEventListener('pointerdown', (e) => (this.down = [e.clientX, e.clientY]));
    this.renderer.domElement.addEventListener('pointerup', (e) => this.pick(e));
    window.addEventListener('resize', () => this.resize());
    this.renderer.setAnimationLoop(() => this.tick());
  }

  addStars() {
    const n = 1400;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const r = 80 + Math.random() * 120;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      pos.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th)], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.scene.add(new THREE.Points(geo, new THREE.PointsMaterial({ color: '#7d86a0', size: 0.35, sizeAttenuation: true, transparent: true, opacity: 0.55, fog: false })));
  }

  // Keep the graph centred in the space the panel and HUD leave free.
  applyViewOffset(w, h) {
    const panel = w > 900 ? Math.min(420, w * 0.3) : 0;
    this.camera.setViewOffset(w, h, panel / 2, h > 600 ? 28 : 0, w, h);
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
      n.group.traverse((o) => { o.geometry?.dispose?.(); });
      this.world.remove(n.group);
    }
    for (const b of this.beams.values()) {
      b.mesh.geometry.dispose();
      this.world.remove(b.mesh);
    }
    this.nodes.clear();
    this.beams.clear();
  }

  crystal(n) {
    const bits = nodeBits(n);
    const tint = PALETTE[bits].clone();
    let geo;
    let scale = 1;
    if (n.kind === 'Agent') { geo = new THREE.OctahedronGeometry(1.05, 0); scale = 1; }
    else if (n.kind === 'Memory') geo = new THREE.CylinderGeometry(0.85, 0.85, 1.0, 6);
    else if (n.kind === 'DataStore') geo = new THREE.BoxGeometry(0.75, 0.75, 0.75);
    else if (n.kind === 'Sink') geo = new THREE.IcosahedronGeometry(0.52, 0);
    else geo = new THREE.OctahedronGeometry(0.5, 0);

    const group = new THREE.Group();
    const glassTint = n.kind === 'Memory' ? new THREE.Color('#c9d3ea') : tint.clone();
    const mat = new THREE.MeshPhysicalMaterial({
      color: glassTint,
      metalness: 0,
      roughness: 0.06,
      transmission: 0.92,
      thickness: 1.4,
      ior: 1.5,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      attenuationColor: glassTint,
      attenuationDistance: 1.1,
      transparent: true,
      opacity: 1,
      envMapIntensity: 0.75,
    });
    const mesh = new THREE.Mesh(geo, mat);
    if (n.kind === 'Agent') mesh.scale.set(0.85, 1.55, 0.85);
    mesh.userData = { kind: 'node', id: n.id };
    group.add(mesh);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
      new THREE.LineBasicMaterial({ color: n.kind === 'Memory' ? '#dfe6f7' : tint, transparent: true, opacity: 0.75 }),
    );
    edges.scale.copy(mesh.scale);
    group.add(edges);

    // A glowing core shows the crystal's own capabilities.
    const core = new THREE.Mesh(
      n.kind === 'Agent' ? new THREE.OctahedronGeometry(0.34, 0) : new THREE.SphereGeometry(0.16, 16, 12),
      new THREE.MeshBasicMaterial({ color: tint.clone().multiplyScalar(bits ? (n.kind === 'Agent' ? 0.55 : 0.8) : 0.4), transparent: true }),
    );
    if (n.kind === 'Agent') core.scale.set(1, 1.5, 1);
    group.add(core);

    if (n.kind === 'Agent' && bits) {
      // One small orbiting spark per capability, so a two-capability agent
      // reads as two colours rather than one blended tint.
      const sparks = [];
      [R, B, G].filter((c) => bits & c).forEach((c, i, arr) => {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: PALETTE[c].clone().multiplyScalar(1.1), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
        s.scale.setScalar(0.42);
        s.userData.phase = (i / arr.length) * Math.PI * 2;
        group.add(s);
        sparks.push(s);
      });
      group.userData.sparks = sparks;
    }

    const div = document.createElement('div');
    div.className = `label ${n.kind === 'Agent' ? 'agent' : ''}`;
    const text = n.kind === 'Agent' ? n.id : n.kind === 'Memory' ? `${n.name}` : (n.tool ?? n.name ?? n.id);
    if (n.kind !== 'Agent' && n.kind !== 'Memory') div.classList.add('tool');
    div.textContent = text;
    if (n.kind === 'Agent') {
      const caps = document.createElement('span');
      caps.className = 'caps';
      caps.innerHTML = `<i class="r ${n.untrusted ? 'on' : ''}"></i><i class="b ${n.private ? 'on' : ''}"></i><i class="g ${n.external ? 'on' : ''}"></i>`;
      div.appendChild(caps);
    }
    const label = new CSS2DObject(div);
    label.position.set(0, n.kind === 'Agent' ? -2.05 : n.kind === 'Memory' ? -1.05 : -0.85, 0);
    group.add(label);
    return { group, mesh, core, edges, label, div, mat };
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

  addBeam(f) {
    const a = this.nodes.get(f.src);
    const b = this.nodes.get(f.dst);
    if (!a || !b) return;
    // Beams start and end at the crystal's surface, never inside it, so the
    // light of a leak never makes a crystal itself look white.
    const r = (n) => (n.data.kind === 'Agent' ? 1.25 : n.data.kind === 'Memory' ? 0.95 : 0.62);
    const dir = b.group.position.clone().sub(a.group.position).normalize();
    const p0 = a.group.position.clone().addScaledVector(dir, r(a));
    const p1 = b.group.position.clone().addScaledVector(dir, -r(b));
    const mid = p0.clone().lerp(p1, 0.5);
    const bend = Math.min(2.2, p0.distanceTo(p1) * 0.12);
    mid.y += bend * (f.kind === 'read_private' ? 0.2 : 0.6);
    mid.z += bend * 0.5 * Math.sin(hash(f.id));
    const curve = new THREE.QuadraticBezierCurve3(p0, mid, p1);
    const material = new THREE.ShaderMaterial({
      vertexShader: beamVertex,
      fragmentShader: beamFragment,
      uniforms: {
        c0: { value: PALETTE[0].clone() },
        c1: { value: PALETTE[0].clone() },
        time: { value: 0 },
        intensity: { value: 0.3 },
        flow: { value: 0 },
        opacity: { value: 0.5 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.05, 8, false), material);
    mesh.userData = { kind: 'flow', id: f.id };
    this.world.add(mesh);
    // A ring marks a human gate. A fix applied in the tab adds one too.
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.06, 10, 36), new THREE.MeshBasicMaterial({ color: GATE.clone().multiplyScalar(1.6), transparent: true }));
    ring.position.copy(curve.getPoint(0.5));
    ring.lookAt(curve.getPoint(0.55));
    ring.visible = !!f.gated;
    mesh.add(ring); // the tube has an identity transform, so world = local
    this.beams.set(f.id, { flow: f, mesh, material, curve, ring, radius: 0.05 });
  }

  // Colour every beam from the leak paths Relate returned.
  setLeaks(leakPaths, flows) {
    this.leakPaths = leakPaths;
    const onLeak = new Map(); // flow id -> {start, end} bits, OR-ed over paths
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
    // Off-path beams: carry the light that reaches them, but never white.
    const reach = new Map();
    for (const n of this.nodeData.values()) reach.set(n.id, adds(n) & (R | B));
    for (let k = 0; k < 8; k++) {
      for (const f of flows) {
        if (f.gated || f.cut) continue;
        const s = reach.get(f.src) ?? 0;
        const add = adds(this.nodeData.get(f.dst)) & (R | B);
        reach.set(f.dst, (reach.get(f.dst) ?? 0) | s | add);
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
        u.intensity.value = leak.end === 7 ? 1.25 : 0.72;
        u.flow.value = 1;
        u.opacity.value = 1;
        this.setRadius(b, leak.end === 7 ? 0.085 : 0.06);
      } else {
        const s = (reach.get(f.src) ?? 0) | adds(this.nodeData.get(f.src));
        const start = (s === 7 ? 3 : s) & 7;
        let end = start | (adds(this.nodeData.get(f.dst)) & (R | B));
        if (f.kind === 'send') end = start | G;
        if (end === 7) end = 3;
        u.c0.value.copy(PALETTE[start]);
        u.c1.value.copy(PALETTE[end]);
        u.intensity.value = f.cut ? 0.16 : f.gated ? 0.18 : 0.22;
        u.flow.value = 0;
        u.opacity.value = 0.6;
        this.setRadius(b, 0.03);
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
    if (Math.abs(b.radius - r) < 1e-3) return;
    b.mesh.geometry.dispose();
    b.mesh.geometry = new THREE.TubeGeometry(b.curve, 48, r, 10, false);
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
      b.material.uniforms.opacity.value = dim ? 0.08 : b.leak ? 1 : 0.6;
    }
    for (const [id, n] of this.nodes) {
      const dim = nodesOn && !nodesOn.has(id);
      n.mat.opacity = dim ? 0.25 : 1;
      n.edges.material.opacity = dim ? 0.15 : 0.75;
      n.core.material.opacity = dim ? 0.2 : 1;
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
      sprite.scale.setScalar(1.1);
      sprite.visible = false;
      this.world.add(sprite);
      const lengths = curves.map((c) => c.getLength());
      const total = lengths.reduce((a, b) => a + b, 0);
      let acc = 0;
      const bitsAt = p.nodes.map((id) => (acc |= adds(this.nodeData.get(id))));
      const sink = this.nodes.get(p.nodes[p.nodes.length - 1]);
      this.effects.push({
        t: -delay, dur: total / speed,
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
    this.effects.push({ t: 0, dur: 0.9, step: (k) => { s.scale.setScalar(0.5 + k * 4.5); s.material.opacity = 1 - k; }, done: () => this.world.remove(s) });
  }

  shatter(flowIds) {
    for (const fid of flowIds) {
      const b = this.beams.get(fid);
      if (!b) continue;
      const shards = [];
      const colour = b.material.uniforms.c1.value.clone();
      for (let i = 0; i < 70; i++) {
        const m = new THREE.Mesh(new THREE.TetrahedronGeometry(0.06 + Math.random() * 0.08), new THREE.MeshBasicMaterial({ color: colour.clone().multiplyScalar(2), transparent: true }));
        m.position.copy(b.curve.getPoint(0.15 + Math.random() * 0.7));
        m.userData.v = new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.3) * 6, (Math.random() - 0.5) * 6);
        m.userData.spin = new THREE.Vector3(Math.random() * 8, Math.random() * 8, Math.random() * 8);
        this.world.add(m);
        shards.push(m);
      }
      let last = 0;
      this.effects.push({
        t: 0, dur: 1.6,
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
    const aspect = this.camera.aspect || 1.6;
    const usable = aspect * (1 - Math.min(0.3, 420 / Math.max(1, this.container.clientWidth)));
    const fit = Math.max((size.x / Math.max(1, usable)) * 1.45, size.y * 1.55, 16);
    this.camera.position.set(fit * 0.1, fit * 0.16, fit * 1.0);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  pick(e) {
    if (!this.down || Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) > 5) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    this.raycaster.params.Mesh = { threshold: 0.2 };
    const targets = [...[...this.nodes.values()].map((n) => n.mesh), ...[...this.beams.values()].map((b) => b.mesh)];
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    this.onPick?.(hit ? hit.object.userData : null);
  }

  tick() {
    const dt = Math.min(0.05, this.clock.getDelta());
    const t = this.clock.elapsedTime;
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
        sp.position.set(Math.cos(a) * 1.25, Math.sin(a * 0.7) * 0.6, Math.sin(a) * 1.25);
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
  return h;
}
