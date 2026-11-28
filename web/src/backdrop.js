// The place the graph floats over: a night coastline with scattered lights,
// reflective water, a lit skyline on the far shore, a planet over the horizon.
// Everything is procedural (no image assets). Pure decoration: nothing here is
// read from the graph.
import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const NOISE = /* glsl */ `
  float hash3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash3(i + vec3(0,0,0)), hash3(i + vec3(1,0,0)), f.x),
                   mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
                   mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; } return v; }
`;

export const HAZE = new THREE.Color('#070d22');

// -- sky ----------------------------------------------------------------------
export function sky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { time: { value: 0 }, haze: { value: HAZE.clone() } },
    vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `${NOISE}
      uniform float time; uniform vec3 haze; varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float up = clamp(d.y, -1.0, 1.0);
        vec3 col = mix(haze * 1.15, vec3(0.006, 0.008, 0.022), smoothstep(-0.02, 0.32, up));
        col += vec3(0.10, 0.20, 0.55) * pow(1.0 - abs(up), 22.0) * 0.22;
        float n = fbm(d * 2.0 + vec3(0.0, time * 0.003, 0.0));
        col += vec3(0.22, 0.10, 0.45) * pow(smoothstep(0.45, 0.9, n), 2.0) * 0.18 * smoothstep(0.05, 0.4, up);
        vec3 cell = floor(d * 600.0);
        float s = hash3(cell);
        float star = step(0.9978, s) * (0.35 + 0.65 * hash3(cell + 5.0)) * smoothstep(0.02, 0.2, up);
        col += vec3(0.85, 0.9, 1.0) * star * (0.75 + 0.25 * sin(time * 2.0 + s * 60.0));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(300, 48, 32), mat);
}

// -- planet -----------------------------------------------------------------
export function planet() {
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(80, 96, 64),
    new THREE.ShaderMaterial({
      fog: false,
      uniforms: { lightDir: { value: new THREE.Vector3(0.85, 0.35, -0.4).normalize() } },
      vertexShader: `
        varying vec3 vN; varying vec3 vV; varying vec3 vObj;
        void main() {
          vObj = normalize(position);
          vN = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `${NOISE}
        uniform vec3 lightDir; varying vec3 vN; varying vec3 vV; varying vec3 vObj;
        void main() {
          float ndl = dot(normalize(vN), lightDir);
          float day = smoothstep(-0.05, 0.5, ndl);
          float land = smoothstep(0.47, 0.55, fbm(vObj * 3.2));
          vec3 c = mix(vec3(0.004, 0.012, 0.04), vec3(0.02, 0.03, 0.05), land) * (0.3 + 1.8 * day);
          c += vec3(0.30, 0.42, 0.65) * smoothstep(0.55, 0.8, fbm(vObj * 6.0 + 3.0)) * day * 0.35;
          float night = 1.0 - smoothstep(-0.3, 0.1, ndl);
          float city = smoothstep(0.82, 0.96, noise(vObj * 110.0)) * smoothstep(0.45, 0.7, fbm(vObj * 16.0));
          c += vec3(1.0, 0.65, 0.3) * city * land * night * 1.2;
          float fres = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), 3.0);
          c += vec3(0.25, 0.5, 1.0) * fres * (0.15 + 1.6 * day);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  group.add(body);
  const halo = new THREE.Mesh(
    new THREE.SphereGeometry(86, 64, 48),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      vertexShader: `varying vec3 vN; varying vec3 vV; void main() { vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying vec3 vN; varying vec3 vV; void main() { float f = pow(max(0.0, 1.0 - abs(dot(normalize(vN), normalize(vV)))), 2.4); gl_FragColor = vec4(vec3(0.22, 0.45, 1.0) * f * 0.6, 1.0); }`,
    }),
  );
  group.add(halo);
  return group;
}

// -- terrain heights (CPU, so lights and towers can sit on the ground) ---------
function vnoise(x, y) {
  const h = (i, j) => {
    const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm2(x, y, oct = 5) {
  let v = 0, a = 0.5, n = 0;
  for (let i = 0; i < oct; i++) { v += a * vnoise(x, y); n += a; x *= 2.07; y *= 2.07; a *= 0.5; }
  return v / n;
}
const g = (x, z, cx, cz, rx, rz) => Math.exp(-(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2));

// Height above sea level. Land where > 0: an island under the graph, a far
// shore for the city on the right, mountains on the left, open water between.
export function heightAt(x, z) {
  const wx = x + 18 * fbm2(x * 0.01 + 3, z * 0.01, 3);
  const wz = z + 18 * fbm2(x * 0.01, z * 0.01 + 9, 3);
  const n = fbm2(wx * 0.018, wz * 0.018);
  const island = g(x, z, -2, -2, 40, 28);
  const shore = g(x, z, 68, -190, 95, 42);
  const left = g(x, z, -135, -130, 80, 90);
  const isles = g(x, z, -60, -55, 30, 22) * 0.7 + g(x, z, 55, -40, 22, 16) * 0.6;
  const land = (n - 0.5) * 1.5 + island * 1.25 + shore * 0.95 + left * 1.15 + isles - 0.45;
  if (land <= 0) return land * 6;
  const ridge = 1 - Math.abs(fbm2(x * 0.03 + 11, z * 0.03, 4) * 2 - 1);
  return land * 5 + left * Math.pow(ridge, 2.5) * 34 + Math.pow(land, 2) * 6 * (1 - shore);
}

// -- the landscape ------------------------------------------------------------
export function landscape(renderer) {
  const group = new THREE.Group();
  const lite = new URLSearchParams(location.search).has('lite');

  // Ground
  const SIZE = 560;
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, 240, 240);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const deep = new THREE.Color('#02030a');
  const low = new THREE.Color('#060913');
  const high = new THREE.Color('#0b0f1f');
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const h = heightAt(x, z);
    pos.setY(i, h);
    if (h < 0) tmp.copy(deep);
    else tmp.copy(low).lerp(high, Math.min(1, h / 20));
    colors.set([tmp.r, tmp.g, tmp.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const ground = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  group.add(ground);

  // Water: a real reflection of the scene, rippled by noise. ?lite turns it off.
  let water;
  const waterUniforms = { time: { value: 0 } };
  if (!lite) {
    const ratio = Math.min(window.devicePixelRatio, 1.5) * 0.55;
    water = new Reflector(new THREE.PlaneGeometry(SIZE, SIZE), {
      textureWidth: Math.round(window.innerWidth * ratio),
      textureHeight: Math.round(window.innerHeight * ratio),
      clipBias: 0.003,
      color: 0x8899bb,
      shader: {
        name: 'PrismWater',
        uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, time: waterUniforms.time, haze: { value: HAZE.clone() } },
        vertexShader: `
          uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vWorld;
          void main() {
            vUv = textureMatrix * vec4(position, 1.0);
            vec4 w = modelMatrix * vec4(position, 1.0);
            vWorld = w.xyz;
            gl_Position = projectionMatrix * viewMatrix * w;
          }`,
        fragmentShader: `${NOISE}
          uniform vec3 color; uniform sampler2D tDiffuse; uniform float time; uniform vec3 haze;
          varying vec4 vUv; varying vec3 vWorld;
          void main() {
            float n1 = noise(vec3(vWorld.xz * 0.09, time * 0.18));
            float n2 = noise(vec3(vWorld.xz * 0.23 + 7.0, time * 0.26));
            vec2 d = (vec2(n1, n2) - 0.5);
            vec4 uv = vUv;
            uv.xy += d * uv.w * 0.035;
            vec3 refl = texture2DProj(tDiffuse, uv).rgb;
            vec3 col = vec3(0.003, 0.006, 0.016) + refl * color * 0.36;
            float sparkle = noise(vec3(vWorld.xz * 1.7, time * 0.9));
            col += vec3(0.45, 0.6, 1.0) * smoothstep(0.93, 1.0, sparkle) * 0.06;
            float dist = length(vWorld.xz - cameraPosition.xz);
            col = mix(col, haze * 0.9, smoothstep(120.0, 300.0, dist));
            if (any(isnan(col))) col = haze * 0.5; // never feed NaN to the bloom pass
            gl_FragColor = vec4(col, 1.0);
          }`,
      },
    });
  } else {
    water = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), new THREE.MeshBasicMaterial({ color: '#050a18' }));
  }
  water.rotation.x = -Math.PI / 2;
  water.position.y = 0.02;
  group.add(water);

  // Lights on the land: towns, roads, a busier strip along the far shore.
  const lights = [];
  const rand = mulberry(7);
  let tries = 0;
  while (lights.length < 5200 && tries < 90000) {
    tries++;
    const x = (rand() - 0.5) * 420;
    const z = (rand() - 0.5) * 420 - 30;
    const h = heightAt(x, z);
    if (h < 0.15 || h > 9) continue;
    const town = fbm2(x * 0.045 + 50, z * 0.045, 4);
    const nearShore = g(x, z, 68, -185, 110, 50);
    if (town < 0.52 - nearShore * 0.18 && rand() > 0.04) continue;
    if (Math.hypot(x, z * 1.2) < 22 && rand() > 0.25) continue; // keep the ground under the graph darker
    lights.push([x, h + 0.25, z]);
  }
  const lp = new Float32Array(lights.length * 3);
  const lc = new Float32Array(lights.length * 3);
  const ls = new Float32Array(lights.length);
  const warm = new THREE.Color('#ffb066'), white = new THREE.Color('#fff1d6'), cyan = new THREE.Color('#6fc8ff');
  lights.forEach(([x, y, z], i) => {
    lp.set([x, y, z], i * 3);
    const r = rand();
    const c = r < 0.62 ? warm : r < 0.86 ? white : cyan;
    lc.set([c.r, c.g, c.b], i * 3);
    ls[i] = 0.6 + rand() * 1.4;
  });
  const lgeo = new THREE.BufferGeometry();
  lgeo.setAttribute('position', new THREE.BufferAttribute(lp, 3));
  lgeo.setAttribute('color', new THREE.BufferAttribute(lc, 3));
  lgeo.setAttribute('size', new THREE.BufferAttribute(ls, 1));
  const lightMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { time: { value: 0 }, pr: { value: renderer.getPixelRatio() } },
    vertexShader: `
      attribute float size; uniform float time; uniform float pr;
      varying vec3 vC; varying float vFade;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float d = -mv.z;
        vFade = 1.0 - smoothstep(150.0, 320.0, d);
        vC = color * (0.8 + 0.2 * sin(time * 1.7 + position.x * 3.1 + position.z * 1.7));
        gl_PointSize = size * pr * clamp(260.0 / d, 0.6, 6.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vC; varying float vFade;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = pow(max(0.0, 1.0 - r), 2.2);
        gl_FragColor = vec4(vC * a * vFade * 1.4, 1.0);
      }`,
    vertexColors: true,
  });
  group.add(new THREE.Points(lgeo, lightMat));

  // Skyline on the far shore.
  const city = skyline(rand);
  group.add(city.group);

  const plain = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), new THREE.MeshBasicMaterial({ color: '#040814' }));
  plain.rotation.x = -Math.PI / 2;
  plain.position.y = 0.02;
  plain.visible = false;
  group.add(plain);

  return {
    group,
    hasReflection: !lite,
    // Called when the frame rate stays low: trade the reflection for speed.
    dropReflection() {
      if (!lite) { water.visible = false; plain.visible = true; }
    },
    update(t) {
      waterUniforms.time.value = t;
      lightMat.uniforms.time.value = t;
      city.update(t);
    },
  };
}

function skyline(rand) {
  const group = new THREE.Group();
  const mat = new THREE.ShaderMaterial({
    fog: false,
    uniforms: { time: { value: 0 } },
    vertexShader: `
      attribute float seed;
      varying vec3 vW; varying vec3 vN; varying float vSeed;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        vSeed = seed;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `
      uniform float time; varying vec3 vW; varying vec3 vN; varying float vSeed;
      float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      void main() {
        vec3 n = normalize(vN);
        vec3 base = vec3(0.022, 0.03, 0.07);
        if (n.y > 0.5) { gl_FragColor = vec4(base * 1.4, 1.0); return; }
        float u = abs(n.x) > 0.5 ? vW.z : vW.x;
        vec2 cell = vec2(floor(u / 0.55), floor(vW.y / 0.8));
        vec2 f = vec2(fract(u / 0.55), fract(vW.y / 0.8));
        float win = step(0.25, f.x) * step(f.x, 0.75) * step(0.3, f.y) * step(f.y, 0.72);
        float r = h2(cell + vSeed * 91.0);
        float band = step(0.5, h2(vec2(cell.y, vSeed * 13.0)));   // whole floors on or off
        float lit = step(0.5, r) * (0.55 + 0.45 * band);
        vec3 wc = mix(vec3(1.0, 0.78, 0.5), vec3(0.6, 0.8, 1.0), step(0.78, h2(cell * 1.7 + vSeed)));
        vec3 col = base + win * lit * wc * 0.8 * (0.8 + 0.2 * sin(time * 0.4 + r * 40.0));
        vec3 v = normalize(cameraPosition - vW);
        col += vec3(0.15, 0.3, 0.8) * pow(1.0 - abs(dot(n, v)), 3.0) * 0.45;
        float haze = smoothstep(0.0, 18.0, vW.y);
        col = mix(vec3(0.05, 0.08, 0.18), col, 0.35 + 0.65 * haze);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const beacons = [];
  const parts = [];
  // Every tower goes into one merged geometry (one draw call); a per-vertex
  // seed keeps each tower's lit windows its own.
  const add = (geo, x, z, y0) => {
    const gg = geo.index ? geo.toNonIndexed() : geo;
    gg.translate(x, y0, z);
    const seed = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1;
    gg.setAttribute('seed', new THREE.BufferAttribute(new Float32Array(gg.attributes.position.count).fill(seed), 1));
    gg.deleteAttribute('uv');
    parts.push(gg);
  };
  // A dense core with a few landmark towers, thinning out along the shore.
  for (let i = 0; i < 150; i++) {
    const t = rand();
    const x = 22 + rand() * 100;
    const z = -168 - rand() * 44;
    const core = g(x, z, 70, -190, 24, 16);
    if (heightAt(x, z) < 0.1) continue;
    const ground = Math.max(0.2, heightAt(x, z));
    const h = 3.5 + Math.pow(rand(), 2.2) * 15 + core * 22;
    const w = 1.6 + rand() * 2.2;
    const d = 1.6 + rand() * 2.2;
    const geo = new THREE.BoxGeometry(w, h, d);
    geo.translate(0, h / 2, 0);
    add(geo, x, z, ground);
    if (h > 18 && t > 0.3) {
      // a stepped crown and a spire with a red beacon
      const crown = new THREE.BoxGeometry(w * 0.65, h * 0.18, d * 0.65);
      crown.translate(0, h + h * 0.09, 0);
      add(crown, x, z, ground);
      const spireH = h * 0.22;
      const spire = new THREE.CylinderGeometry(0.08, 0.35, spireH, 6);
      spire.translate(0, h * 1.18 + spireH / 2, 0);
      add(spire, x, z, ground);
      beacons.push(new THREE.Vector3(x, ground + h * 1.18 + spireH, z));
    }
  }
  // One stepped supertall tower near the core.
  const lx = 62, lz = -186, ly = Math.max(0.2, heightAt(lx, lz));
  const top = [[4, 20], [3.1, 17], [2.3, 14], [1.6, 10], [0.9, 7]].reduce((y, [w, h]) => {
    const geo = new THREE.BoxGeometry(w, h, w);
    geo.translate(0, y + h / 2, 0);
    add(geo, lx, lz, ly);
    return y + h;
  }, 0);
  const tip = new THREE.CylinderGeometry(0.05, 0.25, 14, 6);
  tip.translate(0, top + 7, 0);
  add(tip, lx, lz, ly);
  beacons.push(new THREE.Vector3(lx, ly + top + 14, lz));

  group.add(new THREE.Mesh(mergeGeometries(parts), mat));
  const bgeo = new THREE.BufferGeometry().setFromPoints(beacons);
  const bmat = new THREE.PointsMaterial({ color: '#ff3b4f', size: 2.2, sizeAttenuation: false, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  group.add(new THREE.Points(bgeo, bmat));
  return {
    group,
    update(t) {
      mat.uniforms.time.value = t;
      bmat.opacity = Math.sin(t * 2.2) > 0.6 ? 1 : 0.25;
    },
  };
}

function mulberry(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
