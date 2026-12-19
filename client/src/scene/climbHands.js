// Klettern in der Ich-Sicht: die Waffe ist weg, beide Hände greifen abwechselnd die Wand hoch. Eine Hand liegt
// an der Wand und wandert beim Hochziehen nach unten aus dem Bild (sie bleibt an der Wand, die Figur steigt),
// die andere greift darüber neu zu. Rutscht die Figur (Klettergrenze), halten beide Hände oben fest.
// Die Hände stehen in einem waagerechten Rahmen vor dem Körper (Blick hoch oder runter dreht sie nicht mit)
// und liegen auf VIEW_LAYER wie Waffe und Granate: immer vor der Welt, nie in der Wand.
import * as THREE from 'three';
import { VIEW_LAYER } from './viewmodel.js';
import { makeHand } from './wardrobe.js';
import { armQuat, buildArm, placeArm } from './heldGrenade.js';
import { CLIMB_CYCLE } from '../../../shared/constants.js';

// Anteil des Zyklus (CLIMB_CYCLE), den eine Hand an der Wand liegt
const GRIP = 0.68;
// Handgelenk im Kameraraum (waagerecht): oben zugreifen, unten loslassen
const TOP = 0.13;
const BOTTOM = -0.34;
const WALL = -0.5;
const SPREAD = 0.16;

const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const clamp01 = (t) => Math.min(1, Math.max(0, t));
const ease = (t) => t * t * (3 - 2 * t);

// Richtung Ellbogen → Handgelenk: oben steil nach oben, unten flacher nach vorn
const DIR_TOP = [-0.16, 0.95, -0.18];
const DIR_LOW = [-0.22, 0.85, -0.42];
const ROLL = 2.2; // Handrücken zur Kamera, Handfläche zur Wand
const WRIST = 0.7;
const _d = [0, 0, 0];
// Richtungen gelten für die rechte Hand; die linke ist gespiegelt
function mirror(d, side) {
  _d[0] = d[0] * side;
  _d[1] = d[1];
  _d[2] = d[2];
  return _d;
}

export class ClimbHands {
  constructor(camera) {
    this.group = new THREE.Group();
    this.group.visible = false;
    camera.add(this.group);
    this.key = '';
    this.arms = null;
    this.k = 0; // 0 = Hände weg, 1 = Hände an der Wand
    this.dist = 0; // gekletterter Weg (m), treibt den Zyklus
    this.slideK = 0;
    this.poses = [0, 1].map(() => ({ w: new THREE.Vector3(), q: new THREE.Quaternion() }));
  }

  rebuild(def) {
    const key = def ? `${def.id}:${def.skin || ''}` : '';
    if (key === this.key) return;
    this.key = key;
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      o.traverse((c) => c.geometry?.dispose());
    }
    this.arms = null;
    if (!def) return;
    this.arms = [1, -1].map((side) => buildArm(def, side, (arm) => {
      // Handgelenk abgeknickt: Finger zeigen nach oben, Handfläche liegt an der Wand
      makeHand(def, arm, side).rotation.z = WRIST * side;
    }));
    this.group.add(...this.arms);
    this.group.traverse((o) => {
      o.layers.set(VIEW_LAYER);
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.frustumCulled = false;
      }
    });
  }

  // climbing: Figur klettert; vy: senkrechte Geschwindigkeit (m/s, < 0 = rutscht); pitch: Blick hoch/runter
  update(dt, { climbing, vy, pitch, def }) {
    const was = this.k;
    this.k = THREE.MathUtils.damp(this.k, climbing ? 1 : 0, climbing ? 16 : 12, dt);
    if (!climbing && this.k < 0.01) this.k = 0;
    if (this.k <= 0) {
      this.group.visible = false;
      return;
    }
    if (was <= 0) this.dist = CLIMB_CYCLE * 0.2; // Einstieg: rechte Hand greift gerade oben zu, linke zieht
    this.rebuild(def);
    if (!this.arms) return;
    this.group.visible = true;
    // Rahmen waagerecht halten: Kamera ist um pitch geneigt
    this.group.rotation.set(-pitch, 0, 0);
    if (climbing && vy > 0) this.dist += vy * dt;
    this.slideK = THREE.MathUtils.damp(this.slideK, climbing && vy < -0.5 ? 1 : 0, 10, dt);
    const away = 1 - ease(this.k);
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? 1 : -1;
      const P = this.poses[i];
      const u = (((this.dist / CLIMB_CYCLE + i * 0.5) % 1) + 1) % 1;
      let y, z, x, reach;
      if (u < GRIP) {
        // Hand liegt an der Wand und wandert mit dem Hochziehen nach unten
        reach = 0;
        y = TOP + (BOTTOM - TOP) * (u / GRIP);
        z = WALL;
        x = SPREAD;
      } else {
        // Hand löst sich, holt im Bogen (etwas zum Körper hin) nach oben aus und greift neu zu
        const t = (u - GRIP) / (1 - GRIP);
        reach = Math.sin(t * Math.PI);
        y = BOTTOM + (TOP - BOTTOM) * ease(t);
        z = WALL + 0.1 * reach;
        x = SPREAD + 0.04 * reach;
      }
      // Rutschen: beide Hände oben an der Wand, zittern leicht
      const s = this.slideK;
      const shake = s * Math.sin(performance.now() * 0.045 + i * 2) * 0.006;
      y = y + (TOP - 0.06 - y) * s + shake;
      z = z + (WALL - z) * s;
      x = x + (SPREAD - x) * s;
      // Ein- und Ausblenden: Hände kommen von unten ins Bild
      y -= away * 0.55;
      P.w.set(side * x, y, z);
      const h = clamp01((y - BOTTOM) / (TOP - BOTTOM));
      // armQuat dreht um roll · side; die linke Hand braucht die Gegendrehung, darum hier noch einmal · side
      armQuat(mirror(DIR_LOW, side), ROLL * side, side, _q0);
      armQuat(mirror(DIR_TOP, side), (ROLL - 0.25 * reach) * side, side, _q1);
      P.q.slerpQuaternions(_q0, _q1, h);
      placeArm(this.arms[i], P);
    }
  }
}
