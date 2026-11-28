// The space the graph floats in: a nebula sky, a planet with city lights on
// its night side, rocky ground around a basin, and a glowing ring platform.
// Pure decoration: nothing here is read from the graph.
import * as THREE from 'three';

const NOISE = /* glsl */ `
  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
                   mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
                   mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; } return v; }
`;

export function sky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { time: { value: 0 } },
    vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `${NOISE}
      uniform float time; varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float n = fbm(d * 2.2 + vec3(0.0, time * 0.004, 0.0));
        float m = fbm(d * 4.5 + 7.0);
        vec3 col = vec3(0.010, 0.012, 0.030);
        col += vec3(0.30, 0.10, 0.55) * pow(smoothstep(0.35, 0.85, n), 2.0) * 0.32;
        col += vec3(0.06, 0.16, 0.48) * pow(smoothstep(0.40, 0.95, m), 2.0) * 0.30;
        col += vec3(0.20, 0.08, 0.40) * smoothstep(0.2, -0.4, d.y) * 0.10;
        float s = hash(floor(d * 520.0));
        col += vec3(0.85, 0.88, 1.0) * step(0.9975, s) * (0.4 + 0.6 * hash(floor(d * 520.0) + 3.0));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(260, 48, 32), mat);
}

export function planet() {
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(80, 96, 64),
    new THREE.ShaderMaterial({
      fog: false,
      uniforms: { lightDir: { value: new THREE.Vector3(0.75, 0.55, -0.35).normalize() } },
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
          float day = smoothstep(-0.1, 0.45, ndl);
          float land = smoothstep(0.47, 0.55, fbm(vObj * 3.2));
          vec3 ocean = vec3(0.006, 0.020, 0.060);
          vec3 ground = vec3(0.030, 0.045, 0.070);
          vec3 c = mix(ocean, ground, land) * (0.35 + 1.6 * day);
          float clouds = smoothstep(0.55, 0.8, fbm(vObj * 6.0 + 3.0));
          c += vec3(0.35, 0.45, 0.65) * clouds * day * 0.35;
          float cityMask = land * (1.0 - smoothstep(-0.25, 0.15, ndl));
          float city = smoothstep(0.80, 0.95, noise(vObj * 90.0)) * smoothstep(0.45, 0.7, fbm(vObj * 14.0));
          c += vec3(1.0, 0.62, 0.28) * city * cityMask * 1.4;
          float fres = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), 3.0);
          c += vec3(0.25, 0.48, 1.0) * fres * (0.25 + 1.4 * day);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  group.add(body);
  const halo = new THREE.Mesh(
    new THREE.SphereGeometry(86, 64, 48),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      vertexShader: `varying vec3 vN; varying vec3 vV; void main() { vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying vec3 vN; varying vec3 vV; void main() { float f = pow(max(0.0, 1.0 - abs(dot(normalize(vN), normalize(vV)))), 2.2); float rim = smoothstep(0.0, 1.0, f); gl_FragColor = vec4(vec3(0.22, 0.42, 1.0) * rim * 0.55, 1.0); }`,
    }),
  );
  group.add(halo);
  return group;
}

// Small CPU value noise for the ground's heights.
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
function fbm2(x, y) {
  let v = 0, a = 0.5;
  for (let i = 0; i < 5; i++) { v += a * vnoise(x, y); x *= 2.07; y *= 2.07; a *= 0.5; }
  return v;
}

export function terrain() {
  const geo = new THREE.PlaneGeometry(320, 320, 180, 180);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const r = Math.hypot(x, z * 1.3);
    const rim = THREE.MathUtils.smoothstep(r, 26, 120);
    const ridge = 1 - Math.abs(fbm2(x * 0.03 + 11, z * 0.03) * 2 - 1);
    const h = rim * (fbm2(x * 0.05, z * 0.05) * 7 + Math.pow(ridge, 3) * 9) + fbm2(x * 0.22, z * 0.22) * 0.9;
    pos.setY(i, h);
  }
  geo.computeVertexNormals();
  // Lambert: no specular floor, so the rock stays near black and only the
  // faces turned to the violet rim light pick up an edge.
  const mat = new THREE.MeshLambertMaterial({ color: '#141733', flatShading: true });
  const mesh = new THREE.Mesh(geo, mat);
  return mesh;
}

export function platform() {
  const group = new THREE.Group();
  const ringMat = (inner, outer, colour, strength) =>
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { c: { value: new THREE.Color(colour) }, k: { value: strength }, time: { value: 0 } },
      vertexShader: `varying vec2 vUv; varying vec3 vP; void main() { vUv = uv; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 c; uniform float k; uniform float time; varying vec2 vUv; varying vec3 vP;
        void main() {
          float r = length(vP.xy);
          float band = 1.0 - abs((r - ${((inner + outer) / 2).toFixed(2)}) / ${((outer - inner) / 2).toFixed(2)});
          band = pow(clamp(band, 0.0, 1.0), 1.6);
          float a = atan(vP.y, vP.x);
          float shimmer = 0.75 + 0.25 * sin(a * 6.0 + time * 0.8);
          gl_FragColor = vec4(c * band * k * shimmer, 1.0);
        }`,
    });
  const make = (inner, outer, colour, k) => {
    const m = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 160, 1), ringMat(inner, outer, colour, k));
    m.rotation.x = -Math.PI / 2;
    group.add(m);
    return m;
  };
  group.userData.rings = [
    make(8.7, 9.3, '#6f7dff', 1.0),
    make(9.3, 11.0, '#5b4dff', 0.12),
    make(14.0, 14.2, '#3c5bd8', 0.4),
  ];
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(9, 64),
    new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec2 vUv; void main() { float d = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(vec3(0.18, 0.16, 0.55) * pow(1.0 - d, 2.0) * 0.08, 1.0); }`,
    }),
  );
  disc.rotation.x = -Math.PI / 2;
  group.add(disc);
  return group;
}
