import * as THREE from 'three';

/** The two available circuits. points are [x, z] control points of a closed loop. */
export const TRACKS = [
  {
    id: 'neon-loop',
    name: 'Neon Loop',
    blurb: 'Wide sweepers and one fast back straight.',
    width: 12,
    palette: [0xff3ad0, 0x29e7ff, 0x8b5cff],
    sky: 0x070318,
    points: [
      [0, 0],
      [70, -8],
      [128, -54],
      [142, -122],
      [102, -176],
      [36, -168],
      [-18, -206],
      [-94, -200],
      [-150, -140],
      [-146, -68],
      [-100, -24],
      [-44, 12],
    ],
  },
  {
    id: 'midnight-ridge',
    name: 'Midnight Ridge',
    blurb: 'Technical corners and a tight ridge climb.',
    width: 11,
    palette: [0xffa53d, 0xb45cff, 0x29e7ff],
    sky: 0x0a0412,
    points: [
      [0, 0],
      [56, 4],
      [96, -28],
      [100, -82],
      [60, -110],
      [14, -94],
      [-22, -128],
      [-18, -178],
      [-72, -202],
      [-126, -168],
      [-142, -112],
      [-106, -76],
      [-122, -28],
      [-86, 8],
      [-40, 18],
    ],
  },
];

function mulberry32(seed) {
  let a = seed;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Lengths are used by the circuit cards.
for (const def of TRACKS) {
  const curve = new THREE.CatmullRomCurve3(
    def.points.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    true,
    'catmullrom',
    0.5
  );
  def.length = Math.round(curve.getLength());
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function makeGridTexture() {
  const canvas = makeCanvas(256, 256);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#06050f';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = 'rgba(74, 62, 140, 0.45)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 256; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255, 58, 208, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, 254, 254);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(220, 220);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 2;
  return texture;
}

function makeWindowTexture(palette) {
  const canvas = makeCanvas(64, 128);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#05040e';
  ctx.fillRect(0, 0, 64, 128);
  const colors = palette.map((c) => `#${c.toString(16).padStart(6, '0')}`);
  const rng = mulberry32(991);
  for (let y = 6; y < 120; y += 9) {
    for (let x = 6; x < 58; x += 9) {
      const r = rng();
      if (r < 0.55) continue;
      ctx.fillStyle = r > 0.86 ? colors[1] : r > 0.7 ? colors[0] : 'rgba(150, 190, 255, 0.55)';
      ctx.globalAlpha = 0.35 + rng() * 0.65;
      ctx.fillRect(x, y, 4, 5);
    }
  }
  ctx.globalAlpha = 1;
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 2);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeCheckerTexture() {
  const canvas = makeCanvas(128, 32);
  const ctx = canvas.getContext('2d');
  const size = 16;
  for (let y = 0; y < 32; y += size) {
    for (let x = 0; x < 128; x += size) {
      const on = ((x / size) | 0) % 2 === ((y / size) | 0) % 2;
      ctx.fillStyle = on ? '#f2f6ff' : '#12101f';
      ctx.fillRect(x, y, size, size);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(6, 1);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeMoonTexture() {
  const canvas = makeCanvas(128, 128);
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.18, 'rgba(206,240,255,0.95)');
  gradient.addColorStop(0.42, 'rgba(120,180,255,0.25)');
  gradient.addColorStop(1, 'rgba(80,120,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Ribbon that follows the centre line. Used for road and neon edges. */
function buildRibbon(samples, offset, width, height) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const n = samples.length;
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    const cx = s.pos.x + s.left.x * offset;
    const cz = s.pos.z + s.left.z * offset;
    positions.push(
      cx + s.left.x * (width / 2),
      height,
      cz + s.left.z * (width / 2),
      cx - s.left.x * (width / 2),
      height,
      cz - s.left.z * (width / 2)
    );
    const v = s.dist / 12;
    uvs.push(0, v, 1, v);
  }
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    const b = i * 2 + 1;
    const c = ((i + 1) % n) * 2;
    const d = ((i + 1) % n) * 2 + 1;
    indices.push(a, c, b, b, c, d);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Builds the circuit mesh, scenery, lights and the projection helpers used for
 * lap counting and the autopilot.
 */
export function buildTrack(def) {
  const group = new THREE.Group();
  const half = def.width / 2;
  const curve = new THREE.CatmullRomCurve3(
    def.points.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    true,
    'catmullrom',
    0.5
  );
  curve.arcLengthDivisions = 2400;
  const length = curve.getLength();
  const sampleCount = THREE.MathUtils.clamp(Math.round(length / 1.5), 400, 900);

  const samples = [];
  for (let i = 0; i < sampleCount; i++) {
    const u = i / sampleCount;
    const pos = curve.getPointAt(u);
    const tangent = curve.getTangentAt(u);
    tangent.y = 0;
    tangent.normalize();
    const left = new THREE.Vector3(-tangent.z, 0, tangent.x);
    samples.push({ pos, tangent, left, dist: u * length });
  }

  // ----- lights
  const hemi = new THREE.HemisphereLight(0x9db6ff, 0x160a28, 1.05);
  group.add(hemi);
  const moonLight = new THREE.DirectionalLight(0xc3d3ff, 1.7);
  moonLight.position.set(120, 210, 60);
  group.add(moonLight);
  const rim = new THREE.DirectionalLight(new THREE.Color(def.palette[0]), 0.7);
  rim.position.set(-160, 70, -120);
  group.add(rim);
  group.add(new THREE.AmbientLight(0x2c1d4c, 0.9));

  // ----- ground
  const groundTexture = makeGridTexture();
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1600, 1600),
    new THREE.MeshBasicMaterial({ map: groundTexture, color: 0x6f7fa8 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.02;
  group.add(ground);

  // ----- road
  const road = new THREE.Mesh(
    buildRibbon(samples, 0, def.width, 0.02),
    new THREE.MeshStandardMaterial({
      color: 0x14112a,
      roughness: 0.68,
      metalness: 0.4,
      emissive: 0x080414,
      side: THREE.DoubleSide,
    })
  );
  group.add(road);

  const edgeLeft = new THREE.Mesh(
    buildRibbon(samples, half - 0.25, 0.45, 0.085),
    new THREE.MeshBasicMaterial({ color: def.palette[0] })
  );
  const edgeRight = new THREE.Mesh(
    buildRibbon(samples, -half + 0.25, 0.45, 0.085),
    new THREE.MeshBasicMaterial({ color: def.palette[1] })
  );
  group.add(edgeLeft, edgeRight);

  const glowBand = new THREE.Mesh(
    buildRibbon(samples, 0, def.width + 7, 0.006),
    new THREE.MeshBasicMaterial({
      color: def.palette[2],
      transparent: true,
      opacity: 0.07,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  group.add(glowBand);

  // ----- glowing edge posts
  const postGeometry = new THREE.BoxGeometry(0.22, 1, 0.22);
  const postMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const postCount = Math.floor(sampleCount / 9) * 2;
  const posts = new THREE.InstancedMesh(postGeometry, postMaterial, postCount);
  const capGeometry = new THREE.BoxGeometry(0.5, 0.16, 0.5);
  const caps = new THREE.InstancedMesh(
    capGeometry,
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
    postCount
  );
  const dummy = new THREE.Object3D();
  const colorA = new THREE.Color(def.palette[0]);
  const colorB = new THREE.Color(def.palette[1]);
  let postIndex = 0;
  for (let i = 0; i < sampleCount && postIndex < postCount; i += 9) {
    const s = samples[i];
    for (const side of [-1, 1]) {
      if (postIndex >= postCount) break;
      const x = s.pos.x + s.left.x * side * (half + 1.15);
      const z = s.pos.z + s.left.z * side * (half + 1.15);
      dummy.position.set(x, 1.35, z);
      dummy.rotation.set(0, Math.atan2(s.tangent.x, s.tangent.z), 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      posts.setMatrixAt(postIndex, dummy.matrix);
      dummy.position.set(x, 2.76, z);
      dummy.updateMatrix();
      caps.setMatrixAt(postIndex, dummy.matrix);
      posts.setColorAt(postIndex, side > 0 ? colorA : colorB);
      caps.setColorAt(postIndex, side > 0 ? colorA : colorB);
      postIndex++;
    }
  }
  posts.count = postIndex;
  caps.count = postIndex;
  posts.instanceMatrix.needsUpdate = true;
  caps.instanceMatrix.needsUpdate = true;
  group.add(posts, caps);

  // ----- start gate + start line
  const gate = new THREE.Group();
  const s0 = samples[0];
  gate.position.set(s0.pos.x, 0, s0.pos.z);
  gate.rotation.y = Math.atan2(s0.tangent.x, s0.tangent.z);

  const pillarGeometry = new THREE.BoxGeometry(0.7, 6.4, 0.7);
  const pillarMaterial = new THREE.MeshStandardMaterial({
    color: 0x181430,
    metalness: 0.7,
    roughness: 0.35,
    emissive: 0x1b0a2a,
  });
  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(pillarGeometry, pillarMaterial);
    pillar.position.set(side * (half + 1.6), 3.2, 0);
    gate.add(pillar);
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 5.4, 0.12),
      new THREE.MeshBasicMaterial({ color: side > 0 ? def.palette[0] : def.palette[1] })
    );
    strip.position.set(side * (half + 1.25), 3.2, 0.42);
    gate.add(strip);
  }
  const beam = new THREE.Mesh(
    new THREE.BoxGeometry(def.width + 4.4, 0.8, 0.9),
    new THREE.MeshStandardMaterial({
      color: 0x1a1636,
      metalness: 0.6,
      roughness: 0.4,
      emissive: 0x140a26,
    })
  );
  beam.position.y = 6.4;
  gate.add(beam);
  for (let i = 0; i < 7; i++) {
    const light = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 8, 8),
      new THREE.MeshBasicMaterial({ color: i < 3 ? 0xff2b6b : 0x2bffb0 })
    );
    light.position.set((i - 3) * 1.05, 5.9, 0.5);
    gate.add(light);
  }
  const startLine = new THREE.Mesh(
    new THREE.PlaneGeometry(def.width - 1.2, 2.6),
    new THREE.MeshBasicMaterial({ map: makeCheckerTexture() })
  );
  startLine.rotation.x = -Math.PI / 2;
  startLine.position.y = 0.07;
  gate.add(startLine);
  group.add(gate);

  // ----- neon city blocks around the circuit
  const rng = mulberry32(hashString(def.id));
  const buildingGeometry = new THREE.BoxGeometry(1, 1, 1);
  buildingGeometry.translate(0, 0.5, 0);
  const windowTexture = makeWindowTexture(def.palette);
  const buildingMaterial = new THREE.MeshStandardMaterial({
    color: 0x14122a,
    map: windowTexture,
    emissiveMap: windowTexture,
    emissive: 0xffffff,
    emissiveIntensity: 0.85,
    metalness: 0.55,
    roughness: 0.55,
  });

  const minCenterDistance = (x, z) => {
    let best = Infinity;
    for (let i = 0; i < sampleCount; i += 2) {
      const s = samples[i];
      const dx = x - s.pos.x;
      const dz = z - s.pos.z;
      const d = dx * dx + dz * dz;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  };

  const buildings = [];
  for (let i = 0; i < sampleCount; i += 7) {
    if (buildings.length >= 78) break;
    for (const side of [-1, 1]) {
      if (rng() < 0.32) continue;
      if (buildings.length >= 78) break;
      const s = samples[i];
      const dist = half + 21 + rng() * 72;
      const x = s.pos.x + s.left.x * dist * side + (rng() - 0.5) * 8;
      const z = s.pos.z + s.left.z * dist * side + (rng() - 0.5) * 8;
      if (minCenterDistance(x, z) < half + 16) continue;
      buildings.push({
        x,
        z,
        w: 7 + rng() * 13,
        d: 7 + rng() * 13,
        h: 8 + rng() * 44,
        rot: rng() * Math.PI,
        color: rng(),
      });
    }
  }

  const buildingMesh = new THREE.InstancedMesh(
    buildingGeometry,
    buildingMaterial,
    Math.max(1, buildings.length)
  );
  const capMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 0.28, 1),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
    Math.max(1, buildings.length)
  );
  const capA = new THREE.Color(def.palette[1]);
  const capB = new THREE.Color(def.palette[0]);
  buildings.forEach((b, index) => {
    dummy.position.set(b.x, 0, b.z);
    dummy.rotation.set(0, b.rot, 0);
    dummy.scale.set(b.w, b.h, b.d);
    dummy.updateMatrix();
    buildingMesh.setMatrixAt(index, dummy.matrix);
    dummy.position.set(b.x, b.h + 0.1, b.z);
    dummy.scale.set(b.w * 0.92, 1, b.d * 0.92);
    dummy.updateMatrix();
    capMesh.setMatrixAt(index, dummy.matrix);
    capMesh.setColorAt(index, b.color > 0.5 ? capA : capB);
  });
  buildingMesh.count = buildings.length;
  capMesh.count = buildings.length;
  group.add(buildingMesh, capMesh);

  // ----- stars, moon and horizon glow
  const starPositions = [];
  const starRng = mulberry32(4242);
  for (let i = 0; i < 700; i++) {
    const theta = starRng() * Math.PI * 2;
    const phi = starRng() * 0.52 + 0.06;
    const radius = 620 + starRng() * 180;
    starPositions.push(
      Math.cos(theta) * Math.cos(phi) * radius,
      Math.sin(phi) * radius + 40,
      Math.sin(theta) * Math.cos(phi) * radius
    );
  }
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.Float32BufferAttribute(starPositions, 3));
  const stars = new THREE.Points(
    starGeometry,
    new THREE.PointsMaterial({
      color: 0xcfe6ff,
      size: 2.2,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      fog: false,
    })
  );
  group.add(stars);

  const moon = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: makeMoonTexture(),
      color: new THREE.Color(def.palette[1]),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    })
  );
  moon.position.set(240, 230, -430);
  moon.scale.setScalar(150);
  group.add(moon);

  const horizon = new THREE.Mesh(
    new THREE.RingGeometry(520, 700, 72),
    new THREE.MeshBasicMaterial({
      color: def.palette[2],
      transparent: true,
      opacity: 0.055,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      fog: false,
    })
  );
  horizon.rotation.x = -Math.PI / 2;
  horizon.position.y = 0.4;
  group.add(horizon);

  // ----- projection helpers
  const project = (x, z, hint = -1) => {
    let bestIndex = 0;
    let bestDistSq = Infinity;
    const test = (i) => {
      const s = samples[i];
      const dx = x - s.pos.x;
      const dz = z - s.pos.z;
      const d = dx * dx + dz * dz;
      if (d < bestDistSq) {
        bestDistSq = d;
        bestIndex = i;
      }
    };
    if (hint >= 0) {
      for (let k = -32; k <= 32; k++) test((hint + k + sampleCount) % sampleCount);
    } else {
      for (let i = 0; i < sampleCount; i += 2) test(i);
      test((bestIndex + 1) % sampleCount);
      test((bestIndex + sampleCount - 1) % sampleCount);
    }
    const s = samples[bestIndex];
    return {
      i: bestIndex,
      pos: s.pos,
      tangent: s.tangent,
      left: s.left,
      progress: bestIndex / sampleCount,
      dist: Math.sqrt(bestDistSq),
      lateral: (x - s.pos.x) * s.left.x + (z - s.pos.z) * s.left.z,
    };
  };

  const spawn = (slot, count) => {
    const s = samples[0];
    const spread = 2.5;
    const lateral = (slot - (Math.max(1, count) - 1) / 2) * spread;
    return {
      pos: s.pos.clone().addScaledVector(s.left, lateral),
      yaw: Math.atan2(s.tangent.x, s.tangent.z),
    };
  };

  return { def, curve, samples, length, width: def.width, group, project, spawn };
}
