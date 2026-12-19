// Waffe in der Ich-Sicht (Ich-Perspektive und Zielen): dasselbe Modell wie in der Hand der Figur, gehalten von
// den Händen und Unterarmen der eigenen Figur, dazu ein Visier (Kimme und Korn, Rotpunkt, Leuchtkreis oder
// Leuchtpunkt der Panzerfaust). Beim Zielen liegt die Visierlinie genau in der Bildmitte, also dort, wo der Schuss hingeht.
// Alles liegt auf der Ebene VIEW_LAYER und wird nach der Welt gezeichnet (eigene Tiefe), damit die Waffe
// nicht in Wänden verschwindet. Gezeichnet wird mit einer eigenen Kamera (viewCamera): gleicher Standort wie
// die Spielkamera, aber festes Sichtfeld und naher Clip. So sieht die Waffe bei jedem Sichtfeld (60–100°) und
// jedem Zoom gleich aus und wird nie vom Clip der Spielkamera angeschnitten.
import * as THREE from 'three';
import { boltPhase, createWeaponMesh, holdOf, poseBolt, sightMount } from './weapons.js';
import { makeGripHand, makeHand } from './wardrobe.js';
import { forearm } from './characters.js';
import { mesh, toon } from './toon.js';
import { weaponStats } from '../../../shared/weapons.js';

export const VIEW_LAYER = 3;

// Sichtfeld der Waffenkamera aus der Hüfte (Grad); beim Zielen etwas enger (die Waffe rückt näher)
export const VIEW_FOV = 54;
export const viewCamera = new THREE.PerspectiveCamera(VIEW_FOV, 1, 0.02, 20);
viewCamera.matrixAutoUpdate = false; // Lage kommt jedes Bild von der Spielkamera (pipeline.js)
viewCamera.layers.set(VIEW_LAYER);

// Sichtfeld der Waffenkamera beim Zielen mit Vergrößerung zoom
export function viewFovFor(zoom, e) {
  const half = Math.tan(THREE.MathUtils.degToRad(VIEW_FOV / 2)) / (1 + (THREE.MathUtils.clamp(zoom, 1, 2) - 1) * 0.18 * e);
  return THREE.MathUtils.radToDeg(2 * Math.atan(half));
}

// Hüfthaltung: Lage des Griffs vor dem Auge [rechts, unten, vorn] (m) und Drehung [nach oben, links, Kippen]
const HIP = {
  long: { at: [0.16, -0.205, -0.37], rot: [-0.02, 0.06, -0.1] },
  pistol: { at: [0.13, -0.17, -0.42], rot: [0.1, 0.12, -0.1] },
  revolver: { at: [0.13, -0.17, -0.42], rot: [0.1, 0.12, -0.1] },
  rocket: { at: [0.17, -0.2, -0.34], rot: [0.04, 0.08, -0.06] },
  // Langer Schaft (Pufferrohr): weiter vorn, sonst füllt er rechts unten das Bild
  rifle: { at: [0.18, -0.235, -0.42], rot: [0.03, 0.1, -0.1] },
  smg: { at: [0.16, -0.215, -0.47], rot: [-0.02, 0.08, -0.1] },
};
// Zielen: Abstand des Griffs vor dem Auge (m). Zielfernrohre näher (Augenabstand zum Okular),
// Pistolen mit gestreckten Armen weiter weg. Panzerfaust liegt auf der Schulter: eigener Wert über rear.
const AIM_GRIP = { pistol: 0.36, revolver: 0.36, dmr: 0.24, sniper: 0.24, lmg: 0.26, shotgun: 0.26, autoshotgun: 0.22 };
const AIM_GRIP_LONG = 0.3;
// Hände nur in der Ich-Sicht etwas verschoben (Waffenraum, m): r = Schusshand, l = Stützhand. Das Auge liegt
// beim Zielen dicht über Schaft und Handschutz; was dort höher als die Waffe ist, steht im Bild über ihr
const VIEW_HANDS = {
  pistol: { l: [0.025, -0.012, 0] },
  revolver: { l: [0.025, -0.012, 0] },
  shotgun: { r: [0, -0.024, 0.014], l: [0, -0.012, 0], rake: 0.3 },
  autoshotgun: { r: [0, -0.012, 0.006], l: [0, -0.01, 0], rake: 0.45 },
  lmg: { l: [0, -0.015, 0] },
  sniper: { r: [0, -0.01, 0] },
};
// Je Waffe: Oberkante der Schiene (y), Lage des Visiers entlang des Laufs (z) und bei Kimme und Korn
// die Positionen von Korn (vorn) und Kimme (hinten). Zielfernrohre: y = Mitte des Rohrs.
const MOUNT = {
  pistol: { y: 0.09, front: -0.18, rear: 0.0 },
  revolver: { y: 0.08, front: -0.3, rear: 0.0 },
  shotgun: { y: 0.0775, front: -0.73, rear: 0.11 },
  smg: { y: 0.095, mid: -0.08 },
  autoshotgun: { y: 0.098, mid: -0.02 },
  rifle: { y: 0.102, mid: -0.1 },
  lmg: { y: 0.12, mid: -0.08 },
  dmr: { y: 0.13 },
  sniper: { y: 0.14 },
  // Panzerfaust: das Auge sitzt links neben dem Rohr (side) und schaut daran vorbei; das Rohr liegt rechts
  // unten im Bild und ragt hinter das Auge (rear = Augenpunkt statt Waffenende)
  rocket: { y: 0.05, mid: -0.32, side: -0.17, rear: 0.2 },
};

const metal = new THREE.MeshStandardMaterial({ color: '#1c1e29', metalness: 0.3, roughness: 0.45 });
const glowDot = new THREE.MeshBasicMaterial({ color: '#ff5a3c' });
const glass = new THREE.MeshBasicMaterial({ color: '#bfe3ff', transparent: true, opacity: 0.12, depthWrite: false });

function block(group, w, h, d, x, y, z, mat = metal) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  group.add(m);
  return m;
}

// Rahmen eines Reflexvisiers: vier Stäbe um ein Glas, darunter ein Fuß auf der Schiene
function frame(group, w, h, t, y, z, rail) {
  block(group, w, t, 0.03, 0, y + h / 2 - t / 2, z);
  block(group, t, h, 0.03, -w / 2 + t / 2, y, z);
  block(group, t, h, 0.03, w / 2 - t / 2, y, z);
  block(group, w, t * 1.4, 0.04, 0, y - h / 2 + t * 0.7, z);
  const foot = Math.max(0.004, y - h / 2 - rail);
  block(group, w * 0.7, foot, 0.05, 0, rail + foot / 2, z);
  block(group, w - 2 * t, h - 2 * t, 0.002, 0, y, z, glass);
}

const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _t = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

// Unterarm am Handgelenk (wrist: Gruppe im Waffenraum, Unterarm läuft dort entlang +y), Ellbogen in Richtung
// toward (Waffenraum): nach hinten unten aus dem Bild
function attachForearm(def, side, wrist, toward) {
  const pivot = new THREE.Group();
  wrist.add(pivot);
  wrist.updateMatrix();
  const dir = toward.clone().normalize().applyQuaternion(_q.copy(wrist.quaternion).invert());
  pivot.quaternion.setFromUnitVectors(UP, dir);
  wrist.userData.arm = pivot;
  wrist.userData.armQ = pivot.quaternion.clone();
  const elbow = forearm(def, side);
  elbow.position.y = 0.253;
  pivot.add(elbow);
  // Oberarm gerade weiter (Ärmel), damit der Arm nie mitten im Bild endet
  const upper = mesh(new THREE.CylinderGeometry(0.056, 0.05, 0.34, 14), toon(def.colors.top, { rim: 0.28 }), { outline: 0.0032 });
  upper.position.y = 0.253 + 0.15;
  pivot.add(upper);
}

// Hände und Unterarme an die Waffe (Waffenraum = Raum der Gruppe). Griffhand rechts wie an der Figur, Stützhand
// links an Handschutz oder Griff. Nahkampfklinge: Faust um den Griff.
function addHands(group, id, def) {
  const H = holdOf(id);
  const wrist = new THREE.Group(); // Handgelenk der Schusshand
  group.add(wrist);
  group.userData.wrist = wrist;
  if (!H) {
    // Klinge: wie an der Figur (Halterung 4,7 cm unter dem Handgelenk, um −90° um x gedreht)
    wrist.matrix.copy(_m.makeRotationX(-Math.PI / 2).setPosition(0, -0.047, 0)).invert();
    wrist.matrix.decompose(wrist.position, wrist.quaternion, wrist.scale);
    const fist = makeHand(def, wrist, 1);
    fist.position.y = 0;
    attachForearm(def, 1, wrist, new THREE.Vector3(0.25, -0.35, 1));
    return;
  }
  const V = VIEW_HANDS[id] || {};
  const [gy, gz, a, b, rake0] = H.grip;
  const rake = V.rake ?? rake0;
  const R = makeGripHand(def, wrist, 1, a, b);
  R.hand.position.y = 0;
  R.hand.rotation.x = -rake;
  R.hand.visible = true;
  R.hand.updateMatrix();
  const c = R.center.clone().applyMatrix4(R.hand.matrix);
  // Waffe (x, y, z) liegt im Handgelenksraum bei mount + (x, z, −y); hier umgekehrt das Handgelenk im Waffenraum
  wrist.matrix.copy(_m.makeRotationX(-Math.PI / 2).setPosition(c.x, c.y - gz, c.z + gy)).invert();
  wrist.matrix.decompose(wrist.position, wrist.quaternion, wrist.scale);
  if (V.r) wrist.position.add(_t.fromArray(V.r));
  wrist.userData.rest = wrist.position.clone();
  wrist.userData.restQ = wrist.quaternion.clone();
  attachForearm(def, 1, wrist, new THREE.Vector3(0.15, -1, 0.45));
  // Stützhand: Handfläche unter dem Handschutz (Achse z) bzw. seitlich am senkrechten Griff (Achse y)
  const f = H.fore;
  const left = new THREE.Group();
  group.add(left);
  const L = makeGripHand(def, left, -1, f.a, f.b, f.axis === 'z' ? 'side' : 'wrap');
  L.hand.position.y = 0;
  L.hand.visible = true;
  const Z = f.axis === 'y' ? new THREE.Vector3(0, -1, 0) : new THREE.Vector3(0, 0, 1);
  const X = f.axis === 'y' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(f.roll || 0, 1, 0).normalize();
  const Y = new THREE.Vector3().crossVectors(Z, X);
  left.quaternion.setFromRotationMatrix(_m.makeBasis(X, Y, Z));
  left.position.fromArray(f.at).sub(L.center.clone().applyQuaternion(left.quaternion));
  if (V.l) left.position.add(_t.fromArray(V.l));
  left.userData.rest = left.position.clone();
  left.userData.restQ = left.quaternion.clone();
  group.userData.left = left;
  const pistol = f.axis === 'y';
  attachForearm(def, -1, left, pistol ? new THREE.Vector3(-0.2, -1, 0.5) : new THREE.Vector3(-0.6, -1, 0.45));
}

// Baut die Waffe samt Visier und (mit def) Händen. Rückgabe: Gruppe, Höhe der Visierlinie und Mündung (lokal)
export function createViewModel(id, rarity, def = null, skin = null) {
  const W = weaponStats(id, rarity);
  const group = new THREE.Group();
  const gun = createWeaponMesh(id, rarity, skin);
  group.add(gun);
  if (def) addHands(group, id, def);
  const m = sightMount(id) || MOUNT[id] || { y: 0.1, mid: -0.1 };
  const sight = W.aim?.sight || 'iron';
  let line = m.y;
  if (id === 'blade') {
    line = 0;
  } else if (sight === 'iron' && m.line !== undefined) {
    // Echtes Modell mit eigener Kimme und eigenem Korn: nur der Leuchtpunkt auf dem Korn kommt dazu
    line = m.line;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0035, 8, 6), glowDot);
    dot.position.set(0, line - 0.0025, m.front);
    group.add(dot);
  } else if (sight === 'iron') {
    // Korn vorn (mit Leuchtpunkt), Kimme hinten mit Kerbe; Oberkante beider = Visierlinie
    line = m.y + 0.028;
    block(group, 0.008, 0.06, 0.01, 0, line - 0.03, m.front);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0045, 8, 6), glowDot);
    dot.position.set(0, line - 0.002, m.front - 0.002);
    group.add(dot);
    for (const s of [-1, 1]) block(group, 0.018, 0.032, 0.014, s * 0.016, line - 0.016, m.rear);
  } else if (sight === 'red') {
    line = m.y + 0.034;
    frame(group, 0.064, 0.05, 0.007, line, m.mid, m.y);
  } else if (sight === 'rocket') {
    // Panzerfaust: kein Visier am Rohr (Felix, 17.12.); das Auge schaut links am Rohr vorbei, Leuchtpunkt und
    // Entfernungsmarken zeichnet das Overlay in der Bildmitte. Rohr etwas tiefer, damit es nicht die obere
    // Bildhälfte füllt
    line = m.y + 0.07;
  } else if (sight === 'holo') {
    line = m.y + 0.044;
    frame(group, 0.088, 0.066, 0.009, line, m.mid, m.y);
  }
  group.traverse((o) => {
    o.layers.set(VIEW_LAYER);
    if (o.isMesh) {
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = false;
    }
  });
  const box = new THREE.Box3().setFromObject(gun);
  const H = holdOf(id);
  const grip = H ? new THREE.Vector3(0, H.grip[0], H.grip[1]) : new THREE.Vector3();
  const side = m.side || 0;
  // Zielen: Griff so weit vor dem Auge, dass Visier und Hände gut sitzen (Panzerfaust: Augenpunkt rear)
  const aimZ = id === 'rocket' ? -(m.rear + 0.3) : -(AIM_GRIP[id] ?? AIM_GRIP_LONG) - grip.z;
  return {
    group, line, sight, side, grip, aimZ,
    hip: HIP[id] || HIP.long,
    wrist: group.userData.wrist || null,
    left: group.userData.left || null,
    gun,
    fore: H ? new THREE.Vector3(...H.fore.at) : null,
    reloadKind: gun.userData.reload?.key || null,
    bolt: gun.userData.bolt || null,
    muzzle: gun.userData.muzzle?.clone() || new THREE.Vector3(0, Math.min(line - 0.04, 0.04), box.min.z),
  };
}

const _e = new THREE.Euler();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _g = new THREE.Vector3();

// Wo der Knauf des Kammerstängels gerade ist (Waffenraum)
function knobAt(bolt, p, target) {
  return target.set(bolt.knob[0] - bolt.axis[0], bolt.knob[1] - bolt.axis[1], bolt.knob[2])
    .applyAxisAngle(_v.set(0, 0, 1), bolt.lift * p.lift)
    .add(_g.set(bolt.axis[0], bolt.axis[1], bolt.pull * p.pull));
}

// Nachladen in der Ich-Sicht: Kippen (tilt) und Mündung hoch (pitch) je Art [Drehung x, y, z, Lage x, y, z]
const RELOAD_TILT = {
  mag: [0.12, 0.08, -0.55, -0.06, 0.02, -0.05],
  port: [0.05, 0.12, -0.9, -0.06, 0.02, -0.04],
  cyl: [0.05, 0.1, 0.35, -0.07, 0.0, -0.1],
};
const LEFT_SHOULDER = new THREE.Vector3(-0.22, -0.42, 0.12); // Kameraraum
const RELOAD_PITCH = {
  cyl: [0.8, 0.2, 0.2, -0.02, 0.02, -0.02],
  warhead: [0.25, 0.6, 0.1, 0.18, -0.1, 0.29],
};

// Lage der Waffe vor der Kamera. s: e (0 = Hüfte, 1 = Zielen), bob [x, y], sway [x, y], run (Sprint 0–1),
// kick (Rückstoß 0–1), bolt (Repetieren 0–1), reload (Zustand aus reload.js reloadPose oder nichts). Gedreht wird um den Griff, beim Zielen liegt die Visierlinie
// genau auf der Bildmitte.
export function poseViewModel(vm, s) {
  const g = vm.group, e = s.e, free = 1 - e, run = s.run * free;
  const B = boltPhase(s.bolt || 0);
  const hip = vm.hip;
  // Griff: aus der Hüfte rechts unten, beim Zielen unter der Visierlinie
  const gx = THREE.MathUtils.lerp(hip.at[0], -vm.side, e);
  const gy = THREE.MathUtils.lerp(hip.at[1], -vm.line + vm.grip.y, e);
  const gz = THREE.MathUtils.lerp(hip.at[2], vm.aimZ + vm.grip.z, e);
  // Repetieren: Waffe nach links gekippt und etwas tiefer, damit die rechte Hand an den Stängel kommt
  const tilt = B.tilt;
  // Nachladen: Waffe gekippt bzw. Mündung hoch, kleiner Stoß beim Einrasten
  const R = s.reload?.active ? s.reload : null;
  const rt = (R && RELOAD_TILT[vm.reloadKind || 'mag']) || RELOAD_TILT.mag, rp = (R && RELOAD_PITCH[vm.reloadKind]) || null;
  const a = R ? R.tilt : 0, b = R && rp ? R.pitch : 0, rk = R ? R.kick : 0;
  const rx = a * rt[0] + (rp ? b * rp[0] : 0) + rk * 0.04, ry = a * rt[1] + (rp ? b * rp[1] : 0), rz = a * rt[2] + (rp ? b * rp[2] : 0);
  _e.set(
    s.kick * 0.05 + free * hip.rot[0] - run * 0.45 + tilt * 0.12 + rx,
    free * hip.rot[1] + run * 0.55 + tilt * 0.1 + ry,
    free * hip.rot[2] - run * 0.2 + tilt * 0.38 + rz,
  );
  g.quaternion.setFromEuler(_e);
  // Stützhand und Unterarm drehen das Kippen nur zum Teil mit, sonst läge der Arm quer im Bild
  if (R && vm.left) {
    _qa.setFromEuler(_e.set(_e.x - rx, _e.y - ry, _e.z - rz));
    _qb.copy(g.quaternion).invert().multiply(_qa).multiply(vm.left.userData.restQ);
    vm.left.quaternion.copy(vm.left.userData.restQ).slerp(_qb, 0.75);
  } else if (vm.left?.userData.restQ) vm.left.quaternion.copy(vm.left.userData.restQ);
  g.position.set(
    gx + s.bob[0] - s.sway[0] * free - run * 0.04 + tilt * 0.02 + a * rt[3] + (rp ? b * rp[3] : 0),
    gy + s.bob[1] - s.sway[1] * free - run * 0.06 - tilt * 0.05 + a * rt[4] + (rp ? b * rp[4] : 0) + rk * 0.012,
    gz + s.kick * 0.04 - tilt * 0.07 + a * rt[5] + (rp ? b * rp[5] : 0),
  ).sub(_v.copy(vm.grip).applyQuaternion(g.quaternion));
  // Stützhand: beim Nachladen vom Handschutz weg (Weg aus reload.js), sonst in Ruhelage. Der Unterarm zeigt
  // dabei zur linken Schulter (unten links hinter der Kamera), damit er nicht quer durchs Bild ragt
  const L = vm.left;
  if (L?.userData.rest) {
    L.position.copy(L.userData.rest).add(R ? R.hand : _v.set(0, 0, 0));
    const arm = L.userData.arm;
    if (arm) {
      const w = R ? THREE.MathUtils.smoothstep(R.hand.length(), 0, 0.08) : 0;
      arm.quaternion.copy(L.userData.armQ);
      if (w > 0) {
        g.updateMatrix();
        L.updateMatrix();
        _m.multiplyMatrices(g.matrix, L.matrix).invert();
        _t.copy(LEFT_SHOULDER).applyMatrix4(_m).normalize(); // Schulter im Raum der Hand (Hand liegt im Ursprung)
        _qa.setFromUnitVectors(UP, _t);
        arm.quaternion.slerp(_qa, w);
      }
    }
  }
  poseBolt(vm.bolt, B);
  // Rechte Hand: vom Griff an den Knauf und mit ihm mit
  const w = vm.wrist;
  if (w?.userData.rest) {
    w.position.copy(w.userData.rest);
    w.quaternion.copy(w.userData.restQ);
    if (vm.bolt && B.hand > 0) {
      const knob = knobAt(vm.bolt, B, _g);
      w.position.addScaledVector(knob.sub(vm.grip), B.hand);
      // Hand dreht sich um den Stängel: Handgelenk nach außen, Finger von oben
      _qa.setFromAxisAngle(_v.set(0, 0, 1), -0.9 * B.hand + 0.6 * B.lift * B.hand);
      _qb.setFromAxisAngle(_v.set(1, 0, 0), 0.4 * B.hand);
      w.quaternion.premultiply(_qb).premultiply(_qa);
    }
  }
}

// Weltlage eines Punkts der Waffe (lokal), wie er im Bild der Spielkamera erscheint: Waffe und Welt haben
// verschiedene Sichtfelder, daher wird der Punkt auf dem Sichtstrahl der Waffenkamera in die Spielkamera übertragen
export function viewPointToWorld(vm, local, camera, target = new THREE.Vector3()) {
  const g = vm.group;
  g.updateMatrix();
  target.copy(local).applyMatrix4(g.matrix); // Kameraraum (die Gruppe hängt direkt an der Kamera)
  const k = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.tan(THREE.MathUtils.degToRad(viewCamera.fov / 2));
  target.x *= k;
  target.y *= k;
  camera.updateMatrixWorld();
  return target.applyMatrix4(camera.matrixWorld);
}
