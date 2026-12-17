(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;
  const FOV = 36;
  const PHI_MIN = 0.68;
  const PHI_MAX = 2.34;
  const VOXEL = 0.08;
  const CUBE_FILL = 0.88;
  const HEART_V_OFF = 0.04;
  const ASSEMBLY_END = 2.5;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => t * t * (3 - 2 * t);
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const easeOutQuint = (t) => 1 - Math.pow(1 - t, 5);

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hash3(x, y, z) {
    const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
    return s - Math.floor(s);
  }

  function linColor(hex) {
    return new THREE.Color(hex).convertSRGBToLinear();
  }

  function linVec3(hex) {
    const c = linColor(hex);
    return new THREE.Vector3(c.r, c.g, c.b);
  }

  function linArray(hex) {
    const c = linColor(hex);
    return [c.r, c.g, c.b];
  }

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = motionQuery.matches;
  if (motionQuery.addEventListener) {
    motionQuery.addEventListener('change', (e) => {
      reducedMotion = e.matches;
      orbit.autoSpeed = reducedMotion ? 0 : 0.075;
    });
  }

  const canvas = document.getElementById('scene');
  const enterBtn = document.getElementById('enterBtn');

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas: canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false
    });
  } catch (err) {
    document.body.classList.add('no-webgl');
    document.body.classList.add('ready');
    bindFallback();
    return;
  }

  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.75);

  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / window.innerHeight, 0.1, 140);

  /* ------------------------------------------------------------------ */
  /*  Layout + orbit state                                              */
  /* ------------------------------------------------------------------ */

  function computeLayout() {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const aspect = w / h;
    const tanHalf = Math.tan(FOV * 0.5 * DEG);

    let stageScale = 1;
    if (aspect < 1.15) {
      stageScale = clamp(0.7 + (aspect - 0.46) * (0.3 / 0.69), 0.7, 1);
    } else if (h < 640 && aspect > 1.5) {
      stageScale = clamp(0.79 + (h - 350) * (0.15 / 250), 0.79, 0.94);
    }

    let baseR = 7.9;
    if (aspect < 0.9) {
      const fitR = ((1.15 * stageScale) / 0.7) / (tanHalf * aspect);
      baseR = clamp(Math.max(baseR, fitR), 7.9, 11.5);
    }

    const focusR = Math.max(
      ((1.15 * stageScale) / 0.82) / tanHalf,
      ((1.18 * stageScale) / 0.84) / (tanHalf * aspect)
    );

    return { w, h, aspect, tanHalf, stageScale, baseR, focusR };
  }

  let layout = computeLayout();
  let focusMode = false;

  const orbit = {
    theta: -0.12,
    phi: 1.52,
    radius: layout.baseR,
    tTheta: -0.12,
    tPhi: 1.52,
    tRadius: layout.baseR,
    velTheta: 0,
    velPhi: 0,
    dragging: false,
    lastInteract: 0,
    pointerId: null,
    lastX: 0,
    lastY: 0,
    lastT: 0,
    autoSpeed: reducedMotion ? 0 : 0.075
  };

  /* ------------------------------------------------------------------ */
  /*  Background shader (screen-stable warm dusk)                       */
  /* ------------------------------------------------------------------ */

  const bgUniforms = {
    uTime: { value: 0 },
    uAspect: { value: layout.aspect },
    uTanHalf: { value: layout.tanHalf },
    uC0: { value: linVec3('#11060c') },
    uC1: { value: linVec3('#2b0f1a') },
    uC2: { value: linVec3('#56212e') },
    uC3: { value: linVec3('#a54d3c') },
    uC4: { value: linVec3('#7a2a45') }
  };

  const bgMesh = new THREE.Mesh(
    new THREE.SphereGeometry(50, 32, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      uniforms: bgUniforms,
      vertexShader: [
        'varying vec3 vWorldPos;',
        'void main() {',
        '  vec4 wp = modelMatrix * vec4(position, 1.0);',
        '  vWorldPos = wp.xyz;',
        '  gl_Position = projectionMatrix * viewMatrix * wp;',
        '}'
      ].join('\n'),
      fragmentShader: [
        'uniform float uTime;',
        'uniform float uAspect;',
        'uniform float uTanHalf;',
        'uniform vec3 uC0;',
        'uniform vec3 uC1;',
        'uniform vec3 uC2;',
        'uniform vec3 uC3;',
        'uniform vec3 uC4;',
        'varying vec3 vWorldPos;',
        'float hash21(vec2 p) {',
        '  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);',
        '}',
        'void main() {',
        '  vec3 ray = normalize(vWorldPos - cameraPosition);',
        '  vec3 dv = normalize((viewMatrix * vec4(ray, 0.0)).xyz);',
        '  vec2 p = dv.xy / max(0.001, -dv.z) / vec2(uAspect, 1.0) / uTanHalf;',
        '  vec2 uv = p * 0.5 + 0.5;',
        '  vec3 col = mix(uC0, uC1, smoothstep(0.02, 0.98, uv.y));',
        '  vec2 q = (uv - vec2(0.5, 0.51)) * vec2(0.94, 1.16);',
        '  col = mix(col, uC2, exp(-dot(q, q) * 5.4) * 0.94);',
        '  vec2 b1 = vec2(0.23 + 0.055 * sin(uTime * 0.11), 0.34 + 0.04 * cos(uTime * 0.09));',
        '  vec2 d1 = (uv - b1) * vec2(1.0, 1.22);',
        '  col += uC3 * 0.28 * exp(-dot(d1, d1) * 7.5);',
        '  vec2 b2 = vec2(0.81 + 0.04 * cos(uTime * 0.08 + 1.4), 0.61 + 0.05 * sin(uTime * 0.12 + 0.5));',
        '  vec2 d2 = (uv - b2) * vec2(1.0, 1.22);',
        '  col += uC4 * 0.26 * exp(-dot(d2, d2) * 6.2);',
        '  vec2 b3 = vec2(0.55 + 0.04 * sin(uTime * 0.07 + 2.1), 0.86 + 0.02 * cos(uTime * 0.09));',
        '  vec2 d3 = (uv - b3) * vec2(1.35, 1.0);',
        '  col += uC3 * 0.11 * exp(-dot(d3, d3) * 10.0);',
        '  float vg = smoothstep(1.3, 0.4, length((uv - 0.5) * vec2(1.12, 1.0)));',
        '  col *= mix(0.36, 1.0, vg);',
        '  float n = hash21(gl_FragCoord.xy + floor(uTime * 0.6)) - 0.5;',
        '  col += n * 0.02;',
        '  gl_FragColor = vec4(max(col, 0.0), 1.0);',
        '}'
      ].join('\n')
    })
  );
  bgMesh.frustumCulled = false;
  bgMesh.renderOrder = -100;
  scene.add(bgMesh);

  /* ------------------------------------------------------------------ */
  /*  Rounded voxel geometry                                            */
  /* ------------------------------------------------------------------ */

  function makeRoundedBoxGeometry(radius, segments) {
    const box = new THREE.BoxGeometry(1, 1, 1, segments, segments, segments);
    const pos = box.attributes.position;
    const inner = 0.5 - radius;
    const v = new THREE.Vector3();
    const rounded = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const cx = clamp(v.x, -inner, inner);
      const cy = clamp(v.y, -inner, inner);
      const cz = clamp(v.z, -inner, inner);
      const dx = v.x - cx;
      const dy = v.y - cy;
      const dz = v.z - cz;
      const len = Math.hypot(dx, dy, dz) || 1;
      rounded[i * 3] = cx + (dx / len) * radius;
      rounded[i * 3 + 1] = cy + (dy / len) * radius;
      rounded[i * 3 + 2] = cz + (dz / len) * radius;
    }
    const remap = new Uint32Array(pos.count);
    const lookup = new Map();
    const unique = [];
    for (let i = 0; i < pos.count; i++) {
      const x = rounded[i * 3];
      const y = rounded[i * 3 + 1];
      const z = rounded[i * 3 + 2];
      const key = Math.round(x * 1e5) + ',' + Math.round(y * 1e5) + ',' + Math.round(z * 1e5);
      let idx = lookup.get(key);
      if (idx === undefined) {
        idx = unique.length / 3;
        unique.push(x, y, z);
        lookup.set(key, idx);
      }
      remap[i] = idx;
    }
    const index = [];
    const oldIndex = box.index.array;
    for (let i = 0; i < oldIndex.length; i++) index.push(remap[oldIndex[i]]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(unique, 3));
    geo.setIndex(index);
    geo.computeVertexNormals();
    box.dispose();
    return geo;
  }

  const cubeGeometry = makeRoundedBoxGeometry(0.1, 3);

  /* ------------------------------------------------------------------ */
  /*  Stage root                                                        */
  /* ------------------------------------------------------------------ */

  const stage = new THREE.Group();
  stage.scale.setScalar(layout.stageScale);
  scene.add(stage);

  /* ------------------------------------------------------------------ */
  /*  Voxel heart — fine gem-block mosaic with a gilded vein            */
  /* ------------------------------------------------------------------ */

  const heartGroup = new THREE.Group();
  stage.add(heartGroup);

  const _pos = new THREE.Vector3();
  const _quat = new THREE.Quaternion();
  const _euler = new THREE.Euler();
  const _scale = new THREE.Vector3();
  const _mat = new THREE.Matrix4();

  function insideHeart(x, v, z) {
    const a = x * x + 2.25 * z * z + v * v - 1.0;
    const a3 = a * a * a;
    const v3 = v * v * v;
    return a3 - x * x * v3 - (9 / 80) * z * z * v3 <= 0;
  }

  const HEART_STOPS = [
    [0.0, '#32040e'],
    [0.09, '#4d0717'],
    [0.2, '#6d0a20'],
    [0.34, '#8f0f2b'],
    [0.48, '#ae1534'],
    [0.6, '#c61d3e'],
    [0.72, '#d9344e'],
    [0.82, '#e84f59'],
    [0.91, '#f06e63'],
    [1.0, '#ff927a']
  ];
  const HEART_STOP_COLORS = HEART_STOPS.map((s) => new THREE.Color(s[1]));

  function heartGradient(t) {
    t = clamp(t, 0, 1);
    for (let i = 0; i < HEART_STOPS.length - 1; i++) {
      const a = HEART_STOPS[i];
      const b = HEART_STOPS[i + 1];
      if (t <= b[0]) {
        const f = (t - a[0]) / (b[0] - a[0]);
        return HEART_STOP_COLORS[i].clone().lerp(HEART_STOP_COLORS[i + 1], f);
      }
    }
    return HEART_STOP_COLORS[HEART_STOP_COLORS.length - 1].clone();
  }

  const VEIN_POINTS = (function () {
    const arr = [];
    for (let i = 0; i <= 150; i++) {
      const u = i / 150;
      arr.push(
        -0.82 + 1.5 * u + 0.17 * Math.sin(u * Math.PI * 2 + 0.2),
        0.64 - 1.24 * u + 0.22 * Math.sin(u * Math.PI * 2 + 0.35)
      );
    }
    return arr;
  })();

  function veinDistance(x, y) {
    let best = 1e9;
    for (let i = 0; i < VEIN_POINTS.length; i += 2) {
      const dx = x - VEIN_POINTS[i];
      const dy = y - VEIN_POINTS[i + 1];
      const d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }

  function goldColorFor(h, tEff) {
    const c = new THREE.Color('#ffd88f').lerp(new THREE.Color('#eba94c'), h);
    c.lerp(new THREE.Color('#ffe7b0'), tEff * 0.35);
    return c;
  }

  function buildHeartVoxels() {
    const cells = [];
    const cellSet = new Set();
    let minIx = 99, maxIx = -99, minIv = 99, maxIv = -99, minIz = 99, maxIz = -99;
    for (let ix = -22; ix <= 22; ix++) {
      for (let iv = -22; iv <= 22; iv++) {
        for (let iz = -14; iz <= 14; iz++) {
          const x = ix * VOXEL;
          const v = iv * VOXEL + HEART_V_OFF;
          const z = iz * VOXEL;
          if (insideHeart(x, v, z)) {
            cells.push([ix, iv, iz]);
            cellSet.add(ix + ',' + iv + ',' + iz);
            if (ix < minIx) minIx = ix;
            if (ix > maxIx) maxIx = ix;
            if (iv < minIv) minIv = iv;
            if (iv > maxIv) maxIv = iv;
            if (iz < minIz) minIz = iz;
            if (iz > maxIz) maxIz = iz;
          }
        }
      }
    }

    const cy = ((minIv + maxIv) * 0.5) * VOXEL + HEART_V_OFF;
    const halfW = ((maxIx - minIx) * 0.5) * VOXEL;
    const halfH = ((maxIv - minIv) * 0.5) * VOXEL;
    const halfD = ((maxIz - minIz) * 0.5) * VOXEL;

    const neighborOffsets = [
      [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0]
    ];
    const groups = { satin: [], glazed: [], gold: [] };
    const baseCube = VOXEL * CUBE_FILL;
    const Y_AXIS = new THREE.Vector3(0, 1, 0);
    const TWIST = 0.145;

    for (let k = 0; k < cells.length; k++) {
      const ix = cells[k][0];
      const iv = cells[k][1];
      const iz = cells[k][2];
      const px = ix * VOXEL;
      const py = iv * VOXEL + HEART_V_OFF - cy;
      const pz = iz * VOXEL;
      const t = (iv - minIv) / (maxIv - minIv);
      const xN = px / halfW;
      const yN = py / halfH;
      const zN = pz / halfD;

      let ox = 0, oy = 0, oz = 0;
      let frontMissing = false;
      let topMissing = false;
      let primary = null;
      for (let n = 0; n < neighborOffsets.length; n++) {
        const off = neighborOffsets[n];
        if (!cellSet.has((ix + off[0]) + ',' + (iv + off[1]) + ',' + (iz + off[2]))) {
          ox += off[0];
          oy += off[1];
          oz += off[2];
          if (off[2] === 1) frontMissing = true;
          if (off[1] === 1) topMissing = true;
          if (!primary) primary = [off[0], off[1], off[2]];
        }
      }
      const surface = primary !== null;
      if (surface) {
        const nlen = Math.sqrt(ox * ox + oy * oy + oz * oz) || 1;
        ox /= nlen;
        oy /= nlen;
        oz /= nlen;
      }

      let horizMissing = 0;
      if (!cellSet.has((ix + 1) + ',' + iv + ',' + iz)) horizMissing++;
      if (!cellSet.has((ix - 1) + ',' + iv + ',' + iz)) horizMissing++;
      if (!cellSet.has(ix + ',' + (iv + 1) + ',' + iz)) horizMissing++;
      if (!cellSet.has(ix + ',' + (iv - 1) + ',' + iz)) horizMissing++;

      const h1 = hash3(ix + 3.1, iv - 1.7, iz + 7.3);
      const h2 = hash3(ix - 9.2, iv + 4.4, iz - 2.8);
      const h3 = hash3(ix + 17.3, iv + 5.9, iz - 13.1);
      const h4 = hash3(ix - 2.4, iv - 21.7, iz + 8.8);
      const h5 = hash3(ix + 31.2, iv - 4.6, iz + 19.3);
      const h6 = hash3(ix - 12.8, iv + 14.1, iz - 25.5);
      const h7 = hash3(ix + 7.7, iv + 27.3, iz + 3.9);
      const h8 = hash3(ix + 41.4, iv - 9.9, iz - 6.2);

      const noise = Math.sin(xN * 2.9 + yN * 2.1 + zN * 2.4 + 0.8) * 0.5
        + Math.sin(yN * 4.1 - xN * 2.5 - zN * 1.9 + 2.4) * 0.3
        + Math.sin((xN + yN) * 6.1 + zN * 1.3 + 0.3) * 0.2;

      const glowCore = Math.exp(-(
        Math.pow((xN + 0.15) / 0.72, 2) + Math.pow((yN - 0.24) / 0.6, 2)
      ));
      const sweep = 0.5 + 0.5 * Math.sin((xN * 1.15 - yN * 0.85) * 2.5 + 0.7 + zN * 0.55);
      const sweep2 = 0.5 + 0.5 * Math.sin((xN * 2.4 + yN * 1.3) * 1.7 - 1.1 + zN * 0.8);

      let tEff = 0.57 * t
        + 0.19 * (0.5 + 0.5 * yN)
        + 0.09 * (0.5 - 0.5 * xN)
        + 0.1 * sweep
        + 0.055 * sweep2
        + 0.085 * glowCore
        + 0.048 * noise;
      tEff = clamp(tEff, 0, 1);

      const dVein = frontMissing ? veinDistance(px, py) : 1.0;
      const veinVal = frontMissing ? Math.exp(-(dVein / 0.062) * (dVein / 0.062)) : 0;

      let goldChance = 0.008;
      if (t > 0.88) goldChance += (t - 0.88) * 0.38;
      if (frontMissing && iv >= minIv + 2) goldChance += 0.56 * veinVal;
      const isGold = surface && h2 < goldChance;
      const glazed = !isGold && surface && h5 < (0.2 + 0.22 * sweep + 0.12 * tEff);

      let push = 0;
      let jx = 0, jy = 0, jz = 0;
      if (surface) {
        push = 0.005 + 0.021 * (0.5 + 0.5 * noise) + (isGold ? 0.012 : 0) + (glazed ? 0.003 : 0);
        jx = (h6 - 0.5) * 0.013;
        jy = (h7 - 0.5) * 0.013;
        jz = (h8 - 0.5) * 0.013;
      }

      let scaleMult = surface ? (0.88 + 0.15 * h3) : 0.95;
      if (isGold) scaleMult *= 1.035;
      else if (glazed) scaleMult *= 1.006;
      let scale = baseCube * scaleMult;

      const rim = surface && horizMissing > 0;
      const fringe = !isGold && rim && h4 < (t > 0.35 ? 0.25 : 0.13) && t > 0.035;
      if (fringe) scale *= 0.8;

      const sliceYaw = TWIST * yN + 0.022 * Math.sin(yN * 3.4 + 0.5);
      const cyaw = Math.cos(sliceYaw);
      const syaw = Math.sin(sliceYaw);

      const warpY = 0.011 * Math.sin(xN * 3.1 + zN * 2.3 + yN * 1.4 + 0.8)
        + 0.005 * Math.sin(xN * 5.7 - zN * 1.3 + 1.9);
      const rawX = px + ox * push + jx;
      const rawY = py + oy * push + jy + warpY;
      const rawZ = pz + oz * push + jz;
      const pos = new THREE.Vector3(
        rawX * cyaw + rawZ * syaw,
        rawY,
        -rawX * syaw + rawZ * cyaw
      );
      const rnx = ox * cyaw + oz * syaw;
      const rny = oy;
      const rnz = -ox * syaw + oz * cyaw;
      let rPrimary = null;
      if (primary) {
        rPrimary = [
          primary[0] * cyaw + primary[2] * syaw,
          primary[1],
          -primary[0] * syaw + primary[2] * cyaw
        ];
      }

      const jitterQ = new THREE.Quaternion();
      if (surface) {
        const rj = isGold ? 1.25 : 1;
        jitterQ.setFromEuler(_euler.set(
          (h6 - 0.5) * 0.09 * rj,
          (h7 - 0.5) * 0.09 * rj,
          (h8 - 0.5) * 0.09 * rj
        ));
      }
      const yawQ = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, sliceYaw);
      const quat = yawQ.multiply(jitterQ);

      let color;
      if (isGold) {
        color = goldColorFor(h4, tEff).convertSRGBToLinear();
      } else {
        color = heartGradient(tEff);
        const tone = (h1 - 0.5) * 0.052 + noise * 0.028 + (frontMissing ? 0.006 : -0.013) - (iz - maxIz) * 0.0022;
        const hShift = 0.013 * (t - 0.5) - 0.006 * xN + (sweep - 0.5) * 0.009;
        const sShift = 0.015 + (glazed ? 0.05 : 0) + (sweep - 0.5) * 0.035;
        color.offsetHSL(hShift, sShift, tone + (glazed ? 0.018 : 0));
        color.convertSRGBToLinear();
      }

      groups[isGold ? 'gold' : (glazed ? 'glazed' : 'satin')].push({
        ix: ix, iv: iv, iz: iz,
        pos: pos, quat: quat, scale: scale, color: color,
        normal: [rnx, rny, rnz], primary: rPrimary,
        front: frontMissing, top: topMissing, surface: surface,
        t: t, tEff: tEff, sweep: sweep, glowCore: glowCore,
        vein: veinVal, noise: noise, dVein: dVein, layer: iz - maxIz,
        isGold: isGold, glazed: glazed
      });

      if (fringe) {
        const count = 2 + (h6 > 0.5 ? 1 : 0);
        const zSide = pz >= 0 ? 1 : -1;
        for (let m = 0; m < count; m++) {
          const mh6 = hash3(ix * 3.1 + m * 5.7 + 1.3, iv + 1.9 * m - 0.7, iz - 2.3 * m + 2.1);
          const mh7 = hash3(ix - 4.4 * m + 6.2, iv + 7.1 + m * 2.2, iz + 5.9 - 1.4 * m);
          const mxOff = (mh6 - 0.5) * 0.8 * VOXEL;
          const myOff = (mh7 - 0.5) * 0.8 * VOXEL;
          const mzOff = zSide * (m === 0 ? 0.34 : -0.26) * VOXEL + (mh6 - 0.5) * 0.24 * VOXEL;
          const mrx = px + mxOff;
          const mry = py + myOff;
          const mrz = pz + mzOff;
          const mScale = baseCube * (0.42 + 0.24 * mh7) * (m === 0 ? 1 : 0.9);
          const mGold = m === 0 && mh7 < 0.24 && t > 0.3;
          const mColor = mGold
            ? goldColorFor(mh6, tEff).convertSRGBToLinear()
            : color.clone().lerp(new THREE.Color(1, 1, 1), 0.035);
          const mQ = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, sliceYaw)
            .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(
              (mh6 - 0.5) * 0.3, (mh7 - 0.5) * 0.3, (mh6 - 0.5) * 0.3
            )));
          const mGroup = mGold ? 'gold' : (glazed ? 'glazed' : 'satin');
          groups[mGroup].push({
            ix: ix, iv: iv, iz: iz,
            pos: new THREE.Vector3(mrx * cyaw + mrz * syaw, mry, -mrx * syaw + mrz * cyaw),
            quat: mQ, scale: mScale, color: mColor,
            normal: [rnx, rny, rnz], primary: rPrimary,
            front: frontMissing, top: topMissing, surface: true,
            t: t, tEff: tEff, sweep: sweep, glowCore: glowCore,
            vein: veinVal, noise: noise, dVein: dVein, layer: iz - maxIz,
            isGold: mGold, glazed: glazed && !mGold, mini: true
          });
        }
      }
    }

    const all = groups.satin.concat(groups.glazed, groups.gold);
    const surfaceEntries = all.filter(function (e) { return e.surface; });
    const frontEntries = surfaceEntries.filter(function (e) { return e.front; });

    return {
      groups: groups,
      all: all,
      surface: surfaceEntries,
      front: frontEntries,
      count: cells.length,
      totalBlocks: all.length,
      minIv: minIv, maxIv: maxIv, minIx: minIx, maxIx: maxIx, minIz: minIz, maxIz: maxIz,
      cy: cy, halfW: halfW, halfH: halfH, halfD: halfD
    };
  }

  const heartVoxels = buildHeartVoxels();

  const heartMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.42,
    metalness: 0.05
  });

  const glazedHeartMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.16,
    metalness: 0.12
  });

  const goldAccentMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.24,
    metalness: 0.48,
    emissive: linColor('#ff9a3a'),
    emissiveIntensity: 0.16
  });

  const microMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.24,
    metalness: 0.3,
    emissive: linColor('#ff9a45'),
    emissiveIntensity: 0.11
  });

  function createEntryMesh(material, entries) {
    const mesh = new THREE.InstancedMesh(cubeGeometry, material, entries.length);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const sVec = new THREE.Vector3();
    const m = new THREE.Matrix4();
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      sVec.set(e.scale, e.scale, e.scale);
      m.compose(e.pos, e.quat, sVec);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, e.color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    return mesh;
  }

  const heartMesh = createEntryMesh(heartMaterial, heartVoxels.groups.satin);
  const glazedMesh = createEntryMesh(glazedHeartMaterial, heartVoxels.groups.glazed);
  const goldAccentMesh = createEntryMesh(goldAccentMaterial, heartVoxels.groups.gold);
  heartGroup.add(heartMesh);
  heartGroup.add(glazedMesh);
  heartGroup.add(goldAccentMesh);

  /* ---- assembly entrance animation ---- */

  const assembleRand = mulberry32(20261217);

  function makeAssembly(mesh, entries) {
    const items = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const dir = new THREE.Vector3(
        assembleRand() - 0.5,
        assembleRand() - 0.38,
        assembleRand() - 0.5
      ).normalize();
      if (dir.dot(e.pos) < 0) dir.negate();
      dir.x += e.normal[0] * 0.3;
      dir.y += e.normal[1] * 0.3;
      dir.z += e.normal[2] * 0.3;
      dir.normalize();
      const dist = 3.4 + assembleRand() * 4.8;
      const start = e.pos.clone().addScaledVector(dir, dist);
      items.push({
        target: e.pos.clone(),
        targetQ: e.quat.clone(),
        baseScale: e.scale,
        start: start,
        swirl: new THREE.Vector3(
          (assembleRand() - 0.5) * 1.6,
          (assembleRand() - 0.5) * 1.2,
          (assembleRand() - 0.5) * 1.6
        ),
        startQ: new THREE.Quaternion().setFromEuler(new THREE.Euler(
          (assembleRand() - 0.5) * 5.2,
          (assembleRand() - 0.5) * 5.2,
          (assembleRand() - 0.5) * 5.2
        )),
        delay: 0.12 + assembleRand() * 0.6 + (1 - e.tEff) * 0.08,
        dur: 1.12 + assembleRand() * 0.3
      });
    }
    return { mesh: mesh, items: items };
  }

  const assemblies = [
    makeAssembly(heartMesh, heartVoxels.groups.satin),
    makeAssembly(glazedMesh, heartVoxels.groups.glazed),
    makeAssembly(goldAccentMesh, heartVoxels.groups.gold)
  ];

  function setAssemblyFinal(asm) {
    for (let i = 0; i < asm.items.length; i++) {
      const it = asm.items[i];
      _scale.set(it.baseScale, it.baseScale, it.baseScale);
      _mat.compose(it.target, it.targetQ, _scale);
      asm.mesh.setMatrixAt(i, _mat);
    }
    asm.mesh.instanceMatrix.needsUpdate = true;
  }

  function updateAssembly(asm, t) {
    const items = asm.items;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const raw = clamp((t - it.delay) / it.dur, 0, 1);
      const e = easeOutQuint(raw);
      const inv = 1 - e;
      const arc = Math.sin(Math.PI * e);
      _pos.set(
        it.start.x * inv + it.target.x * e + it.swirl.x * arc,
        it.start.y * inv + it.target.y * e + it.swirl.y * arc,
        it.start.z * inv + it.target.z * e + it.swirl.z * arc
      );
      _quat.copy(it.startQ).slerp(it.targetQ, e);
      const sc = it.baseScale * (raw <= 0 ? 0.0001 : 0.14 + 0.86 * e);
      _scale.set(sc, sc, sc);
      _mat.compose(_pos, _quat, _scale);
      asm.mesh.setMatrixAt(i, _mat);
    }
    asm.mesh.instanceMatrix.needsUpdate = true;
  }

  let assemblyDone = reducedMotion;
  if (assemblyDone) {
    for (let i = 0; i < assemblies.length; i++) setAssemblyFinal(assemblies[i]);
  }

  /* ---- weighted sampling over surface blocks ---- */

  function weightedPicker(items, weightFn) {
    const cumulative = new Float64Array(items.length);
    let total = 0;
    for (let i = 0; i < items.length; i++) {
      total += Math.max(0.0001, weightFn(items[i]));
      cumulative[i] = total;
    }
    return function (rng) {
      const r = rng() * total;
      let lo = 0;
      let hi = cumulative.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cumulative[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      return items[lo];
    };
  }

  function tangentBasis(n) {
    const ax = Math.abs(n[0]);
    const ay = Math.abs(n[1]);
    const az = Math.abs(n[2]);
    let ux = 0, uy = 0, uz = 0;
    if (az >= ax && az >= ay) { ux = 1; } else if (ay >= ax) { ux = 1; } else { uy = 1; }
    let t1x = n[1] * uz - n[2] * uy;
    let t1y = n[2] * ux - n[0] * uz;
    let t1z = n[0] * uy - n[1] * ux;
    const l1 = Math.hypot(t1x, t1y, t1z) || 1;
    t1x /= l1; t1y /= l1; t1z /= l1;
    const t2x = n[1] * t1z - n[2] * t1y;
    const t2y = n[2] * t1x - n[0] * t1z;
    const t2z = n[0] * t1y - n[1] * t1x;
    return [[t1x, t1y, t1z], [t2x, t2y, t2z]];
  }

  /* ---- micro crystal crumbs clinging to the blocks ---- */

  const microRand = mulberry32(55123);
  const microItems = [];

  (function buildMicroCubes() {
    const pickSeed = weightedPicker(heartVoxels.surface, function (e) {
      if (e.front) {
        return 0.55 + 5.4 * e.vein + 2.3 * Math.max(0, e.tEff - 0.65) + 1.3 * e.glowCore + 0.8 * e.sweep;
      }
      if (e.top) return 0.45 + 1.5 * e.t;
      return 0.14 + 0.25 * e.t;
    });

    const goldHexes = ['#ffe2a8', '#ffd07c', '#f0b15a', '#ffedc4'];
    const blushHexes = ['#ffd2bd', '#ffe6d3', '#ffc1a8'];
    const coralHexes = ['#ff9d86', '#f77f74'];
    const goldLin = goldHexes.map(linColor);
    const blushLin = blushHexes.map(linColor);
    const coralLin = coralHexes.map(linColor);

    function spawn(entry, anchor, offsetMin, offsetSpread, sizeMin, sizeSpread) {
      const n = entry.primary;
      const basis = tangentBasis(n);
      const t1 = basis[0];
      const t2 = basis[1];
      const off1 = (microRand() - 0.5) * 2 * offsetSpread + offsetMin[0];
      const off2 = (microRand() - 0.5) * 2 * offsetSpread + offsetMin[1];
      const size = sizeMin + Math.pow(microRand(), 1.55) * sizeSpread;
      const out = size * 0.12 + microRand() * 0.016;
      const pos = new THREE.Vector3(
        anchor.x + t1[0] * off1 + t2[0] * off2 + n[0] * out,
        anchor.y + t1[1] * off1 + t2[1] * off2 + n[1] * out,
        anchor.z + t1[2] * off1 + t2[2] * off2 + n[2] * out
      );
      const pick = microRand();
      let color;
      if (pick < 0.58) color = goldLin[Math.floor(microRand() * goldLin.length)];
      else if (pick < 0.85) color = blushLin[Math.floor(microRand() * blushLin.length)];
      else color = coralLin[Math.floor(microRand() * coralLin.length)];
      microItems.push({
        pos: pos,
        rx: microRand() * TAU, ry: microRand() * TAU, rz: microRand() * TAU,
        sx: (microRand() - 0.5) * 0.8, sy: (microRand() - 0.5) * 1.0, sz: (microRand() - 0.5) * 0.8,
        size: size,
        phase: microRand() * TAU,
        twSpeed: 1.2 + microRand() * 2.2,
        color: color
      });
    }

    const SEEDS = 54;
    for (let s = 0; s < SEEDS; s++) {
      const e = pickSeed(microRand);
      const n = e.primary;
      const basis = tangentBasis(n);
      const t1 = basis[0];
      const t2 = basis[1];
      const faceJ = 0.36 * VOXEL;
      const seedAnchor = new THREE.Vector3(
        e.pos.x + n[0] * (e.scale * 0.5) + t1[0] * (microRand() - 0.5) * 2 * faceJ + t2[0] * (microRand() - 0.5) * 2 * faceJ,
        e.pos.y + n[1] * (e.scale * 0.5) + t1[1] * (microRand() - 0.5) * 2 * faceJ + t2[1] * (microRand() - 0.5) * 2 * faceJ,
        e.pos.z + n[2] * (e.scale * 0.5) + t1[2] * (microRand() - 0.5) * 2 * faceJ + t2[2] * (microRand() - 0.5) * 2 * faceJ
      );
      const count = 2 + Math.floor(microRand() * 4);
      for (let i = 0; i < count; i++) {
        spawn(e, seedAnchor, [0, 0], 0.052, 0.015, 0.027);
      }
    }
    for (let i = 0; i < 30; i++) {
      const e = pickSeed(microRand);
      const n = e.primary;
      const basis = tangentBasis(n);
      const t1 = basis[0];
      const t2 = basis[1];
      const faceJ = 0.38 * VOXEL;
      const anchor = new THREE.Vector3(
        e.pos.x + n[0] * (e.scale * 0.5) + t1[0] * (microRand() - 0.5) * 2 * faceJ + t2[0] * (microRand() - 0.5) * 2 * faceJ,
        e.pos.y + n[1] * (e.scale * 0.5) + t1[1] * (microRand() - 0.5) * 2 * faceJ + t2[1] * (microRand() - 0.5) * 2 * faceJ,
        e.pos.z + n[2] * (e.scale * 0.5) + t1[2] * (microRand() - 0.5) * 2 * faceJ + t2[2] * (microRand() - 0.5) * 2 * faceJ
      );
      spawn(e, anchor, [0, 0], 0.011, 0.014, 0.033);
    }
  })();

  const microMesh = new THREE.InstancedMesh(cubeGeometry, microMaterial, microItems.length);
  microMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  microMesh.frustumCulled = false;
  microMesh.castShadow = false;
  microMesh.receiveShadow = false;
  for (let i = 0; i < microItems.length; i++) {
    microMesh.setColorAt(i, microItems[i].color);
    microMesh.setMatrixAt(i, _mat.identity());
  }
  if (microMesh.instanceColor) microMesh.instanceColor.needsUpdate = true;
  heartGroup.add(microMesh);

  function updateMicroCubes(t) {
    const intro = reducedMotion ? 1 : smooth(clamp((t - 1.55) / 1.25, 0, 1));
    for (let i = 0; i < microItems.length; i++) {
      const it = microItems[i];
      const sc = intro <= 0 ? 0.0001 : it.size * intro * (0.86 + 0.14 * Math.sin(t * it.twSpeed + it.phase));
      _euler.set(it.rx + t * it.sx, it.ry + t * it.sy, it.rz + t * it.sz);
      _quat.setFromEuler(_euler);
      _scale.set(sc, sc, sc);
      _mat.compose(it.pos, _quat, _scale);
      microMesh.setMatrixAt(i, _mat);
    }
    microMesh.instanceMatrix.needsUpdate = true;
  }

  /* ---- fine golden dust resting on the heart surface ---- */

  const surfaceDustItems = [];
  (function buildSurfaceDust() {
    const dustR = mulberry32(80881);
    const pickDust = weightedPicker(heartVoxels.surface, function (e) {
      if (e.front) {
        return 0.9 + 5.6 * e.vein + 2.4 * Math.max(0, e.tEff - 0.6) + 1.0 * e.glowCore + 0.8 * e.sweep;
      }
      if (e.top) return 0.5 + 1.5 * e.t;
      return 0.2 + 0.45 * e.t;
    });
    const hexes = ['#ffe1a4', '#ffd07c', '#ffc164', '#fff0cb', '#ffbd9a', '#ffcfb8', '#fff5df'];
    const weights = [0.22, 0.22, 0.16, 0.14, 0.1, 0.09, 0.07];
    const palette = hexes.map(linColor);
    function pickColor() {
      let r = dustR();
      let acc = 0;
      for (let i = 0; i < weights.length; i++) {
        acc += weights[i];
        if (r <= acc) return palette[i];
      }
      return palette[0];
    }
    const COUNT = 1180;
    let starsLeft = 13;
    for (let i = 0; i < COUNT; i++) {
      const e = pickDust(dustR);
      const n = e.primary;
      const basis = tangentBasis(n);
      const t1 = basis[0];
      const t2 = basis[1];
      const j1 = (dustR() - 0.5) * 0.92 * VOXEL;
      const j2 = (dustR() - 0.5) * 0.92 * VOXEL;
      const out = e.scale * 0.5 + 0.005 + dustR() * 0.016;
      const isStar = starsLeft > 0 && dustR() < 0.011;
      if (isStar) starsLeft--;
      let size;
      let alpha;
      if (isStar) {
        size = 9.5 + dustR() * 4.5;
        alpha = 0.86 + dustR() * 0.14;
      } else if (dustR() < 0.075) {
        size = 4.4 + dustR() * 2.8;
        alpha = 0.55 + dustR() * 0.4;
      } else {
        size = 1.45 + Math.pow(dustR(), 1.9) * 3.2;
        alpha = 0.32 + dustR() * 0.58;
      }
      const col = pickColor();
      surfaceDustItems.push({
        bx: e.pos.x + n[0] * out + t1[0] * j1 + t2[0] * j2,
        by: e.pos.y + n[1] * out + t1[1] * j1 + t2[1] * j2,
        bz: e.pos.z + n[2] * out + t1[2] * j1 + t2[2] * j2,
        nx: n[0], ny: n[1], nz: n[2],
        t1x: t1[0], t1y: t1[1], t1z: t1[2],
        t2x: t2[0], t2y: t2[1], t2z: t2[2],
        driftAmp: 0.006 + dustR() * 0.02,
        driftSpeed: 0.4 + dustR() * 0.8,
        hover: dustR() * 0.018,
        size: size,
        alpha: alpha,
        phase: dustR() * TAU,
        twSpeed: 1.6 + dustR() * 3.8,
        star: isStar ? 1 : 0,
        color: col
      });
    }
  })();

  /* ------------------------------------------------------------------ */
  /*  Halo sprites                                                      */
  /* ------------------------------------------------------------------ */

  function makeGlowTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = ((x + 0.5) / size) * 2 - 1;
        const ny = ((y + 0.5) / size) * 2 - 1;
        const r = Math.sqrt(nx * nx + ny * ny);
        let a = Math.pow(Math.max(0, 1 - r * r), 2.7);
        a = a * 0.82 + Math.exp(-r * r * 8.5) * 0.2;
        if (r >= 1) a = 0;
        const dither = (Math.random() - 0.5) * 3.2;
        const idx = (y * size + x) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = clamp(Math.round(a * 255 + dither), 0, 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  const glowTexture = makeGlowTexture();
  const haloGroup = new THREE.Group();
  stage.add(haloGroup);

  const haloOuter = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: linColor('#ff9a68'),
      transparent: true,
      opacity: 0.18,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      toneMapped: false
    })
  );
  haloOuter.position.set(0, 0.02, -2.3);
  haloOuter.scale.set(10.6, 9.4, 1);
  haloGroup.add(haloOuter);

  const haloInner = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: linColor('#ff5f72'),
      transparent: true,
      opacity: 0.1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      toneMapped: false
    })
  );
  haloInner.position.set(0, -0.04, -1.3);
  haloInner.scale.set(5.0, 4.7, 1);
  haloGroup.add(haloInner);

  function makeRingTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = ((x + 0.5) / size) * 2 - 1;
        const ny = ((y + 0.5) / size) * 2 - 1;
        const r = Math.sqrt(nx * nx + ny * ny);
        let a = Math.exp(-Math.pow((r - 0.72) / 0.03, 2)) * 0.95
          + Math.exp(-Math.pow((r - 0.72) / 0.095, 2)) * 0.14;
        if (r > 1) a = 0;
        a *= smooth(clamp((1.0 - r) / 0.06, 0, 1));
        const dither = (Math.random() - 0.5) * 3.0;
        const idx = (y * size + x) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = clamp(Math.round(a * 255 + dither), 0, 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  const ringTexture = makeRingTexture();
  const beatRing = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: ringTexture,
      color: linColor('#ffb58a'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      toneMapped: false
    })
  );
  beatRing.position.set(0, 0, -0.85);
  beatRing.scale.set(3.3, 3.1, 1);
  haloGroup.add(beatRing);

  let heartBeat = 0;

  /* ------------------------------------------------------------------ */
  /*  Lights (follow the camera so every angle stays flattering)        */
  /* ------------------------------------------------------------------ */

  const hemiLight = new THREE.HemisphereLight(linColor('#ffe2cd'), linColor('#42121f'), 0.52);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(linColor('#fff0dd'), 1.12);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.left = -2.1;
  keyLight.shadow.camera.right = 2.1;
  keyLight.shadow.camera.top = 2.1;
  keyLight.shadow.camera.bottom = -2.1;
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 20;
  keyLight.shadow.bias = -0.0007;
  keyLight.shadow.radius = 2.5;
  scene.add(keyLight);
  scene.add(keyLight.target);

  const fillLight = new THREE.DirectionalLight(linColor('#ff8d80'), 0.32);
  scene.add(fillLight);
  scene.add(fillLight.target);

  const rimLight = new THREE.DirectionalLight(linColor('#ffb05e'), 0.82);
  scene.add(rimLight);
  scene.add(rimLight.target);

  const keyOffset = new THREE.Vector3(-3.4, 4.6, 2.2);
  const fillOffset = new THREE.Vector3(3.8, -1.1, 2.6);
  const rimOffset = new THREE.Vector3(2.9, 2.1, -4.2);
  const lightOrigin = new THREE.Vector3(0, 0, 0);

  const _lightOffset = new THREE.Vector3();

  function updateLights(t) {
    const sway = reducedMotion ? 0 : 1;
    _lightOffset.set(
      keyOffset.x + Math.sin(t * 0.33) * 0.55 * sway,
      keyOffset.y + Math.cos(t * 0.27) * 0.3 * sway,
      keyOffset.z
    );
    keyLight.position.copy(_lightOffset).applyQuaternion(camera.quaternion).add(camera.position);
    keyLight.target.position.copy(lightOrigin);

    _lightOffset.set(
      fillOffset.x + Math.sin(t * 0.23 + 1.3) * 0.4 * sway,
      fillOffset.y,
      fillOffset.z
    );
    fillLight.position.copy(_lightOffset).applyQuaternion(camera.quaternion).add(camera.position);
    fillLight.target.position.copy(lightOrigin);

    _lightOffset.set(
      rimOffset.x + Math.sin(t * 0.29 + 0.5) * 0.5 * sway,
      rimOffset.y,
      rimOffset.z
    );
    rimLight.position.copy(_lightOffset).applyQuaternion(camera.quaternion).add(camera.position);
    rimLight.target.position.copy(lightOrigin);
    rimLight.intensity = 0.82 + Math.sin(t * 0.5) * 0.06 * sway;
  }

  /* ------------------------------------------------------------------ */
  /*  Golden silk dust — organic braided wisps around the heart         */
  /* ------------------------------------------------------------------ */

  const planeDefs = [
    {
      tiltX: 1.16, tiltZ: -0.54, tiltY: 0.08, radius: 1.82, speed: 0.34, precess: 0.042,
      twistK: 3, twistAmp: 0.062, twistSpeed: 0.36, twistPhase: 0.3,
      rWobA: 0.045, rWobB: 0.028, rWobPh1: 0.4, rWobPh2: 1.9,
      clusters: 6, dustPer: 58, midPer: 9, cubesPer: 4, scatter: 48, seed: 101
    },
    {
      tiltX: 1.29, tiltZ: 0.57, tiltY: -0.26, radius: 1.69, speed: -0.29, precess: -0.036,
      twistK: 2, twistAmp: 0.056, twistSpeed: -0.31, twistPhase: 1.7,
      rWobA: 0.05, rWobB: 0.03, rWobPh1: 2.4, rWobPh2: 0.7,
      clusters: 6, dustPer: 58, midPer: 9, cubesPer: 4, scatter: 42, seed: 202
    },
    {
      tiltX: 0.64, tiltZ: 0.13, tiltY: 0.48, radius: 2.02, speed: 0.24, precess: 0.03,
      twistK: 4, twistAmp: 0.045, twistSpeed: 0.27, twistPhase: 3.1,
      rWobA: 0.038, rWobB: 0.022, rWobPh1: 4.1, rWobPh2: 2.2,
      clusters: 5, dustPer: 52, midPer: 8, cubesPer: 4, scatter: 38, seed: 303
    }
  ];

  const GOLD_HEX = ['#ffd587', '#ffc15f', '#f3a947', '#ffe4ae', '#e89a3f', '#ffad86'];
  const GOLD_WEIGHTS = [0.23, 0.22, 0.14, 0.15, 0.1, 0.16];
  const GOLD_LIN = GOLD_HEX.map(linColor);

  function pickGoldIndex(rng) {
    let r = rng();
    let acc = 0;
    for (let i = 0; i < GOLD_WEIGHTS.length; i++) {
      acc += GOLD_WEIGHTS[i];
      if (r <= acc) return i;
    }
    return 0;
  }

  function randn(rng) {
    let u = 0;
    let v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  }

  function prepPlane(def, index) {
    def.cosX = Math.cos(def.tiltX);
    def.sinX = Math.sin(def.tiltX);
    def.cosZ = Math.cos(def.tiltZ);
    def.sinZ = Math.sin(def.tiltZ);
    def.index = index;
    return def;
  }
  planeDefs.forEach(prepPlane);
  const planes = planeDefs;

  function orbitPoint(pl, theta, rOff, nOff, t, out) {
    const wob = 1
      + pl.rWobA * Math.sin(2 * theta + pl.rWobPh1 + t * 0.11)
      + pl.rWobB * Math.sin(3 * theta + pl.rWobPh2 - t * 0.08);
    const r = pl.radius * wob + rOff;
    const px = Math.cos(theta) * r;
    const pz = Math.sin(theta) * r;
    const y1 = nOff * pl.cosX - pz * pl.sinX;
    const z1 = nOff * pl.sinX + pz * pl.cosX;
    const x2 = px * pl.cosZ - y1 * pl.sinZ;
    const y2 = px * pl.sinZ + y1 * pl.cosZ;
    const yaw = pl.tiltY + t * pl.precess;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    out.set(x2 * cy + z1 * sy, y2, -x2 * sy + z1 * cy);
    return out;
  }

  function wispOffset(g, spread) {
    // negative g trails behind the wisp head (opposite travel direction)
    let behind = -g;
    if (behind > 0) {
      behind = Math.min(behind, 4.2) * spread * 2.55;
    } else {
      behind = Math.max(behind, -2.2) * spread * 0.55;
    }
    const tailNorm = clamp(behind / (4.2 * spread * 2.55), 0, 1);
    return { behind: behind, tailNorm: tailNorm };
  }

  const orbitRand = mulberry32(77031);
  const orbitCubes = [];
  const sparkles = [];
  let heroBudget = 15;

  planes.forEach(function (pl, pi) {
    pl.clustersData = [];
    for (let ci = 0; ci < pl.clusters; ci++) {
      const baseTheta = (ci / pl.clusters) * TAU + (orbitRand() - 0.5) * 0.36 + pi * 0.7;
      const speedJ = pl.speed * (0.86 + orbitRand() * 0.28);
      const spread = 0.056 + orbitRand() * 0.032;
      const cluster = {
        plane: pl,
        index: ci,
        theta0: baseTheta,
        omega: speedJ,
        spread: spread,
        twistPhase: pl.twistPhase + orbitRand() * 1.6,
        sizeMul: 0.78 + orbitRand() * 0.5,
        alphaMul: 0.78 + orbitRand() * 0.32,
        seed: orbitRand() * 1000
      };
      pl.clustersData.push(cluster);
      const trailSign = -Math.sign(cluster.omega);

      for (let i = 0; i < pl.dustPer; i++) {
        const w = wispOffset(randn(orbitRand), spread);
        const braided = orbitRand() < 0.86;
        const strand = orbitRand() < 0.5 ? -1 : 1;
        const gi = pickGoldIndex(orbitRand);
        sparkles.push({
          kind: 'orbit',
          plane: pl,
          cluster: cluster,
          dTheta: trailSign * w.behind,
          baseR: (orbitRand() - 0.5) * 0.05 + (orbitRand() - 0.5) * 0.03,
          baseN: randn(orbitRand) * 0.036,
          strand: strand,
          braid: braided ? 0.78 + orbitRand() * 0.42 : (orbitRand() - 0.5) * 0.5,
          twistOff: (orbitRand() - 0.5) * 0.22,
          seed: orbitRand() * TAU,
          driftAmp: 0.01 + orbitRand() * 0.018,
          driftSpeed: 0.45 + orbitRand() * 0.55,
          size: (1.9 + Math.pow(orbitRand(), 2.1) * 4.8) * cluster.sizeMul * (0.74 + 0.42 * (1 - w.tailNorm)),
          alpha: (0.33 + orbitRand() * 0.55) * cluster.alphaMul * (1 - 0.42 * w.tailNorm),
          phase: orbitRand() * TAU,
          twSpeed: 1.4 + orbitRand() * 3.6,
          star: 0,
          color: GOLD_LIN[gi]
        });
      }

      for (let i = 0; i < pl.midPer; i++) {
        const w = wispOffset(randn(orbitRand) * 0.86, spread);
        const strand = orbitRand() < 0.5 ? -1 : 1;
        const hero = heroBudget > 0 && orbitRand() < 0.15;
        if (hero) heroBudget--;
        const gi = pickGoldIndex(orbitRand);
        sparkles.push({
          kind: 'orbit',
          plane: pl,
          cluster: cluster,
          dTheta: trailSign * w.behind,
          baseR: (orbitRand() - 0.5) * 0.045,
          baseN: randn(orbitRand) * 0.032,
          strand: strand,
          braid: 0.8 + orbitRand() * 0.35,
          twistOff: (orbitRand() - 0.5) * 0.14,
          seed: orbitRand() * TAU,
          driftAmp: 0.012 + orbitRand() * 0.02,
          driftSpeed: 0.35 + orbitRand() * 0.5,
          size: hero ? (11 + orbitRand() * 6) : (4.8 + Math.pow(orbitRand(), 1.4) * 5.2) * cluster.sizeMul,
          alpha: (0.66 + orbitRand() * 0.32) * cluster.alphaMul * (1 - 0.38 * w.tailNorm),
          phase: orbitRand() * TAU,
          twSpeed: 2.0 + orbitRand() * 3.8,
          star: hero ? 1 : 0,
          color: GOLD_LIN[gi]
        });
      }

      for (let i = 0; i < pl.cubesPer; i++) {
        const gauss = (orbitRand() + orbitRand() + orbitRand() - 1.5) / 1.5;
        const w = wispOffset(gauss * 1.2, spread);
        const strand = orbitRand() < 0.5 ? -1 : 1;
        const big = orbitRand() < 0.2;
        orbitCubes.push({
          plane: pl,
          cluster: cluster,
          dTheta: trailSign * w.behind,
          baseR: (orbitRand() - 0.5) * 0.04,
          baseN: (orbitRand() - 0.5) * 0.035,
          strand: strand,
          braid: 0.85 + orbitRand() * 0.25,
          twistOff: (orbitRand() - 0.5) * 0.12,
          seed: orbitRand() * TAU,
          driftAmp: 0.014 + orbitRand() * 0.018,
          driftSpeed: 0.35 + orbitRand() * 0.45,
          size: (0.015 + Math.pow(orbitRand(), 1.8) * 0.036) * (big ? 1.25 : 1),
          phase: orbitRand() * TAU,
          twSpeed: 1.3 + orbitRand() * 2.6,
          rx: orbitRand() * TAU,
          ry: orbitRand() * TAU,
          rz: orbitRand() * TAU,
          sx: (orbitRand() - 0.5) * 0.9,
          sy: (orbitRand() - 0.5) * 1.1,
          sz: (orbitRand() - 0.5) * 0.9,
          color: GOLD_LIN[pickGoldIndex(orbitRand)]
        });
      }
    }

    for (let i = 0; i < pl.scatter; i++) {
      const strand = orbitRand() < 0.5 ? -1 : 1;
      const isStar = orbitRand() < 0.04 && heroBudget > 0;
      if (isStar) heroBudget--;
      sparkles.push({
        kind: 'scatter',
        plane: pl,
        cluster: null,
        theta0: orbitRand() * TAU,
        omega: pl.speed * (0.74 + orbitRand() * 0.52),
        baseR: (orbitRand() - 0.5) * 0.24,
        baseN: randn(orbitRand) * 0.15,
        strand: strand,
        braid: 0.35 + orbitRand() * 0.62,
        twistOff: orbitRand() * TAU,
        seed: orbitRand() * TAU,
        dTheta: 0,
        driftAmp: 0.035 + orbitRand() * 0.05,
        driftSpeed: 0.25 + orbitRand() * 0.45,
        size: isStar ? (9.5 + orbitRand() * 5) : (2.0 + Math.pow(orbitRand(), 1.8) * 5.0),
        alpha: (0.24 + orbitRand() * 0.44) * (isStar ? 1.3 : 1),
        phase: orbitRand() * TAU,
        twSpeed: 1.1 + orbitRand() * 2.8,
        star: isStar ? 1 : 0,
        color: GOLD_LIN[pickGoldIndex(orbitRand)]
      });
    }
  });

  function particleOrbitPos(item, t, out) {
    const pl = item.plane;
    let theta;
    let centerTheta;
    if (item.cluster) {
      const c = item.cluster;
      centerTheta = c.theta0 + c.omega * t;
      theta = centerTheta + item.dTheta + 0.02 * Math.sin(t * 0.55 + item.seed);
    } else {
      centerTheta = item.theta0 + item.omega * t;
      theta = centerTheta + 0.035 * Math.sin(t * 0.4 + item.seed);
    }
    const driftA = Math.sin(centerTheta * 2.0 + pl.rWobPh1 + t * 0.27 + item.seed) * item.driftAmp;
    const driftB = Math.cos(centerTheta * 2.0 + pl.rWobPh2 * 1.7 - t * 0.21 + item.seed) * item.driftAmp * 0.8;
    const twistArg = pl.twistK * theta
      + (item.cluster ? item.cluster.twistPhase : 0)
      + item.twistOff
      + t * pl.twistSpeed;
    const rOff = item.baseR + item.strand * item.braid * pl.twistAmp * Math.sin(twistArg) + driftA;
    const nOff = item.baseN + item.strand * item.braid * pl.twistAmp * Math.cos(twistArg) + driftB;
    return orbitPoint(pl, theta, rOff, nOff, t, out);
  }

  const dustRand = mulberry32(99017);
  const DUST_COUNT = 108;
  for (let i = 0; i < DUST_COUNT; i++) {
    const gi = pickGoldIndex(dustRand);
    const warm = dustRand() < 0.24;
    sparkles.push({
      kind: 'dust',
      baseX: (dustRand() - 0.5) * 9.6,
      baseY: (dustRand() - 0.5) * 6.4,
      baseZ: -2.8 + dustRand() * 5.8,
      vy: 0.035 + dustRand() * 0.075,
      sway: 0.1 + dustRand() * 0.32,
      swaySpeed: 0.22 + dustRand() * 0.4,
      size: 1.9 + Math.pow(dustRand(), 1.6) * 4.3,
      alpha: 0.2 + dustRand() * 0.46,
      phase: dustRand() * TAU,
      twSpeed: 0.9 + dustRand() * 2.1,
      star: 0,
      color: warm ? linArray('#ffb08a') : GOLD_LIN[gi]
    });
  }

  const goldOrbitMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.28,
    metalness: 0.44,
    emissive: linColor('#ff983c'),
    emissiveIntensity: 0.22
  });

  const goldOrbitMesh = new THREE.InstancedMesh(cubeGeometry, goldOrbitMaterial, orbitCubes.length);
  goldOrbitMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  goldOrbitMesh.frustumCulled = false;
  for (let i = 0; i < orbitCubes.length; i++) {
    goldOrbitMesh.setColorAt(i, orbitCubes[i].color);
    goldOrbitMesh.setMatrixAt(i, _mat.identity());
  }
  if (goldOrbitMesh.instanceColor) goldOrbitMesh.instanceColor.needsUpdate = true;
  stage.add(goldOrbitMesh);

  /* ---- silky golden ribbons woven through the wisps ---- */

  const silkRibbons = [];
  let ribbonFade = 1;

  (function buildSilkRibbons() {
    const SEG = 260;
    planes.forEach(function (pl, pi) {
      const configs = [
        { strand: 1, phaseOff: 0.0, width: 0.044, strength: 0.46, colA: '#ffa23c', colB: '#ffd88c', twistRate: 1.85 },
        { strand: -1, phaseOff: 1.45, width: 0.03, strength: 0.3, colA: '#ffb24c', colB: '#ffe6b4', twistRate: 1.55 }
      ];
      configs.forEach(function (cfg, ci) {
        const positions = new Float32Array((SEG + 1) * 2 * 3);
        const thetas = new Float32Array((SEG + 1) * 2);
        const vs = new Float32Array((SEG + 1) * 2);
        const indices = [];
        const temp = new THREE.Vector3();
        for (let i = 0; i <= SEG; i++) {
          const th = (i / SEG) * TAU;
          const twArg = pl.twistK * th + pl.twistPhase + cfg.phaseOff;
          const rOff = cfg.strand * pl.twistAmp * 0.9 * Math.sin(twArg);
          const nOff = cfg.strand * pl.twistAmp * 0.9 * Math.cos(twArg);
          orbitPoint(pl, th, rOff, nOff, 0, temp);
          const rl = Math.sqrt(temp.x * temp.x + temp.y * temp.y + temp.z * temp.z) || 1;
          const radx = temp.x / rl;
          const rady = temp.y / rl;
          const radz = temp.z / rl;
          const phi = cfg.twistRate * th + pl.twistPhase * 0.7 + cfg.phaseOff * 1.3;
          let sx = radx * Math.cos(phi);
          let sy = rady * Math.cos(phi) + Math.sin(phi);
          let sz = radz * Math.cos(phi);
          const sl = Math.sqrt(sx * sx + sy * sy + sz * sz) || 1;
          sx /= sl; sy /= sl; sz /= sl;
          const widthMod = 0.7 + 0.3 * Math.sin(th * 3 + cfg.phaseOff + pl.index * 1.3 + 0.6);
          const hw = cfg.width * widthMod;
          for (let side = 0; side < 2; side++) {
            const sign = side === 0 ? -1 : 1;
            const k = (i * 2 + side) * 3;
            positions[k] = temp.x + sx * hw * sign;
            positions[k + 1] = temp.y + sy * hw * sign;
            positions[k + 2] = temp.z + sz * hw * sign;
            thetas[i * 2 + side] = th;
            vs[i * 2 + side] = side;
          }
          if (i < SEG) {
            const a = i * 2;
            const b = a + 1;
            const c = a + 2;
            const d = a + 3;
            indices.push(a, c, b, b, c, d);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('aTheta', new THREE.BufferAttribute(thetas, 1));
        geo.setAttribute('aV', new THREE.BufferAttribute(vs, 1));
        geo.setIndex(indices);
        const mat = new THREE.ShaderMaterial({
          uniforms: {
            uTime: { value: 0 },
            uOmega: { value: pl.speed },
            uPhase: { value: pi * 1.9 + ci * 2.4 + 0.7 },
            uColorA: { value: linVec3(cfg.colA) },
            uColorB: { value: linVec3(cfg.colB) },
            uStrength: { value: 0 }
          },
          transparent: true,
          depthWrite: false,
          depthTest: true,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          vertexShader: [
            'attribute float aTheta;',
            'attribute float aV;',
            'varying float vTheta;',
            'varying float vV;',
            'void main() {',
            '  vTheta = aTheta;',
            '  vV = aV;',
            '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
            '}'
          ].join('\n'),
          fragmentShader: [
            'uniform float uTime;',
            'uniform float uOmega;',
            'uniform float uPhase;',
            'uniform vec3 uColorA;',
            'uniform vec3 uColorB;',
            'uniform float uStrength;',
            'varying float vTheta;',
            'varying float vV;',
            'void main() {',
            '  float across = sin(clamp(vV, 0.0, 1.0) * 3.14159265);',
            '  float profile = pow(across, 1.95);',
            '  float flow = vTheta * 2.0 - uTime * uOmega * 2.0 + uPhase;',
            '  float p1 = pow(0.5 + 0.5 * sin(flow), 2.0);',
            '  float p2 = pow(0.5 + 0.5 * sin(vTheta * 5.0 - uTime * uOmega * 4.0 + uPhase * 1.9 + 0.6), 2.4);',
            '  float bands = 0.5 + 0.5 * sin(vTheta * 23.0 - uTime * uOmega * 7.0 + uPhase * 3.1 + vV * 3.2);',
            '  float breakup1 = smoothstep(0.14, 0.6, 0.5 + 0.5 * sin(vTheta * 3.0 - uTime * uOmega * 3.0 + uPhase * 2.2 + 1.07));',
            '  float breakup2 = smoothstep(0.2, 0.72, 0.5 + 0.5 * sin(vTheta * 5.0 + uTime * uOmega * 1.4 + uPhase * 0.9 + 2.1));',
            '  float breakup = mix(breakup1, breakup1 * breakup2, 0.5);',
            '  float body = profile * (0.3 + 0.7 * mix(p1, p2, 0.32)) * (0.68 + 0.32 * bands);',
            '  float a = body * (0.22 + 0.78 * breakup) * uStrength;',
            '  vec3 col = mix(uColorA, uColorB, clamp(vV * 0.55 + (bands - 0.5) * 0.25 + 0.12, 0.0, 1.0));',
            '  gl_FragColor = vec4(col * a, 1.0);',
            '}'
          ].join('\n')
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.frustumCulled = false;
        stage.add(mesh);
        silkRibbons.push({ mesh: mesh, mat: mat, pl: pl, strength: cfg.strength });
      });
    });
  })();

  /* ---- fine sparkle + dust points ---- */

  const sparkleGeo = new THREE.BufferGeometry();
  const sparklePositions = new Float32Array(sparkles.length * 3);
  const sparkleColors = new Float32Array(sparkles.length * 3);
  const sparkleSizes = new Float32Array(sparkles.length);
  const sparkleAlphas = new Float32Array(sparkles.length);
  const sparklePhases = new Float32Array(sparkles.length);
  const sparkleTwSpeeds = new Float32Array(sparkles.length);
  const sparkleStars = new Float32Array(sparkles.length);

  for (let i = 0; i < sparkles.length; i++) {
    const s = sparkles[i];
    sparklePositions[i * 3] = 0;
    sparklePositions[i * 3 + 1] = 0;
    sparklePositions[i * 3 + 2] = 0;
    if (s.color && s.color.isColor) {
      sparkleColors[i * 3] = s.color.r;
      sparkleColors[i * 3 + 1] = s.color.g;
      sparkleColors[i * 3 + 2] = s.color.b;
    } else {
      sparkleColors[i * 3] = s.color[0];
      sparkleColors[i * 3 + 1] = s.color[1];
      sparkleColors[i * 3 + 2] = s.color[2];
    }
    sparkleSizes[i] = s.size;
    sparkleAlphas[i] = s.alpha;
    sparklePhases[i] = s.phase;
    sparkleTwSpeeds[i] = s.twSpeed;
    sparkleStars[i] = s.star || 0;
  }

  sparkleGeo.setAttribute('position', new THREE.BufferAttribute(sparklePositions, 3));
  sparkleGeo.setAttribute('aColor', new THREE.BufferAttribute(sparkleColors, 3));
  sparkleGeo.setAttribute('aSize', new THREE.BufferAttribute(sparkleSizes, 1));
  sparkleGeo.setAttribute('aAlpha', new THREE.BufferAttribute(sparkleAlphas, 1));
  sparkleGeo.setAttribute('aPhase', new THREE.BufferAttribute(sparklePhases, 1));
  sparkleGeo.setAttribute('aTwSpeed', new THREE.BufferAttribute(sparkleTwSpeeds, 1));
  sparkleGeo.setAttribute('aStar', new THREE.BufferAttribute(sparkleStars, 1));

  const sparkleUniforms = {
    uTime: { value: 0 },
    uScale: { value: pixelRatio * (layout.h / 900) * 0.95 },
    uIntro: { value: reducedMotion ? 1 : 0 }
  };

  const sparkleMaterial = new THREE.ShaderMaterial({
    uniforms: sparkleUniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    vertexShader: [
      'attribute vec3 aColor;',
      'attribute float aSize;',
      'attribute float aAlpha;',
      'attribute float aPhase;',
      'attribute float aTwSpeed;',
      'attribute float aStar;',
      'uniform float uTime;',
      'uniform float uScale;',
      'uniform float uIntro;',
      'varying vec3 vColor;',
      'varying float vAlpha;',
      'varying float vStar;',
      'void main() {',
      '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
      '  float rawTw = 0.5 + 0.5 * sin(uTime * aTwSpeed + aPhase);',
      '  float tw = mix(0.62 + 0.38 * rawTw, 0.34 + 0.66 * rawTw, aStar);',
      '  vAlpha = aAlpha * tw * uIntro;',
      '  vColor = aColor;',
      '  vStar = aStar * (0.18 + 0.82 * rawTw);',
      '  float sizeTw = mix(0.86 + 0.14 * rawTw, 0.7 + 0.45 * rawTw, aStar);',
      '  gl_PointSize = aSize * uScale * sizeTw * (7.6 / max(1.0, -mv.z));',
      '  gl_Position = projectionMatrix * mv;',
      '}'
    ].join('\n'),
    fragmentShader: [
      'varying vec3 vColor;',
      'varying float vAlpha;',
      'varying float vStar;',
      'void main() {',
      '  vec2 p = gl_PointCoord - 0.5;',
      '  float r = length(p) * 2.0;',
      '  if (r > 1.0) discard;',
      '  float core = exp(-r * r * 6.2);',
      '  float halo = pow(max(0.0, 1.0 - r), 2.7) * 0.48;',
      '  float rayX = exp(-abs(p.x) * 48.0) * exp(-abs(p.y) * 7.5);',
      '  float rayY = exp(-abs(p.y) * 48.0) * exp(-abs(p.x) * 7.5);',
      '  float rays = (rayX + rayY) * 0.52 * vStar;',
      '  float a = (core * 1.38 + halo * 0.6 + rays) * vAlpha;',
      '  gl_FragColor = vec4(vColor * a, 1.0);',
      '}'
    ].join('\n')
  });

  const sparklePoints = new THREE.Points(sparkleGeo, sparkleMaterial);
  sparklePoints.frustumCulled = false;
  stage.add(sparklePoints);

  /* ---- heart-surface gold dust (shares the sparkle shader) ---- */

  const surfaceGeo = new THREE.BufferGeometry();
  const surfacePositions = new Float32Array(surfaceDustItems.length * 3);
  const surfaceColors = new Float32Array(surfaceDustItems.length * 3);
  const surfaceSizes = new Float32Array(surfaceDustItems.length);
  const surfaceAlphas = new Float32Array(surfaceDustItems.length);
  const surfacePhases = new Float32Array(surfaceDustItems.length);
  const surfaceTwSpeeds = new Float32Array(surfaceDustItems.length);
  const surfaceStars = new Float32Array(surfaceDustItems.length);

  for (let i = 0; i < surfaceDustItems.length; i++) {
    const d = surfaceDustItems[i];
    surfacePositions[i * 3] = d.bx;
    surfacePositions[i * 3 + 1] = d.by;
    surfacePositions[i * 3 + 2] = d.bz;
    surfaceColors[i * 3] = d.color.r;
    surfaceColors[i * 3 + 1] = d.color.g;
    surfaceColors[i * 3 + 2] = d.color.b;
    surfaceSizes[i] = d.size;
    surfaceAlphas[i] = d.alpha;
    surfacePhases[i] = d.phase;
    surfaceTwSpeeds[i] = d.twSpeed;
    surfaceStars[i] = d.star;
  }
  surfaceGeo.setAttribute('position', new THREE.BufferAttribute(surfacePositions, 3));
  surfaceGeo.setAttribute('aColor', new THREE.BufferAttribute(surfaceColors, 3));
  surfaceGeo.setAttribute('aSize', new THREE.BufferAttribute(surfaceSizes, 1));
  surfaceGeo.setAttribute('aAlpha', new THREE.BufferAttribute(surfaceAlphas, 1));
  surfaceGeo.setAttribute('aPhase', new THREE.BufferAttribute(surfacePhases, 1));
  surfaceGeo.setAttribute('aTwSpeed', new THREE.BufferAttribute(surfaceTwSpeeds, 1));
  surfaceGeo.setAttribute('aStar', new THREE.BufferAttribute(surfaceStars, 1));

  const surfacePoints = new THREE.Points(surfaceGeo, sparkleMaterial);
  surfacePoints.frustumCulled = false;
  heartGroup.add(surfacePoints);

  /* ---- soft bokeh points behind the heart ---- */

  const bokehRand = mulberry32(424242);
  const BOKEH_COUNT = 34;
  const bokehData = [];
  const bokehPositions = new Float32Array(BOKEH_COUNT * 3);
  const bokehColors = new Float32Array(BOKEH_COUNT * 3);
  const bokehSizes = new Float32Array(BOKEH_COUNT);
  const bokehAlphas = new Float32Array(BOKEH_COUNT);
  const BOKEH_HEX = ['#ffc38a', '#ff9f7a', '#e57a78', '#ffd9a6', '#f08a6b'];

  for (let i = 0; i < BOKEH_COUNT; i++) {
    const side = bokehRand() < 0.5 ? -1 : 1;
    const x = side * (0.7 + Math.pow(bokehRand(), 0.8) * 4.4) * (bokehRand() < 0.22 ? 0.35 : 1);
    const y = (bokehRand() - 0.5) * 5.6;
    const z = -5.0 + bokehRand() * 3.2;
    const hex = BOKEH_HEX[Math.floor(bokehRand() * BOKEH_HEX.length)];
    const col = linColor(hex);
    const size = 26 + Math.pow(bokehRand(), 1.5) * 84;
    bokehData.push({
      x: x, y: y, z: z,
      phase: bokehRand() * TAU,
      driftX: 0.12 + bokehRand() * 0.22,
      driftY: 0.1 + bokehRand() * 0.2,
      speed: 0.1 + bokehRand() * 0.16,
      sizeBase: size
    });
    bokehPositions[i * 3] = x;
    bokehPositions[i * 3 + 1] = y;
    bokehPositions[i * 3 + 2] = z;
    bokehColors[i * 3] = col.r;
    bokehColors[i * 3 + 1] = col.g;
    bokehColors[i * 3 + 2] = col.b;
    bokehSizes[i] = size;
    bokehAlphas[i] = 0.055 + bokehRand() * 0.07;
  }

  const bokehGeo = new THREE.BufferGeometry();
  bokehGeo.setAttribute('position', new THREE.BufferAttribute(bokehPositions, 3));
  bokehGeo.setAttribute('aColor', new THREE.BufferAttribute(bokehColors, 3));
  bokehGeo.setAttribute('aSize', new THREE.BufferAttribute(bokehSizes, 1));
  bokehGeo.setAttribute('aAlpha', new THREE.BufferAttribute(bokehAlphas, 1));

  const bokehUniforms = {
    uTime: { value: 0 },
    uScale: { value: pixelRatio * (layout.h / 900) * 0.95 }
  };

  const bokehMaterial = new THREE.ShaderMaterial({
    uniforms: bokehUniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    vertexShader: [
      'attribute vec3 aColor;',
      'attribute float aSize;',
      'attribute float aAlpha;',
      'uniform float uTime;',
      'uniform float uScale;',
      'varying vec3 vColor;',
      'varying float vAlpha;',
      'void main() {',
      '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
      '  vColor = aColor;',
      '  vAlpha = aAlpha;',
      '  gl_PointSize = aSize * uScale * (7.9 / max(1.5, -mv.z));',
      '  gl_Position = projectionMatrix * mv;',
      '}'
    ].join('\n'),
    fragmentShader: [
      'uniform float uTime;',
      'varying vec3 vColor;',
      'varying float vAlpha;',
      'void main() {',
      '  vec2 p = gl_PointCoord - 0.5;',
      '  float r = length(p) * 2.0;',
      '  if (r > 1.0) discard;',
      '  float body = pow(max(0.0, 1.0 - r * r), 2.3);',
      '  float rim = smoothstep(0.66, 0.85, r) * smoothstep(1.0, 0.9, r) * 0.18;',
      '  float a = (body * 0.78 + rim) * vAlpha;',
      '  gl_FragColor = vec4(vColor * a, 1.0);',
      '}'
    ].join('\n')
  });

  const bokehPoints = new THREE.Points(bokehGeo, bokehMaterial);
  bokehPoints.frustumCulled = false;
  bokehPoints.renderOrder = -5;
  stage.add(bokehPoints);

  /* ------------------------------------------------------------------ */
  /*  Post-processing                                                   */
  /* ------------------------------------------------------------------ */

  let composer = null;
  let bloomPass = null;
  try {
    composer = new THREE.EffectComposer(renderer);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(layout.w, layout.h);
    composer.addPass(new THREE.RenderPass(scene, camera));
    bloomPass = new THREE.UnrealBloomPass(new THREE.Vector2(layout.w, layout.h), 0.4, 0.6, 0.76);
    composer.addPass(bloomPass);
    composer.addPass(new THREE.ShaderPass(THREE.GammaCorrectionShader));
  } catch (err) {
    composer = null;
  }

  /* ------------------------------------------------------------------ */
  /*  Interaction                                                       */
  /* ------------------------------------------------------------------ */

  let lastInteract = performance.now();

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    orbit.dragging = true;
    orbit.pointerId = e.pointerId;
    orbit.lastX = e.clientX;
    orbit.lastY = e.clientY;
    orbit.lastT = performance.now();
    orbit.velTheta = 0;
    orbit.velPhi = 0;
    lastInteract = performance.now();
    document.body.classList.add('is-dragging');
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (err) {}
  }

  function onPointerMove(e) {
    if (!orbit.dragging || e.pointerId !== orbit.pointerId) return;
    const now = performance.now();
    const dt = Math.max(0.008, (now - orbit.lastT) / 1000);
    const dx = e.clientX - orbit.lastX;
    const dy = e.clientY - orbit.lastY;
    const sens = 0.0052;
    const dTheta = -dx * sens;
    const dPhi = -dy * sens * 0.86;
    orbit.tTheta += dTheta;
    orbit.tPhi = clamp(orbit.tPhi + dPhi, PHI_MIN, PHI_MAX);
    orbit.velTheta = clamp(lerp(orbit.velTheta, dTheta / dt, 0.6), -7.5, 7.5);
    orbit.velPhi = clamp(lerp(orbit.velPhi, dPhi / dt, 0.6), -5.0, 5.0);
    orbit.lastX = e.clientX;
    orbit.lastY = e.clientY;
    orbit.lastT = now;
    lastInteract = now;
    orbit.lastInteract = now;
  }

  function endDrag(e) {
    if (!orbit.dragging) return;
    if (e && orbit.pointerId !== null && e.pointerId !== undefined && e.pointerId !== orbit.pointerId) return;
    orbit.dragging = false;
    lastInteract = performance.now();
    orbit.lastInteract = lastInteract;
    document.body.classList.remove('is-dragging');
    if (e && orbit.pointerId !== null) {
      try {
        canvas.releasePointerCapture(orbit.pointerId);
      } catch (err) {}
    }
    orbit.pointerId = null;
    if (performance.now() - orbit.lastT > 90) {
      orbit.velTheta = 0;
      orbit.velPhi = 0;
    }
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('lostpointercapture', function () {
    if (orbit.dragging) endDrag(null);
  });

  function setFocus(next) {
    focusMode = next;
    document.body.classList.toggle('is-focus', focusMode);
    orbit.tRadius = focusMode ? layout.focusR : layout.baseR;
    lastInteract = performance.now();
    orbit.lastInteract = lastInteract;
  }

  enterBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    setFocus(true);
  });

  canvas.addEventListener('dblclick', function () {
    setFocus(!focusMode);
  });

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && focusMode) setFocus(false);
  });

  /* ------------------------------------------------------------------ */
  /*  Resize                                                            */
  /* ------------------------------------------------------------------ */

  function applyLayout() {
    layout = computeLayout();
    camera.aspect = layout.aspect;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(layout.w, layout.h, false);
    if (composer) {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(layout.w, layout.h);
    }
    stage.scale.setScalar(layout.stageScale);
    bgUniforms.uAspect.value = layout.aspect;
    bgUniforms.uTanHalf.value = layout.tanHalf;
    sparkleUniforms.uScale.value = pixelRatio * (layout.h / 900) * 0.95;
    bokehUniforms.uScale.value = pixelRatio * (layout.h / 900) * 0.95;
    orbit.radius = focusMode ? layout.focusR : layout.baseR;
    orbit.tRadius = focusMode ? layout.focusR : layout.baseR;
  }

  let resizeTimer = 0;
  window.addEventListener('resize', function () {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(applyLayout, 60);
  });

  /* ------------------------------------------------------------------ */
  /*  Frame loop                                                        */
  /* ------------------------------------------------------------------ */

  const camOffset = new THREE.Vector3();

  function updateOrbit(dt, now) {
    if (!orbit.dragging) {
      orbit.tTheta += orbit.velTheta * dt;
      orbit.tPhi = clamp(orbit.tPhi + orbit.velPhi * dt, PHI_MIN, PHI_MAX);
      const decay = Math.exp(-dt * 2.7);
      orbit.velTheta *= decay;
      orbit.velPhi *= decay;

      const idleFor = (now - lastInteract) / 1000;
      if (idleFor > 1.5 && Math.abs(orbit.velTheta) < 0.22) {
        orbit.tTheta -= orbit.autoSpeed * dt * (focusMode ? 0.78 : 1);
      }
    }

    const follow = 1 - Math.exp(-dt * (orbit.dragging ? 15 : 7.2));
    orbit.theta += (orbit.tTheta - orbit.theta) * follow;
    orbit.phi += (orbit.tPhi - orbit.phi) * follow;
    const zoomFollow = 1 - Math.exp(-dt * 2.15);
    orbit.radius += (orbit.tRadius - orbit.radius) * zoomFollow;

    const sp = Math.sin(orbit.phi);
    const cp = Math.cos(orbit.phi);
    camera.position.set(
      orbit.radius * sp * Math.sin(orbit.theta),
      orbit.radius * cp + 0.02,
      orbit.radius * sp * Math.cos(orbit.theta)
    );
    camera.lookAt(0, -0.01, 0);
    camera.updateMatrixWorld();
  }

  function updateHeart(t, dt) {
    if (!assemblyDone) {
      if (t >= ASSEMBLY_END) {
        for (let i = 0; i < assemblies.length; i++) setAssemblyFinal(assemblies[i]);
        assemblyDone = true;
      } else {
        for (let i = 0; i < assemblies.length; i++) updateAssembly(assemblies[i], t);
      }
    }
    updateLights(t);

    const beatPeriod = 1.12;
    const bt = (t % beatPeriod) / beatPeriod;
    const g1 = Math.exp(-Math.pow((bt - 0.075) / 0.052, 2));
    const g2 = Math.exp(-Math.pow((bt - 0.245) / 0.074, 2));
    const beat = g1 + 0.55 * g2;
    const activeBeat = reducedMotion ? 0 : beat;
    heartBeat = activeBeat;

    const bob = reducedMotion ? 0 : Math.sin(t * 0.78) * 0.03;
    const sx = 1 + 0.052 * activeBeat;
    const sy = 1 + 0.066 * activeBeat;
    heartGroup.scale.set(sx, sy, sx);
    heartGroup.position.y = bob + activeBeat * 0.034;

    haloGroup.position.y = heartGroup.position.y;
    const hs = 1 + 0.085 * activeBeat;
    haloOuter.scale.set(10.6 * hs, 9.4 * hs, 1);
    haloOuter.material.opacity = 0.18 + 0.085 * activeBeat;
    haloInner.scale.set(5.0 * hs, 4.7 * hs, 1);
    haloInner.material.opacity = 0.1 + 0.12 * activeBeat;

    const ringT = clamp((bt - 0.035) / 0.72, 0, 1);
    const ringE = easeOutCubic(ringT);
    const ringScale = 3.2 + 3.0 * ringE;
    beatRing.scale.set(ringScale, ringScale * 0.94, 1);
    beatRing.material.opacity = reducedMotion
      ? 0
      : 0.32 * Math.pow(1 - ringT, 1.7) * smooth(clamp((bt - 0.035) / 0.07, 0, 1));

    keyLight.intensity = 1.12 + 0.1 * activeBeat;
    rimLight.intensity += 0.09 * activeBeat;
  }

  function updateParticles(t, dt) {
    const intro = reducedMotion ? 1 : smooth(clamp((t - 0.35) / 1.75, 0, 1));
    sparkleUniforms.uTime.value = t;
    sparkleUniforms.uIntro.value = intro;
    bokehUniforms.uTime.value = t;

    const ribbonTarget = focusMode ? 0.22 : 1;
    ribbonFade += (ribbonTarget - ribbonFade) * (1 - Math.exp(-dt * 3.0));
    for (let i = 0; i < silkRibbons.length; i++) {
      const rb = silkRibbons[i];
      rb.mesh.rotation.y = t * rb.pl.precess;
      rb.mat.uniforms.uTime.value = t;
      rb.mat.uniforms.uStrength.value = rb.strength * (0.18 + 0.82 * intro) * ribbonFade * (1 + 0.32 * heartBeat);
    }

    for (let i = 0; i < orbitCubes.length; i++) {
      const c = orbitCubes[i];
      particleOrbitPos(c, t, _pos);
      const tw = 0.8 + 0.2 * Math.sin(t * c.twSpeed + c.phase);
      const sc = c.size * (0.12 + 0.88 * intro) * (0.82 + 0.22 * tw);
      _euler.set(c.rx + t * c.sx, c.ry + t * c.sy, c.rz + t * c.sz);
      _quat.setFromEuler(_euler);
      _scale.set(sc, sc, sc);
      _mat.compose(_pos, _quat, _scale);
      goldOrbitMesh.setMatrixAt(i, _mat);
    }
    goldOrbitMesh.instanceMatrix.needsUpdate = true;

    const arr = sparkleGeo.attributes.position.array;
    for (let i = 0; i < sparkles.length; i++) {
      const s = sparkles[i];
      if (s.kind === 'orbit' || s.kind === 'scatter') {
        particleOrbitPos(s, t, _pos);
      } else {
        let y = s.baseY + s.vy * t + 3.2;
        y = ((y % 6.4) + 6.4) % 6.4 - 3.2;
        _pos.set(
          s.baseX + Math.sin(t * s.swaySpeed + s.phase) * s.sway,
          y,
          s.baseZ + Math.cos(t * s.swaySpeed * 0.8 + s.phase) * s.sway * 0.7
        );
      }
      arr[i * 3] = _pos.x;
      arr[i * 3 + 1] = _pos.y;
      arr[i * 3 + 2] = _pos.z;
    }
    sparkleGeo.attributes.position.needsUpdate = true;

    const barr = bokehGeo.attributes.position.array;
    for (let i = 0; i < BOKEH_COUNT; i++) {
      const b = bokehData[i];
      barr[i * 3] = b.x + Math.sin(t * b.speed + b.phase) * b.driftX;
      barr[i * 3 + 1] = b.y + Math.cos(t * b.speed * 0.8 + b.phase * 1.3) * b.driftY;
      barr[i * 3 + 2] = b.z;
    }
    bokehGeo.attributes.position.needsUpdate = true;

    updateMicroCubes(t);

    const sarr = surfaceGeo.attributes.position.array;
    for (let i = 0; i < surfaceDustItems.length; i++) {
      const d = surfaceDustItems[i];
      const ph = t * d.driftSpeed + d.phase;
      const a1 = Math.sin(ph) * d.driftAmp;
      const a2 = Math.cos(ph * 0.82 + 1.1) * d.driftAmp * 0.7;
      const out = 0.004 + d.hover + Math.sin(ph * 0.63 + 2.0) * 0.008;
      sarr[i * 3] = d.bx + d.t1x * a1 + d.t2x * a2 + d.nx * out;
      sarr[i * 3 + 1] = d.by + d.t1y * a1 + d.t2y * a2 + d.ny * out;
      sarr[i * 3 + 2] = d.bz + d.t1z * a1 + d.t2z * a2 + d.nz * out;
    }
    surfaceGeo.attributes.position.needsUpdate = true;
  }

  let prevNow = performance.now();
  let elapsed = 0;
  let ready = false;

  function frame() {
    window.requestAnimationFrame(frame);
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - prevNow) / 1000));
    prevNow = now;
    elapsed += dt;

    updateOrbit(dt, now);
    updateHeart(elapsed, dt);
    updateParticles(elapsed, dt);

    bgUniforms.uTime.value = elapsed;

    if (composer) {
      composer.render(dt);
    } else {
      renderer.render(scene, camera);
    }

    if (!ready) {
      ready = true;
      document.body.classList.add('ready');
    }
  }

  function bindFallback() {
    if (enterBtn) {
      enterBtn.addEventListener('click', function () {
        document.body.classList.add('is-focus');
      });
    }
  }

  applyLayout();
  updateOrbit(0.016, performance.now());
  window.requestAnimationFrame(frame);
})();
