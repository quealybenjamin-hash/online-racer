import * as THREE from 'three';
import { TRACKS, buildTrack } from './tracks.js';
import { createCar } from './car.js';

const FIXED_STEP = 1 / 60;
const MAX_SPEED = 38;
const REVERSE_SPEED = 8;
const ACCEL = 27;
const BRAKE = 48;
const COAST_DRAG = 7;
const TURN_RATE = 2.2;
const INTERP_DELAY_MS = 120;

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const lerp = (a, b, t) => a + (b - a) * t;

function angleDelta(a, b) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function disposeObject(root) {
  root.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if (material.map) material.map.dispose();
        material.dispose();
      }
    }
  });
}

export class RaceGame {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.cb = callbacks;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(64, 1, 0.1, 1600);
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    /** @type {Map<string, any>} */
    this.cars = new Map();
    this.localId = null;
    this.track = null;
    this.mode = 'menu';
    this.laps = 2;
    this.input = { steer: 0, throttle: 0, brake: 0 };
    this.autopilot = false;
    this.started = false;
    this.startedAt = 0;
    this.startAtPerf = 0;
    this.raceStartPerf = 0;
    this.bestLap = null;
    this.lastLap = null;
    this.lapStartTime = 0;
    this.clockOffset = 0;
    this.physicsAcc = 0;
    this.sendAcc = 0;
    this.hudAcc = 0;
    this.orbitAngle = 0;
    this.cameraReady = false;
    this.disposed = false;

    this.onResize = this.onResize.bind(this);
    this.animate = this.animate.bind(this);
    window.addEventListener('resize', this.onResize);
    this.onResize();

    this.loadTrack('neon-loop');
    this.lastFrame = performance.now();
    requestAnimationFrame(this.animate);
  }

  get localCar() {
    return this.localId ? this.cars.get(this.localId) : null;
  }

  // ------------------------------------------------------------ track / cars

  loadTrack(trackId) {
    const def = TRACKS.find((t) => t.id === trackId) || TRACKS[0];
    this.clearCars();
    if (this.track) {
      this.scene.remove(this.track.group);
      disposeObject(this.track.group);
    }
    this.track = buildTrack(def);
    this.scene.add(this.track.group);
    this.scene.background = new THREE.Color(def.sky);
    this.scene.fog = new THREE.FogExp2(def.sky, 0.0033);
    this.mode = 'menu';
    this.started = false;
    this.finished = false;
    this.orbitAngle = 0;
    this.cameraReady = false;
    this.physicsAcc = 0;
    this.placeOrbitCamera(this.track, true);
    return def;
  }

  addCar(id, { name = 'Racer', color = 0x29e7ff, local = false, spawnIndex = 0, spawnCount = 1 } = {}) {
    if (this.cars.has(id)) this.removeCar(id);
    const obj = createCar({ color, name });
    const spawn = this.track.spawn(spawnIndex, spawnCount);
    obj.group.position.copy(spawn.pos);
    obj.group.rotation.y = spawn.yaw;
    if (local) obj.nameTag.visible = false;
    this.scene.add(obj.group);

    const car = {
      id,
      name,
      color,
      local,
      obj,
      spawnIndex,
      spawnCount,
      x: spawn.pos.x,
      z: spawn.pos.z,
      yaw: spawn.yaw,
      speed: 0,
      hint: 0,
      lastProgress: 0,
      sectors: 0,
      lap: 0,
      finished: false,
      place: null,
      finishTime: null,
      lapStartTime: 0,
      buffer: [],
      remote: { lap: 0, progress: 0, finished: false, place: null },
    };
    this.cars.set(id, car);
    if (local) this.localId = id;
    return car;
  }

  removeCar(id) {
    const car = this.cars.get(id);
    if (!car) return;
    this.scene.remove(car.obj.group);
    disposeObject(car.obj.group);
    this.cars.delete(id);
    if (this.localId === id) this.localId = null;
  }

  clearCars() {
    for (const id of [...this.cars.keys()]) this.removeCar(id);
    this.localId = null;
  }

  setAutopilot(on) {
    this.autopilot = !!on;
  }

  setClockOffset(ms) {
    this.clockOffset = Number(ms) || 0;
  }

  serverNow() {
    return Date.now() + this.clockOffset;
  }

  // ------------------------------------------------------------ race control

  startRace({ laps = 2, startInMs = 3000, mode = 'practice' } = {}) {
    this.mode = mode;
    this.laps = Math.max(1, laps);
    this.started = false;
    this.finished = false;
    this.startAtPerf = performance.now() + Math.max(0, startInMs);
    this.raceStartPerf = this.startAtPerf;
    this.bestLap = null;
    this.lastLap = null;
    this.lapStartTime = 0;
    this.physicsAcc = 0;
    this.sendAcc = 0;
    this.hudAcc = 0;
    this.cameraReady = false;
    this.input = { steer: 0, throttle: 0, brake: 0 };

    for (const car of this.cars.values()) {
      const spawn = this.track.spawn(car.spawnIndex, car.spawnCount);
      car.x = spawn.pos.x;
      car.z = spawn.pos.z;
      car.yaw = spawn.yaw;
      car.speed = 0;
      car.hint = 0;
      car.lastProgress = 0;
      car.sectors = 0;
      car.lap = 0;
      car.finished = false;
      car.place = null;
      car.finishTime = null;
      car.lapStartTime = 0;
      car.buffer = [];
      car.remote = { lap: 0, progress: 0, finished: false, place: null };
      car.obj.group.position.set(car.x, 0, car.z);
      car.obj.group.rotation.y = car.yaw;
    }
  }

  endToMenu() {
    this.mode = 'menu';
    this.started = false;
    this.autopilot = false;
    this.clearCars();
    this.cameraReady = false;
    this.orbitAngle = 0;
    if (this.track) this.placeOrbitCamera(this.track, true);
  }

  raceElapsed() {
    if (!this.started) return 0;
    return Math.max(0, (performance.now() - this.raceStartPerf) / 1000);
  }

  setInput(partial) {
    if (!partial) return;
    if (typeof partial.steer === 'number') this.input.steer = clamp(partial.steer, -1, 1);
    if (typeof partial.throttle === 'number') this.input.throttle = clamp(partial.throttle, 0, 1);
    if (typeof partial.brake === 'number') this.input.brake = clamp(partial.brake, 0, 1);
  }

  resetLocal() {
    const car = this.localCar;
    if (!car || !this.track) return;
    const proj = this.track.project(car.x, car.z, car.hint);
    const sample = this.track.samples[proj.i];
    car.x = sample.pos.x;
    car.z = sample.pos.z;
    car.yaw = Math.atan2(sample.tangent.x, sample.tangent.z);
    car.speed = 0;
    car.hint = proj.i;
    car.lastProgress = proj.progress;
    car.sectors = 0;
    car.buffer = [];
    this.sendAcc = 0.05;
    car.obj.group.position.set(car.x, 0, car.z);
    car.obj.group.rotation.y = car.yaw;
  }

  setFinishPlace(id, place) {
    const car = this.cars.get(id);
    if (!car) return;
    car.place = place;
    if (!car.local) car.remote.place = place;
  }

  // ------------------------------------------------------------ networking

  applySnapshot(states, serverTime) {
    if (!states || !serverTime) return;
    for (const [id, state] of Object.entries(states)) {
      const car = this.cars.get(id);
      if (!car || car.local || !state) continue;
      const last = car.buffer[car.buffer.length - 1];
      if (!last || serverTime > last.t) {
        car.buffer.push({ t: serverTime, x: state.x, z: state.z, yaw: state.yaw || 0 });
        if (car.buffer.length > 24) car.buffer.shift();
      }
      car.remote.lap = state.lap || 0;
      car.remote.progress = state.progress || 0;
      car.remote.finished = !!state.finished;
      car.remote.place = state.place ?? null;
      if (car.remote.finished && car.place == null && state.place) car.place = state.place;
    }
  }

  getLocalSnapshot() {
    const car = this.localCar;
    if (!car) return null;
    return {
      x: Number(car.x.toFixed(3)),
      z: Number(car.z.toFixed(3)),
      yaw: Number(car.yaw.toFixed(3)),
      speed: Number(car.speed.toFixed(2)),
      lap: car.lap,
      progress: Number(car.lastProgress.toFixed(4)),
      finished: car.finished,
    };
  }

  getLocalInfo() {
    const car = this.localCar;
    if (!car) return null;
    const standings = this.getStandings();
    const mine = standings.find((s) => s.isLocal);
    return {
      x: car.x,
      z: car.z,
      yaw: car.yaw,
      speedKmh: Math.abs(car.speed) * 3.6,
      lap: car.lap,
      laps: this.laps,
      progress: car.lastProgress,
      finished: car.finished,
      started: this.started,
      place: mine?.place ?? null,
      totalPlayers: standings.length,
      time: this.raceElapsed(),
      bestLap: this.bestLap,
      lastLap: this.lastLap,
      standings,
    };
  }

  getStandings() {
    const list = [...this.cars.values()].map((car) => {
      const lap = car.local ? car.lap : car.remote.lap;
      const progress = car.local ? car.lastProgress : car.remote.progress;
      const finished = car.local ? car.finished : car.remote.finished || car.finished;
      const place = car.local ? car.place : car.remote.place ?? car.place;
      return {
        id: car.id,
        name: car.name,
        color: car.color,
        lap,
        progress,
        finished,
        place: place ?? null,
        isLocal: car.local,
        score: lap + progress,
      };
    });
    list.sort((a, b) => {
      if (a.finished && b.finished) return (a.place || 99) - (b.place || 99);
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.score - a.score;
    });
    list.forEach((entry, index) => {
      if (!entry.finished) entry.place = index + 1;
    });
    return list;
  }

  getRemoteStates() {
    return [...this.cars.values()]
      .filter((car) => !car.local)
      .map((car) => ({
        id: car.id,
        name: car.name,
        x: car.x,
        z: car.z,
        yaw: car.yaw,
        lap: car.remote.lap,
        progress: car.remote.progress,
      }));
  }

  // ------------------------------------------------------------ driving

  stepLocal(dt) {
    const car = this.localCar;
    if (!car || car.finished) return;

    const proj = this.track.project(car.x, car.z, car.hint);
    car.hint = proj.i;
    const half = this.track.width / 2;
    const onTrack = proj.dist < half + 0.4;

    let steer = this.input.steer;
    let throttle = this.input.throttle;
    let brake = this.input.brake;
    if (this.autopilot) {
      const auto = this.autopilotInput(car, proj);
      steer = auto.steer;
      throttle = auto.throttle;
      brake = auto.brake;
    }

    const speedCap = onTrack ? MAX_SPEED : MAX_SPEED * 0.52;
    if (throttle > 0.05) car.speed += ACCEL * dt * (car.speed < 0 ? 2.2 : 1);
    if (brake > 0.05) car.speed -= BRAKE * dt * (car.speed > 0 ? 1 : 0.4);
    if (throttle <= 0.05 && brake <= 0.05) {
      const drag = COAST_DRAG * dt;
      car.speed = Math.abs(car.speed) <= drag ? 0 : car.speed - Math.sign(car.speed) * drag;
    }
    if (car.speed > speedCap) car.speed = Math.max(speedCap, car.speed - 30 * dt);
    if (car.speed < -REVERSE_SPEED) car.speed = -REVERSE_SPEED;

    const grip = Math.min(1, Math.abs(car.speed) / 7);
    const highSpeed = 1 - 0.28 * Math.min(1, Math.abs(car.speed) / MAX_SPEED);
    car.yaw += steer * TURN_RATE * grip * highSpeed * Math.sign(car.speed || 1) * dt;
    car.x += Math.sin(car.yaw) * car.speed * dt;
    car.z += Math.cos(car.yaw) * car.speed * dt;

    // Soft barrier keeps cars out of the scenery.
    const after = this.track.project(car.x, car.z, car.hint);
    car.hint = after.i;
    const limit = half + 9;
    if (Math.abs(after.lateral) > limit) {
      const push = Math.abs(after.lateral) - limit;
      car.x -= after.left.x * Math.sign(after.lateral) * push;
      car.z -= after.left.z * Math.sign(after.lateral) * push;
      car.speed *= 0.88;
    }
    this.updateLapProgress(car, after);
  }

  autopilotInput(car, proj) {
    const track = this.track;
    const n = track.samples.length;
    const spacing = track.length / n;
    const lookAhead = 13 + Math.abs(car.speed) * 0.62;
    const aheadIndex = (proj.i + Math.max(4, Math.round(lookAhead / spacing))) % n;
    const target = track.samples[aheadIndex].pos;
    const desiredYaw = Math.atan2(target.x - car.x, target.z - car.z);
    const error = angleDelta(car.yaw, desiredYaw);
    const steer = clamp(error * 2.1, -1, 1);

    const a = track.samples[(proj.i + 10) % n].tangent;
    const b = track.samples[(proj.i + 38) % n].tangent;
    const turn = Math.abs(angleDelta(Math.atan2(a.x, a.z), Math.atan2(b.x, b.z)));
    let targetSpeed = MAX_SPEED * clamp(1 - turn * 0.34, 0.46, 1);
    if (proj.dist > track.width * 0.5) targetSpeed = Math.max(targetSpeed, 12);
    const throttle = car.speed < targetSpeed ? 1 : 0;
    const brake = car.speed > targetSpeed + 5 ? 1 : 0;
    return { steer, throttle, brake };
  }

  updateLapProgress(car, proj) {
    const onSurface = proj.dist < this.track.width * 0.62 + 5;
    if (!onSurface) return;
    const p = proj.progress;
    const prev = car.lastProgress;

    if (prev > 0.72 && p < 0.28) {
      if ((car.sectors & 0b1110) === 0b1110) this.completeLap(car);
      car.sectors = 0;
    } else if (prev < 0.28 && p > 0.72) {
      car.sectors = 0;
    }

    const sector = Math.min(3, Math.floor(p * 4));
    if (sector >= 1) car.sectors |= 1 << sector;
    car.lastProgress = p;
  }

  completeLap(car) {
    const now = this.raceElapsed();
    car.lap += 1;
    const lapTime = now - car.lapStartTime;
    car.lapStartTime = now;
    car.lastLap = lapTime;
    if (this.bestLap == null || lapTime < this.bestLap) this.bestLap = lapTime;

    if (car.lap >= this.laps) {
      car.finished = true;
      car.finishTime = now;
      car.speed = 0;
      this.input = { steer: 0, throttle: 0, brake: 0 };
      this.sendAcc = 0.05;
      if (car.local) {
        this.cb.onFinish?.({ time: now, bestLap: this.bestLap, lastLap: lapTime });
      }
    } else if (car.local) {
      this.cb.onLap?.({ lap: car.lap, lapTime, bestLap: this.bestLap });
    }
  }

  // ------------------------------------------------------------ frame

  updateRemotes(dt) {
    const targetTime = this.serverNow() - INTERP_DELAY_MS;
    for (const car of this.cars.values()) {
      if (car.local) continue;
      const buffer = car.buffer;
      if (!buffer.length) continue;

      let a = null;
      let b = null;
      for (let i = 0; i < buffer.length; i++) {
        if (buffer[i].t <= targetTime) a = buffer[i];
        else {
          b = buffer[i];
          break;
        }
      }

      if (a && b) {
        const span = Math.max(1, b.t - a.t);
        const f = clamp((targetTime - a.t) / span, 0, 1);
        car.x = lerp(a.x, b.x, f);
        car.z = lerp(a.z, b.z, f);
        car.yaw = a.yaw + angleDelta(a.yaw, b.yaw) * f;
      } else if (a) {
        const k = 1 - Math.exp(-dt * 12);
        car.x = lerp(car.x, a.x, k);
        car.z = lerp(car.z, a.z, k);
        car.yaw += angleDelta(car.yaw, a.yaw) * k;
      } else {
        const first = buffer[0];
        const k = 1 - Math.exp(-dt * 12);
        car.x = lerp(car.x, first.x, k);
        car.z = lerp(car.z, first.z, k);
        car.yaw += angleDelta(car.yaw, first.yaw) * k;
      }

      if (buffer.length > 2) {
        while (buffer.length > 2 && buffer[1].t < targetTime - 800) buffer.shift();
      }
    }
  }

  syncCarMeshes(dt) {
    for (const car of this.cars.values()) {
      car.obj.group.position.set(car.x, 0, car.z);
      car.obj.group.rotation.y = car.yaw;
      const lean = car.local ? -this.input.steer * 0.05 : 0;
      car.obj.chassis.rotation.z += (lean - car.obj.chassis.rotation.z) * Math.min(1, dt * 8);
      const spin = car.speed * dt;
      for (const wheel of car.obj.wheels) wheel.rotation.x -= spin / 0.38;
    }
  }

  updateCamera(dt) {
    const car = this.localCar;
    if (!car || this.mode === 'menu') {
      this.orbitAngle += dt * 0.055;
      this.placeOrbitCamera(this.track, false);
      return;
    }

    const forward = new THREE.Vector3(Math.sin(car.yaw), 0, Math.cos(car.yaw));
    const portrait = this.camera.aspect < 0.9;
    const distance = portrait ? 11.5 : 8.6;
    const height = portrait ? 5.4 : 4.2;
    const target = new THREE.Vector3(car.x, height, car.z).addScaledVector(forward, -distance);

    if (!this.cameraReady) {
      this.camera.position.copy(target);
      this.cameraReady = true;
    } else {
      this.camera.position.lerp(target, 1 - Math.exp(-dt * 5.5));
    }
    const look = new THREE.Vector3(car.x, 0.95, car.z).addScaledVector(forward, 5.5);
    this.camera.lookAt(look);

    const targetFov = 62 + Math.min(10, Math.abs(car.speed) * 0.2);
    this.camera.fov = lerp(this.camera.fov, targetFov, 1 - Math.exp(-dt * 3));
    this.camera.updateProjectionMatrix();
  }

  placeOrbitCamera(track, immediate = false) {
    if (!track) return;
    let cx = 0;
    let cz = 0;
    let maxR = 0;
    for (const sample of track.samples) {
      cx += sample.pos.x;
      cz += sample.pos.z;
    }
    cx /= track.samples.length;
    cz /= track.samples.length;
    for (const sample of track.samples) {
      maxR = Math.max(maxR, Math.hypot(sample.pos.x - cx, sample.pos.z - cz));
    }
    const radius = maxR * 1.25 + 40;
    const height = maxR * 0.72 + 28;
    const x = cx + Math.sin(this.orbitAngle) * radius;
    const z = cz + Math.cos(this.orbitAngle) * radius;
    if (immediate) this.camera.position.set(x, height, z);
    else this.camera.position.lerp(new THREE.Vector3(x, height, z), 0.06);
    this.camera.lookAt(cx, 2, cz);
    if (this.camera.fov !== 60) {
      this.camera.fov = 60;
      this.camera.updateProjectionMatrix();
    }
  }

  emitHud() {
    if (!this.localCar) return;
    this.cb.onHud?.(this.getLocalInfo());
  }

  animate(now) {
    if (this.disposed) return;
    requestAnimationFrame(this.animate);
    const dt = Math.min(0.25, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;

    if (this.mode !== 'menu' && this.localCar) {
      if (!this.started && performance.now() >= this.startAtPerf) {
        this.started = true;
        this.raceStartPerf = performance.now();
        this.bestLap = null;
        this.lastLap = null;
        for (const car of this.cars.values()) car.lapStartTime = 0;
        this.emitHud();
      }
      if (this.started) {
        this.physicsAcc += dt;
        let steps = 0;
        while (this.physicsAcc >= FIXED_STEP && steps < 15) {
          this.stepLocal(FIXED_STEP);
          this.physicsAcc -= FIXED_STEP;
          steps++;
        }
        if (steps >= 15) this.physicsAcc = 0;

        this.sendAcc += dt;
        if (this.sendAcc >= 1 / 20) {
          this.sendAcc = 0;
          const snapshot = this.getLocalSnapshot();
          if (snapshot && !this.localCar.finished) this.cb.onState?.(snapshot);
        }
        this.hudAcc += dt;
        if (this.hudAcc >= 0.1) {
          this.hudAcc = 0;
          this.emitHud();
        }
      }
    }

    this.updateRemotes(dt);
    this.syncCarMeshes(dt);
    this.updateCamera(dt);
    this.renderer.render(this.scene, this.camera);
  }

  onResize() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener('resize', this.onResize);
    this.clearCars();
    if (this.track) disposeObject(this.track.group);
    this.renderer.dispose();
  }
}
