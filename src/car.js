import * as THREE from 'three';

let glowTexture = null;

function getGlowTexture() {
  if (glowTexture) return glowTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  glowTexture = new THREE.CanvasTexture(canvas);
  glowTexture.colorSpace = THREE.SRGBColorSpace;
  return glowTexture;
}

function roundRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/** Floating name tag above a car. */
export function createNameTag(name, color) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const css = `#${color.toString(16).padStart(6, '0')}`;

  ctx.clearRect(0, 0, 512, 128);
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 16;
  ctx.fillStyle = 'rgba(7, 5, 18, 0.72)';
  roundRect(ctx, 8, 14, 496, 96, 40);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = css;
  ctx.lineWidth = 5;
  roundRect(ctx, 10, 16, 492, 92, 38);
  ctx.stroke();

  ctx.fillStyle = '#f2f8ff';
  ctx.font = '700 52px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(name).slice(0, 14), 256, 66, 440);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.position.y = 2.7;
  sprite.scale.set(3.1, 0.78, 1);
  sprite.center.set(0.5, 0);
  sprite.renderOrder = 30;
  return sprite;
}

/** Low-poly neon car. Model faces +Z. */
export function createCar({ color = 0x29e7ff, name = 'Racer' }) {
  const group = new THREE.Group();
  const chassis = new THREE.Group();
  group.add(chassis);

  const paint = new THREE.MeshStandardMaterial({
    color,
    metalness: 0.55,
    roughness: 0.32,
    emissive: new THREE.Color(color),
    emissiveIntensity: 0.18,
  });
  const dark = new THREE.MeshStandardMaterial({
    color: 0x0b0a16,
    metalness: 0.5,
    roughness: 0.55,
  });
  const glass = new THREE.MeshStandardMaterial({
    color: 0x0a1a2a,
    metalness: 0.9,
    roughness: 0.12,
    emissive: new THREE.Color(color),
    emissiveIntensity: 0.22,
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.44, 3.7), paint);
  body.position.y = 0.5;
  chassis.add(body);

  const nose = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.3, 0.95), paint);
  nose.position.set(0, 0.42, 1.72);
  chassis.add(nose);

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.34, 0.42, 1.6), glass);
  cabin.position.set(0, 0.88, -0.18);
  chassis.add(cabin);

  const spoiler = new THREE.Mesh(new THREE.BoxGeometry(2.02, 0.1, 0.4), dark);
  spoiler.position.set(0, 1.08, -1.72);
  chassis.add(spoiler);
  for (const x of [-0.7, 0.7]) {
    const stay = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.42, 0.2), dark);
    stay.position.set(x, 0.87, -1.68);
    chassis.add(stay);
  }

  const lightMaterial = new THREE.MeshBasicMaterial({ color: 0xe8fbff });
  for (const x of [-0.58, 0.58]) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.13, 0.12), lightMaterial);
    lamp.position.set(x, 0.56, 1.86);
    chassis.add(lamp);
  }
  const tailMaterial = new THREE.MeshBasicMaterial({ color: 0xff3366 });
  for (const x of [-0.62, 0.62]) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 0.1), tailMaterial);
    lamp.position.set(x, 0.58, -1.87);
    chassis.add(lamp);
  }

  const wheels = [];
  const wheelGeometry = new THREE.CylinderGeometry(0.38, 0.38, 0.32, 12);
  wheelGeometry.rotateZ(Math.PI / 2);
  const hubGeometry = new THREE.CylinderGeometry(0.19, 0.19, 0.35, 10);
  hubGeometry.rotateZ(Math.PI / 2);
  const hubMaterial = new THREE.MeshBasicMaterial({ color });
  for (const [x, z] of [
    [-0.96, 1.2],
    [0.96, 1.2],
    [-0.96, -1.2],
    [0.96, -1.2],
  ]) {
    const wheel = new THREE.Mesh(wheelGeometry, dark);
    wheel.position.set(x, 0.38, z);
    chassis.add(wheel);
    const hub = new THREE.Mesh(hubGeometry, hubMaterial);
    wheel.add(hub);
    wheels.push(wheel);
  }

  // Underglow pool.
  const underglow = new THREE.Mesh(
    new THREE.PlaneGeometry(3.4, 5.2),
    new THREE.MeshBasicMaterial({
      map: getGlowTexture(),
      color,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  underglow.rotation.x = -Math.PI / 2;
  underglow.position.y = 0.06;
  chassis.add(underglow);

  // Headlight cone.
  const beam = new THREE.Mesh(
    new THREE.ConeGeometry(1.7, 6.5, 14, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0xd7f4ff,
      transparent: true,
      opacity: 0.075,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  beam.rotation.x = Math.PI / 2;
  beam.position.set(0, 0.58, 5.1);
  chassis.add(beam);

  const nameTag = createNameTag(name, color);
  group.add(nameTag);

  return { group, chassis, wheels, nameTag, paint };
}
