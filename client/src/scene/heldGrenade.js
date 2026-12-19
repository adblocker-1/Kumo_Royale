// Granate in der Hand (Ich-Sicht): Waffe runter, rechte Hand holt die Granate hervor, die linke Hand zieht den
// Sicherungsstift am Ring heraus, dann holt der Arm über die Schulter aus und hält die Granate „gespannt“,
// bis die Taste losgelassen wird. Beim Loslassen schwingt der Arm nach vorn, die Granate verlässt die Hand
// (bei der Sprenggranate springt der Bügel ab) und die Waffe kommt zurück.
// Alles auf VIEW_LAYER (wie Waffe und Karte in der Hand): nach der Welt gezeichnet, nie in Wänden.
// Kosten: zwei Unterarme, zwei Hände, ein kleines Granatenmodell; nur sichtbar, solange geworfen wird.
import * as THREE from 'three';
import { VIEW_LAYER } from './viewmodel.js';
import { makeHand, makeGripHand } from './wardrobe.js';
import { forearm } from './characters.js';
import { mesh, toon } from './toon.js';
import { createGrenadeMesh } from './grenades.js';
import { THROW } from '../../../shared/grenades.js';

// Zeiten in Sekunden. Ziehen bis Ausholen dauert zusammen THROW.cock, das Loslassen der Granate liegt bei
// THROW.release nach Beginn des Wurfschwungs: genau dann wirft auch der Server.
const COCK = THROW.cock;
export const GRENADE_ANIM = {
  draw: COCK * 0.25, // Granate kommt hoch
  reach: COCK * 0.22, // linke Hand greift den Ring
  pull: COCK * 0.23, // Stift raus
  wind: COCK * 0.3, // Ausholen über die Schulter
  throw: 0.32, // Wurf bis zum Ende des Durchschwungs
  release: THROW.release, // ab Wurfbeginn: Granate verlässt die Hand
  lower: 0.22, // Arm aus dem Bild
};
export const COCK_TIME = COCK;

const GRENADE_SCALE = 0.55; // Modell der Bodenbeute ist bewusst groß, in der Hand Handgröße
const FOREARM = 0.253;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _d = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();

// Haltungen der Arme im Kameraraum: Handgelenk w, Richtung Ellbogen → Handgelenk d, Drehung um den Unterarm r
// (0: Handrücken zeigt nach außen-oben)
const R = {
  low: { w: [0.34, -0.62, -0.34], d: [-0.1, 0.9, -0.4], r: 0.2 },
  ready: { w: [0.135, -0.17, -0.42], d: [-0.32, 0.7, -0.62], r: 0.55 },
  pulled: { w: [0.15, -0.155, -0.43], d: [-0.3, 0.72, -0.62], r: 0.6 },
  cocked: { w: [0.25, -0.03, -0.48], d: [0.25, 0.95, 0.25], r: -0.7 },
  over: { w: [0.11, 0.07, -0.5], d: [-0.12, 0.55, -0.85], r: 0.1 },
  follow: { w: [-0.06, -0.3, -0.48], d: [-0.35, -0.2, -0.9], r: 0.5 },
  gone: { w: [-0.05, -0.75, -0.36], d: [-0.2, -0.6, -0.75], r: 0.5 },
};
const L = {
  low: { w: [-0.32, -0.62, -0.34], d: [0.15, 0.9, -0.4], r: 0 },
  ring: { w: [0.035, -0.1, -0.43], d: [0.62, 0.55, -0.56], r: 0.35 },
  pulled: { w: [-0.15, -0.19, -0.43], d: [0.5, 0.6, -0.62], r: 0.5 },
  aim: { w: [-0.2, -0.13, -0.6], d: [0.2, 0.45, -0.88], r: -0.1 },
};

const ease = (t) => THREE.MathUtils.smootherstep(t, 0, 1);
const clamp01 = (t) => Math.min(1, Math.max(0, t));

// Basis eines Arms: −y zeigt vom Handgelenk zum Ellbogen (wie in forearm()), x = Handrücken (side·x)
export function armQuat(dir, roll, side, target) {
  _y.fromArray(dir).normalize().negate();
  _x.set(side, 0.35, 0).addScaledVector(_y, -_y.dot(_v.set(side, 0.35, 0))).normalize();
  _x.applyAxisAngle(_y, roll * side);
  _z.crossVectors(_x, _y);
  return target.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}

function lerpPose(a, b, t, side, out) {
  out.w.lerpVectors(_v.fromArray(a.w), _w.fromArray(b.w), t);
  armQuat(a.d, a.r, side, _qa);
  armQuat(b.d, b.r, side, _qb);
  out.q.slerpQuaternions(_qa, _qb, t);
  return out;
}

// Arm als Gruppe am Ellbogen; Hand am Handgelenk (y = −0.253); Oberarmärmel nach hinten aus dem Bild
export function buildArm(def, side, hand) {
  const arm = new THREE.Group();
  arm.add(forearm(def, side));
  const upper = mesh(new THREE.CylinderGeometry(0.056, 0.05, 0.34, 14), toon(def.colors.top, { rim: 0.28 }), { outline: 0.0032 });
  upper.position.y = 0.15;
  arm.add(upper);
  hand(arm);
  return arm;
}

export function placeArm(arm, pose) {
  arm.quaternion.copy(pose.q);
  arm.position.copy(_d.set(0, FOREARM, 0).applyQuaternion(pose.q)).add(pose.w);
}

export class HeldGrenade {
  constructor(camera) {
    this.camera = camera;
    this.group = new THREE.Group();
    this.group.visible = false;
    camera.add(this.group);
    this.kind = null;
    this.state = 'idle'; // idle | hold | throw
    this.t = 0; // Zeit im Zustand
    this.right = null;
    this.left = null;
    this.armsKey = '';
    this.poseR = { w: new THREE.Vector3(), q: new THREE.Quaternion() };
    this.poseL = { w: new THREE.Vector3(), q: new THREE.Quaternion() };
    this.flying = null; // Granate nach dem Loslassen (kurz, bis sie aus dem Bild ist)
    this.spoon = null; // abspringender Bügel
    this.onPin = null; // Ruf beim Ziehen des Stifts (Klang)
    this.onRelease = null;
  }

  setLayer(obj) {
    obj.traverse((o) => {
      o.layers.set(VIEW_LAYER);
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.frustumCulled = false;
      }
    });
  }

  // Granatenmodell in der Faust; Stift-Ring als eigenes Teil (wandert mit der linken Hand)
  buildGrenade(kind) {
    const g = createGrenadeMesh(kind);
    g.scale.setScalar(GRENADE_SCALE);
    // Ring/Stift und Bügel aus dem Bodenmodell herauslösen, um sie getrennt zu bewegen
    const ring = new THREE.Group();
    const pinRing = mesh(new THREE.TorusGeometry(0.014, 0.0025, 6, 16), '#d8c27a', { outline: false });
    pinRing.rotation.y = Math.PI / 2;
    ring.add(pinRing);
    const pinRod = mesh(new THREE.CylinderGeometry(0.0016, 0.0016, 0.03, 6).rotateZ(Math.PI / 2), '#b9a56a', { outline: false });
    pinRod.position.x = 0.02;
    ring.add(pinRod);
    let lever = null;
    for (const c of [...g.children]) {
      const p = c.geometry?.parameters;
      if (c.geometry?.type === 'TorusGeometry' && p?.radius === 0.02) g.remove(c); // alter Ring
      if (c.geometry?.type === 'BoxGeometry' && p?.height >= 0.11) lever = c;
    }
    return { mesh: g, ring, lever };
  }

  rebuild(def, kind) {
    const key = `${def?.id}:${def?.skin || ''}:${kind}`;
    if (key === this.armsKey) return;
    this.armsKey = key;
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      o.traverse((c) => c.geometry?.dispose());
    }
    if (!def || !kind) return;
    const G = this.buildGrenade(kind);
    this.grenade = G;
    this.right = buildArm(def, 1, (arm) => {
      const { hand, center } = makeGripHand(def, arm, 1, 0.026, 0.024);
      hand.visible = true;
      // Granate in der Faust: Mitte im Griff, Kopf (Zünder) Richtung Daumen
      const holder = new THREE.Group();
      holder.position.copy(center).add(hand.position);
      holder.rotation.set(-Math.PI / 2 + 0.25, 0, 0.15);
      holder.add(G.mesh);
      arm.add(holder);
      this.holder = holder;
    });
    this.left = buildArm(def, -1, (arm) => makeHand(def, arm, -1));
    this.group.add(this.right, this.left);
    // Ring hängt erst am Granatenkopf, nach dem Ziehen an der linken Hand
    this.ringHome = new THREE.Vector3(-0.03, 0.12, 0).multiplyScalar(GRENADE_SCALE);
    G.mesh.add(G.ring);
    G.ring.position.copy(this.ringHome).divideScalar(GRENADE_SCALE);
    G.ring.scale.setScalar(1 / GRENADE_SCALE);
    this.setLayer(this.group);
  }

  // Taste gedrückt (kind) bzw. losgelassen (null). def: Figur für Hände/Ärmel
  start(kind, def) {
    this.kind = kind;
    this.rebuild(def, kind);
    this.reset();
    this.state = 'hold';
    this.t = 0;
    this.pinned = true;
    this.pending = false;
    this.released = false;
    this.flying = null;
    if (this.spoon) this.spoon.visible = false;
    if (this.grenade) {
      this.grenade.mesh.visible = true;
      this.grenade.mesh.add(this.grenade.ring);
      this.grenade.ring.position.copy(this.ringHome).divideScalar(GRENADE_SCALE);
      this.grenade.ring.scale.setScalar(1 / GRENADE_SCALE);
      this.grenade.ring.visible = true;
      if (this.grenade.lever) this.grenade.lever.visible = true;
    }
  }

  // Taste losgelassen: werfen, sobald ausgeholt ist (wie der Server)
  throw() {
    if (this.state !== 'hold') return;
    if (this.t + 1e-6 < COCK_TIME) {
      this.pending = true;
      return;
    }
    this.pending = false;
    this.state = 'throw';
    this.t = 0;
  }

  // Die echte Granate ist in der Welt angekommen: die Granate im Kameraraum verschwindet
  handOff() {
    if (this.flying) {
      this.grenade.mesh.visible = false;
      this.flying = null;
    }
  }

  // Kein Schuss: solange die Granate in der Hand ist und kurz nach dem Wurf (Server: 0,35 s Pause)
  get blocksFire() {
    return this.state === 'hold' || (this.state === 'throw' && this.t < GRENADE_ANIM.release + 0.35);
  }

  cancel() {
    this.state = 'idle';
    this.group.visible = false;
  }

  // Anteil, um den die Waffe gerade gesenkt ist (0 = Waffe normal, 1 = ganz weg)
  get weaponDown() {
    if (this.state === 'idle') return 0;
    if (this.state === 'hold') return clamp01(this.t / 0.12);
    const A = GRENADE_ANIM;
    return 1 - clamp01((this.t - A.throw - A.lower * 0.5) / 0.2);
  }

  get busy() {
    return this.state !== 'idle';
  }

  update(dt, moving = false) {
    if (this.state === 'idle' || !this.right) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    this.t += dt;
    const A = GRENADE_ANIM;
    const t = this.t;
    const R1 = this.poseR, L1 = this.poseL;
    if (this.state === 'hold') {
      const t1 = A.draw, t2 = t1 + A.reach, t3 = t2 + A.pull, t4 = t3 + A.wind;
      // rechte Hand
      if (t < t1) lerpPose(R.low, R.ready, ease(t / t1), 1, R1);
      else if (t < t3) lerpPose(R.ready, R.pulled, ease((t - t2) / A.pull), 1, R1);
      else lerpPose(R.pulled, R.cocked, ease((t - t3) / A.wind), 1, R1);
      // linke Hand: hoch zum Ring, ziehen, dann nach vorn (zeigt aufs Ziel)
      if (t < t1) lerpPose(L.low, L.low, 0, -1, L1);
      else if (t < t2) lerpPose(L.low, L.ring, ease((t - t1) / A.reach), -1, L1);
      else if (t < t3) lerpPose(L.ring, L.pulled, ease((t - t2) / A.pull), -1, L1);
      else lerpPose(L.pulled, L.aim, ease((t - t3) / A.wind), -1, L1);
      // gespannt: leichtes Zittern/Atmen
      if (t > t4) {
        const b = t - t4;
        R1.w.y += Math.sin(b * 2.4) * 0.004 + (moving ? Math.sin(b * 9) * 0.006 : 0);
        R1.w.x += Math.sin(b * 1.7) * 0.003;
        L1.w.y += Math.sin(b * 2.4 + 0.8) * 0.004;
      }
      if (this.pinned && t > t2 + A.pull * 0.35) this.pullPin();
      if (this.pending && t + 1e-6 >= COCK_TIME) {
        // Früh losgelassen: Wurf beginnt genau mit dem Ende des Ausholens
        this.pending = false;
        this.state = 'throw';
        this.t = t - COCK_TIME;
      }
    } else {
      // Wurf: Arm schwingt über die Schulter nach vorn und links unten durch, linke Hand zieht nach unten weg
      const k = t / A.throw;
      if (k < 0.45) lerpPose(R.cocked, R.over, ease(k / 0.45), 1, R1);
      else if (k < 1) lerpPose(R.over, R.follow, ease((k - 0.45) / 0.55), 1, R1);
      else lerpPose(R.follow, R.gone, ease((t - A.throw) / A.lower), 1, R1);
      lerpPose(L.aim, L.low, ease(clamp01(t / (A.throw + A.lower * 0.6))), -1, L1);
      if (!this.released && t >= A.release) this.release();
      if (t > A.throw + A.lower * 0.5 + 0.2) this.cancel();
    }
    placeArm(this.right, R1);
    placeArm(this.left, L1);
    this.updateFlying(dt);
  }

  // Ring mit Stift wechselt an die linke Hand
  pullPin() {
    this.pinned = false;
    const ring = this.grenade.ring;
    this.left.updateMatrixWorld(true);
    ring.removeFromParent();
    this.left.add(ring);
    ring.scale.setScalar(1);
    // in den Fingern der linken Hand (Fingerspitzen rund 9 cm unter dem Handgelenk)
    ring.position.set(0.03, -FOREARM - 0.1, -0.02);
    ring.rotation.set(0.2, 0.4, 0.3);
    ring.scale.setScalar(1.25);
    this.onPin?.(this.kind);
  }

  // Granate verlässt die Hand: fliegt im Kameraraum nach vorn aus dem Bild (die echte Granate in der Welt
  // übernimmt), der Bügel springt zur Seite ab
  release() {
    this.released = true;
    const m = this.grenade.mesh;
    this.group.updateMatrixWorld(true);
    const p = new THREE.Vector3();
    m.getWorldPosition(p);
    this.camera.worldToLocal(p);
    m.removeFromParent();
    this.group.add(m);
    m.position.copy(p);
    m.quaternion.identity();
    this.flying = { v: new THREE.Vector3(-0.4, 0.9, -7), spin: 14 };
    const lever = this.grenade.lever;
    if (lever && this.kind === 'frag') {
      lever.visible = false;
      if (!this.spoon) {
        this.spoon = mesh(new THREE.BoxGeometry(0.009, 0.06, 0.006), '#b8bec4', { outline: false });
        this.group.add(this.spoon);
        this.setLayer(this.spoon);
      }
      this.spoon.visible = true;
      this.spoon.position.copy(p).add(_v.set(0.02, 0.03, 0));
      this.spoon.userData.v = new THREE.Vector3(1.1, 1.4, -1.6);
    }
    this.onRelease?.(this.kind);
  }

  updateFlying(dt) {
    const f = this.flying;
    if (f) {
      const m = this.grenade.mesh;
      f.v.y -= 9 * dt;
      m.position.addScaledVector(f.v, dt);
      m.rotation.x -= f.spin * dt;
      if (m.position.z < -4) {
        m.visible = false;
        this.flying = null;
      }
    }
    const s = this.spoon;
    if (s?.visible) {
      s.userData.v.y -= 9 * dt;
      s.position.addScaledVector(s.userData.v, dt);
      s.rotation.z += 22 * dt;
      s.rotation.x += 9 * dt;
      if (s.position.y < -1) s.visible = false;
    }
  }

  // Granate gehört wieder in die Faust (nächster Wurf)
  reset() {
    if (!this.grenade) return;
    const m = this.grenade.mesh;
    if (m.parent !== this.holder) {
      m.removeFromParent();
      this.holder.add(m);
      m.position.set(0, 0, 0);
      m.rotation.set(0, 0, 0);
    }
  }
}
