// Ausrüstung im Bild (1.42.0): Westen, Helme und Heil-Items als Beute, zerstörbare Holzdeckung
// (ein InstancedMesh je Bauart, zerbrochene Teile fliegen als Bretter davon) und Versorgungskisten
// am Fallschirm mit rotem Rauchsignal.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mesh, toon, canvasTexture } from './toon.js';
import { BREAKABLE, TIER_COLORS, HEALS, AIRDROP, airdropHeight } from '../../../shared/gear.js';
import { addCollider } from '../../../shared/world.js';
import { VIEW_LAYER } from './viewmodel.js';
import { holdingArm } from './heldMap.js';

// ---------- Westen, Helme, Heil-Items ----------

// Schutzweste: Umriss einer Weste (Schultergurte, Halsausschnitt, Armlöcher) mit Platte vorn,
// Farbe der Stufe
let vestShape = null;
function vestGeometry(depth) {
  if (!vestShape) {
    const s = new THREE.Shape();
    s.moveTo(-0.27, -0.31);
    s.lineTo(0.27, -0.31);
    s.lineTo(0.28, 0.06);
    s.quadraticCurveTo(0.17, 0.1, 0.16, 0.26); // Armloch rechts
    s.lineTo(0.15, 0.33);
    s.lineTo(0.07, 0.33);
    s.quadraticCurveTo(0.0, 0.12, -0.07, 0.33); // Halsausschnitt
    s.lineTo(-0.15, 0.33);
    s.lineTo(-0.16, 0.26);
    s.quadraticCurveTo(-0.17, 0.1, -0.28, 0.06); // Armloch links
    s.closePath();
    vestShape = s;
  }
  const geo = new THREE.ExtrudeGeometry(vestShape, { depth, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.02, bevelSegments: 2, curveSegments: 8 });
  geo.translate(0, 0, -depth / 2);
  return geo;
}

export function createVestMesh(tier) {
  const g = new THREE.Group();
  const col = TIER_COLORS[tier] || '#9fb3c8';
  const cloth = tier >= 3 ? '#3d2f52' : tier === 2 ? '#2f4058' : '#55606b';
  g.add(mesh(vestGeometry(0.16), cloth));
  const plate = mesh(new THREE.BoxGeometry(0.3, 0.26, 0.04), col, { outline: 0.004 });
  plate.position.set(0, 0.02, 0.12);
  g.add(plate);
  // Taschenreihe unten
  for (let i = -1; i <= 1; i++) {
    const pouch = mesh(new THREE.BoxGeometry(0.13, 0.12, 0.06), '#c9b48a', { outline: false });
    pouch.position.set(i * 0.16, -0.2, 0.13);
    g.add(pouch);
  }
  // Stufe als Streifen (1–3) auf der Platte
  for (let i = 0; i < tier; i++) {
    const st = mesh(new THREE.BoxGeometry(0.05, 0.05, 0.02), '#ffffff', { outline: false });
    st.position.set((i - (tier - 1) / 2) * 0.09, 0.1, 0.145);
    g.add(st);
  }
  return g;
}

// Helm: Halbkugel mit Rand, Farbe der Stufe (Stufe 3 mit Visier)
export function createHelmetMesh(tier) {
  const g = new THREE.Group();
  const col = tier >= 3 ? '#4b3a66' : tier === 2 ? '#3c536e' : '#66705f';
  const dome = mesh(new THREE.SphereGeometry(0.2, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), col);
  g.add(dome);
  const rim = mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.035, 18), col, { outline: false });
  rim.position.y = 0.01;
  g.add(rim);
  const band = mesh(new THREE.TorusGeometry(0.2, 0.018, 6, 20), TIER_COLORS[tier] || '#9fb3c8', { outline: false });
  band.rotation.x = Math.PI / 2;
  band.position.y = 0.06;
  g.add(band);
  if (tier >= 3) {
    const visor = new THREE.Mesh(new THREE.SphereGeometry(0.205, 16, 6, -0.9, 1.8, Math.PI / 2 - 0.05, 0.5), new THREE.MeshBasicMaterial({ color: '#7fd8ff', transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
    visor.rotation.y = Math.PI / 2;
    g.add(visor);
  }
  return g;
}

export function createBandageMesh() {
  const g = new THREE.Group();
  const roll = mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.14, 16), '#f6efdf');
  roll.rotation.z = Math.PI / 2;
  g.add(roll);
  const core = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.15, 10), '#c9b48a', { outline: false });
  core.rotation.z = Math.PI / 2;
  g.add(core);
  const tail = mesh(new THREE.BoxGeometry(0.13, 0.01, 0.2), '#f6efdf', { outline: false });
  tail.position.set(0, -0.12, 0.09);
  tail.rotation.x = 0.4;
  g.add(tail);
  return g;
}

export function createMedkitMesh() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.BoxGeometry(0.5, 0.34, 0.24), '#ffffff'));
  g.add(mesh(new THREE.BoxGeometry(0.3, 0.09, 0.26), '#ff4d6d', { outline: false }));
  g.add(mesh(new THREE.BoxGeometry(0.09, 0.3, 0.26), '#ff4d6d', { outline: false }));
  const handle = mesh(new THREE.TorusGeometry(0.08, 0.02, 6, 12, Math.PI), '#555', { outline: false });
  handle.position.y = 0.17;
  g.add(handle);
  return g;
}

export function createPotionMesh() {
  const g = new THREE.Group();
  const glass = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 12), new THREE.MeshToonMaterial({ color: '#7cc8ff', transparent: true, opacity: 0.75, emissive: '#1a5bd6', emissiveIntensity: 0.35 }));
  glass.material.userData.shared = true;
  g.add(glass);
  const liquid = mesh(new THREE.SphereGeometry(0.11, 14, 10), '#2f8cff', { outline: false, opts: { emissive: '#2468ff', emissiveIntensity: 0.6 } });
  liquid.position.y = -0.02;
  g.add(liquid);
  const neck = mesh(new THREE.CylinderGeometry(0.045, 0.06, 0.12, 10), '#bfe6ff', { outline: false });
  neck.position.y = 0.17;
  g.add(neck);
  const cork = mesh(new THREE.CylinderGeometry(0.05, 0.045, 0.06, 10), '#a0703f', { outline: false });
  cork.position.y = 0.26;
  g.add(cork);
  return g;
}

// Inhalt eines Beute-Modells für die neuen Arten; liefert die Leuchtfarbe (oder null für andere Arten)
export function buildGearLoot(item, holder) {
  if (item.t === 'vest') {
    const v = createVestMesh(item.r || 1);
    v.scale.setScalar(1.1);
    holder.add(v);
    return TIER_COLORS[item.r || 1];
  }
  if (item.t === 'helmet') {
    const h = createHelmetMesh(item.r || 1);
    h.scale.setScalar(1.4);
    holder.add(h);
    return TIER_COLORS[item.r || 1];
  }
  if (item.t === 'bandage') {
    const b = createBandageMesh();
    b.scale.setScalar(1.5);
    holder.add(b);
    return '#f2e6c9';
  }
  if (item.t === 'medkit') {
    holder.add(createMedkitMesh());
    return '#ff8fa3';
  }
  if (item.t === 'potion') {
    holder.add(createPotionMesh());
    return HEALS.potion.color;
  }
  return null;
}

// Heil-Item in der Hand (Ich-Sicht beim Benutzen)
export function createHealHandMesh(n) {
  const g = n === 0 ? createBandageMesh() : n === 1 ? createMedkitMesh() : createPotionMesh();
  g.traverse((o) => {
    if (o.material) {
      o.castShadow = false;
    }
  });
  return g;
}

// ---------- Zerstörbare Holzdeckung ----------

let woodTex = null;
function woodTexture() {
  if (woodTex) return woodTex;
  woodTex = canvasTexture(128, 128, (ctx, w, h) => {
    ctx.fillStyle = '#b98a57';
    ctx.fillRect(0, 0, w, h);
    // Maserung: wellige Längsstriche
    for (let i = 0; i < 26; i++) {
      const y = (i / 26) * h + Math.random() * 3;
      ctx.strokeStyle = i % 3 ? 'rgba(110,70,35,0.35)' : 'rgba(250,220,170,0.3)';
      ctx.lineWidth = 1 + Math.random() * 1.5;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) ctx.lineTo(x, y + Math.sin(x * 0.08 + i) * 2);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(80,45,20,0.5)';
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.ellipse(Math.random() * w, Math.random() * h, 5, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  return woodTex;
}

let barrierTex = null;
function barrierTexture() {
  if (barrierTex) return barrierTex;
  barrierTex = canvasTexture(256, 128, (ctx, w, h) => {
    ctx.fillStyle = '#c99a62';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = i % 2 ? '#b98a57' : '#d2a46b';
      ctx.fillRect(0, h * 0.34 + i * (h * 0.66 / 5), w, h * 0.66 / 5 - 2);
    }
    // Warnstreifen oben (gelb-schwarz)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h * 0.3);
    ctx.clip();
    ctx.fillStyle = '#ffcc2e';
    ctx.fillRect(0, 0, w, h * 0.3);
    ctx.fillStyle = '#26221e';
    for (let x = -h; x < w + h; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, h * 0.3);
      ctx.lineTo(x + 14, h * 0.3);
      ctx.lineTo(x + 14 + h * 0.3, 0);
      ctx.lineTo(x + h * 0.3, 0);
      ctx.fill();
    }
    ctx.restore();
    ctx.fillStyle = 'rgba(40,30,20,0.8)';
    ctx.fillRect(0, h * 0.3, w, 3);
  });
  return barrierTex;
}

function box(w, h, d, x, y, z, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

// Geometrie je Bauart entlang der X-Achse, Ursprung am Boden in der Mitte
function breakableGeometry(type) {
  const B = BREAKABLE[type];
  const L = B.len;
  const H = B.h;
  const parts = [];
  if (type === 'fence') {
    // Lattenzaun: zwei Pfosten, zwei Querlatten, spitze Latten
    for (const sx of [-1, 1]) parts.push(box(0.11, H + 0.4, 0.11, sx * (L / 2 - 0.06), (H - 0.4) / 2, 0));
    for (const y of [0.32, 0.82]) parts.push(box(L, 0.08, 0.05, 0, y, -0.06));
    const n = 9;
    for (let i = 0; i < n; i++) {
      const x = -L / 2 + 0.2 + (i * (L - 0.4)) / (n - 1);
      const h = H - 0.12 + (i % 2) * 0.04;
      parts.push(box(0.13, h, 0.03, x, h / 2, 0));
      const tip = new THREE.ConeGeometry(0.092, 0.12, 4, 1);
      tip.rotateY(Math.PI / 4);
      tip.scale(1, 1, 0.33);
      tip.translate(x, h + 0.06, 0);
      parts.push(tip.toNonIndexed ? tip : tip);
    }
  } else if (type === 'planks') {
    // Bretterwand: waagerechte Bretter mit Spalten, Pfosten und eine Strebe hinten
    const n = 7;
    const bh = (H - 0.05) / n;
    for (let i = 0; i < n; i++) parts.push(box(L - (i % 2) * 0.06, bh - 0.035, 0.07, (i % 3 - 1) * 0.02, bh * (i + 0.5) + 0.02, 0));
    for (const sx of [-1, 1]) parts.push(box(0.14, H + 0.35, 0.14, sx * (L / 2 - 0.12), (H - 0.35) / 2, -0.1));
    parts.push(box(0.1, Math.hypot(L - 0.4, H - 0.3), 0.06, 0, H / 2, -0.07, Math.atan2(L - 0.4, H - 0.3)));
  } else {
    // Bauzaun (Tokio): bemalte Platte mit Warnstreifen auf zwei Standfüßen
    parts.push(box(L, H - 0.1, 0.08, 0, (H - 0.1) / 2 + 0.1, 0));
    for (const sx of [-1, 1]) {
      parts.push(box(0.12, H + 0.05, 0.12, sx * (L / 2 - 0.15), (H + 0.05) / 2, 0));
      parts.push(box(0.16, 0.1, 0.7, sx * (L / 2 - 0.15), 0.05, 0));
    }
  }
  const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
  for (const g of parts) g.dispose();
  merged.computeVertexNormals();
  merged.computeBoundingSphere();
  return merged;
}

function breakableMaterial(type) {
  if (type === 'barrier') return toon('#ffffff', { map: barrierTexture() });
  return toon(type === 'planks' ? '#e7d2b4' : '#f2e2c8', { map: woodTexture() });
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

// Alle Holzteile einer Karte: ein InstancedMesh je Bauart. Zerbrochene Teile werden auf Größe 0 gesetzt
// und fliegen als einzelne Bretter davon.
export class BreakablesView {
  constructor(world, scene) {
    this.world = world;
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'breakables';
    this.meshes = new Map(); // Bauart -> InstancedMesh
    this.slot = []; // Holzteil-ID -> [Bauart, Instanz-Index]
    this.debris = [];
    const byType = new Map();
    for (const b of world.breakables) {
      if (!byType.has(b.type)) byType.set(b.type, []);
      byType.get(b.type).push(b);
    }
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    for (const [type, list] of byType) {
      const geo = breakableGeometry(type);
      const im = new THREE.InstancedMesh(geo, breakableMaterial(type), list.length);
      im.castShadow = true;
      im.receiveShadow = true;
      list.forEach((b, i) => {
        q.setFromAxisAngle(UP, b.alongX ? 0 : Math.PI / 2);
        pos.set(b.x, b.y0 + 0.35, b.z);
        m4.compose(pos, q, one);
        im.setMatrixAt(i, m4);
        this.slot[b.id] = [type, i];
      });
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      this.meshes.set(type, im);
      this.group.add(im);
    }
    this.plankGeo = new THREE.BoxGeometry(1, 1, 1);
    scene.add(this.group);
  }

  // Teil verschwindet; Bretter und Splitter fliegen in Schussrichtung bzw. zufällig davon
  shatter(id, effects, push = null) {
    const s = this.slot[id];
    const b = this.world.breakables[id];
    if (!s || !b) return;
    const im = this.meshes.get(s[0]);
    im.setMatrixAt(s[1], HIDDEN);
    im.instanceMatrix.needsUpdate = true;
    const B = BREAKABLE[b.type];
    const mat = breakableMaterial(b.type);
    const n = b.type === 'fence' ? 7 : 6;
    for (let i = 0; i < n; i++) {
      const m = this.debris.length > 70 ? this.debris.shift().m : new THREE.Mesh(this.plankGeo, mat);
      m.material = mat;
      const along = (i / (n - 1) - 0.5) * B.len * 0.8;
      const vertical = b.type === 'fence';
      m.scale.set(vertical ? 0.13 : B.len * (0.25 + Math.random() * 0.25), vertical ? B.h * (0.5 + Math.random() * 0.4) : 0.22, 0.05);
      m.position.set(b.x + (b.alongX ? along : 0), b.y0 + 0.35 + B.h * (0.2 + Math.random() * 0.6), b.z + (b.alongX ? 0 : along));
      m.rotation.set(0, b.alongX ? 0 : Math.PI / 2, (Math.random() - 0.5) * 0.6);
      m.castShadow = true;
      const a = Math.random() * Math.PI * 2;
      const v = new THREE.Vector3(Math.cos(a) * (1.5 + Math.random() * 2.5), 2 + Math.random() * 3.5, Math.sin(a) * (1.5 + Math.random() * 2.5));
      if (push) v.addScaledVector(push, 4);
      const spin = new THREE.Vector3((Math.random() - 0.5) * 12, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 12);
      this.scene.add(m);
      this.debris.push({ m, v, spin, t: 3 + Math.random(), ground: this.world.heightAt(m.position.x, m.position.z) });
    }
    const c = TMP.set(b.x, b.y0 + 0.35 + B.h * 0.5, b.z);
    effects.dust(c, 8, '#d9c2a0', 1.6);
    effects.impact(c, '#c99a5e', 10);
  }

  update(dt) {
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.t -= dt;
      const m = d.m;
      if (d.t <= 0) {
        m.removeFromParent();
        this.debris.splice(i, 1);
        continue;
      }
      const half = m.scale.y * 0.3;
      if (m.position.y > d.ground + half || d.v.y > 0) {
        d.v.y -= 22 * dt;
        m.position.addScaledVector(d.v, dt);
        m.rotation.x += d.spin.x * dt;
        m.rotation.y += d.spin.y * dt;
        m.rotation.z += d.spin.z * dt;
        if (m.position.y < d.ground + half) {
          m.position.y = d.ground + half;
          d.v.y = Math.abs(d.v.y) > 3 ? -d.v.y * 0.25 : 0;
          d.v.x *= 0.5;
          d.v.z *= 0.5;
          d.spin.multiplyScalar(0.4);
        }
      }
      // Am Ende versinken die Bretter im Boden
      if (d.t < 0.6) m.position.y -= dt * 0.4;
    }
  }

  dispose() {
    for (const d of this.debris) d.m.removeFromParent();
    this.debris = [];
    for (const im of this.meshes.values()) {
      im.geometry.dispose();
      im.dispose();
    }
    this.plankGeo.dispose();
    this.group.removeFromParent();
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const TMP = new THREE.Vector3();

// ---------- Versorgungskisten ----------

function crateTexture() {
  return canvasTexture(128, 128, (ctx, w, h) => {
    ctx.fillStyle = '#d9473f';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#fff4e0';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, w - 10, h - 10);
    // Stern im Kreis
    ctx.fillStyle = '#fff4e0';
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#d9473f';
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 10 : 24;
      const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
      ctx.lineTo(w / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r);
    }
    ctx.fill();
  });
}

function canopyTexture() {
  return canvasTexture(256, 64, (ctx, w, h) => {
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 ? '#fff4e0' : '#ff5a4f';
      ctx.fillRect((i * w) / 8, 0, w / 8 + 1, h);
    }
  });
}

let crateMat = null;
let canopyMat = null;

function buildCrate() {
  if (!crateMat) crateMat = toon('#ffffff', { map: crateTexture() });
  const g = new THREE.Group();
  const H = AIRDROP.boxHeight;
  const S = AIRDROP.half * 2;
  const body = mesh(new THREE.BoxGeometry(S, H * 0.82, S), crateMat);
  body.position.y = H * 0.41;
  g.add(body);
  // Deckel (klappt beim Öffnen auf): Scharnier an der hinteren Kante
  const lid = new THREE.Group();
  lid.position.set(0, H * 0.82, -S / 2);
  const lidBox = mesh(new THREE.BoxGeometry(S + 0.06, H * 0.18, S + 0.06), '#b8342d');
  lidBox.position.set(0, H * 0.09, S / 2);
  lid.add(lidBox);
  g.add(lid);
  // Metallecken
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const c = mesh(new THREE.BoxGeometry(0.14, H * 0.84, 0.14), '#3b3640', { outline: false });
    c.position.set(sx * (S / 2 - 0.02), H * 0.42, sz * (S / 2 - 0.02));
    g.add(c);
  }
  // Leuchtender Inhalt (sichtbar, wenn offen)
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(S * 0.8, S * 0.8), new THREE.MeshBasicMaterial({ color: '#ffd76a', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = H * 0.8;
  g.add(glow);
  return { g, lid, glow };
}

function buildChute() {
  if (!canopyMat) canopyMat = toon('#ffffff', { map: canopyTexture(), side: THREE.DoubleSide });
  const g = new THREE.Group();
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(3.2, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.42), canopyMat);
  canopy.scale.y = 0.6;
  canopy.position.y = 5.2;
  canopy.castShadow = true;
  g.add(canopy);
  const pts = [];
  const rimR = 3.2 * Math.sin(Math.PI * 0.42);
  const rimY = 5.2 + 3.2 * Math.cos(Math.PI * 0.42) * 0.6;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * rimR, rimY, Math.sin(a) * rimR), new THREE.Vector3(Math.cos(a) * 0.5, 1.1, Math.sin(a) * 0.5));
  }
  const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#4a3f3a' }));
  g.add(lines);
  return g;
}

// Senkrechter Lichtstrahl über der Landestelle (von weitem zu sehen)
let beamGeo = null;
let beamMat = null;
function buildBeam() {
  if (!beamGeo) {
    beamGeo = new THREE.CylinderGeometry(0.7, 0.7, 140, 12, 1, true);
    beamGeo.translate(0, 70, 0);
    beamMat = new THREE.MeshBasicMaterial({ color: '#ff5a4f', transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  }
  const m = new THREE.Mesh(beamGeo, beamMat);
  m.frustumCulled = false;
  return m;
}

// Alle Versorgungskisten der Partie. drops: Liste aus dem Snapshot [ID, x, y, z, Startzeit, Zustand, Öffnungszeit]
export class AirdropView {
  constructor(scene, world, { effects, sfx }) {
    this.scene = scene;
    this.world = world;
    this.effects = effects;
    this.sfx = sfx;
    this.drops = new Map();
    this.onNew = null; // (drop) => void: neue Kiste angekündigt
  }

  sync(list) {
    for (const e of list) {
      const [id, x, y, z, t0, state, openT] = e;
      let d = this.drops.get(id);
      if (!d) {
        const crate = buildCrate();
        const chute = buildChute();
        crate.g.add(chute);
        const root = new THREE.Group();
        root.add(crate.g);
        const beam = buildBeam();
        beam.position.set(x, y, z);
        this.scene.add(root, beam);
        d = { id, x, y, z, t0, state: -1, openT: 0, root, crate, chute, beam, smokeT: 0, landedFx: false, collider: null, chuteFold: 0 };
        this.drops.set(id, d);
        this.onNew?.(d);
      }
      d.t0 = t0;
      d.openT = openT;
      if (state !== d.state) {
        const prev = d.state;
        d.state = state;
        // Gelandet: Hindernis für die eigene Vorhersage (wie auf dem Server)
        if (state >= 1 && !d.collider) {
          const H = AIRDROP.half;
          d.collider = addCollider(this.world, { t: 'b', x: d.x, z: d.z, hx: H, hz: H, h: AIRDROP.boxHeight + 0.35, y0: d.y - 0.35, type: 'crate' });
        }
        if (state === 2 && prev >= 0 && prev < 2) this.sfx.airdropOpen(this.sfx.spot(d.x, d.z, 70));
      }
    }
  }

  update(dt, serverT, time) {
    for (const d of this.drops.values()) {
      const h = d.state >= 1 ? 0 : airdropHeight(d, serverT);
      const landed = h <= 0.001;
      // Fallen mit leichtem Pendeln
      const sway = landed ? 0 : Math.sin(time * 1.3 + d.id) * 0.08;
      d.root.position.set(d.x, d.y + h, d.z);
      d.crate.g.rotation.set(sway, d.id * 1.1, sway * 0.6);
      if (landed && !d.landedFx) {
        d.landedFx = true;
        const at = TMP.set(d.x, d.y + 0.2, d.z);
        this.effects.dust(at, 14, '#e6d6b8', 2.6);
        this.sfx.airdropLand(this.sfx.spot(d.x, d.z, 120));
      }
      // Schirm fällt nach der Landung in sich zusammen
      if (landed) {
        d.chuteFold = Math.min(1, d.chuteFold + dt / 1.6);
        const k = 1 - d.chuteFold;
        d.chute.scale.set(1 + d.chuteFold * 0.4, Math.max(0.001, k), 1 + d.chuteFold * 0.4);
        d.chute.visible = k > 0.01;
      }
      // Deckel auf, Inhalt leuchtet
      if (d.state === 2) {
        const k = Math.min(1, Math.max(0, serverT - d.openT) / 0.6);
        d.crate.lid.rotation.x = -k * 1.9;
        d.crate.glow.material.opacity = 0.55 * (1 - Math.min(1, Math.max(0, serverT - d.openT) / 8));
      }
      // Rotes Rauchsignal an der Landestelle, bis kurz nach dem Öffnen
      const smoking = d.state < 2 || serverT - d.openT < AIRDROP.smokeAfter;
      d.beam.visible = d.state < 2;
      if (smoking) {
        d.smokeT -= dt;
        if (d.smokeT <= 0) {
          d.smokeT = 0.22 / Math.max(0.35, this.effects.amount);
          const at = TMP.set(d.x + (landed ? 1.4 : 0), d.y + 0.3, d.z + (landed ? 0.8 : 0));
          this.effects.smoke(at, Math.random() < 0.5 ? '#ff4d4d' : '#ff7a6b', 2.6, 4.5, 3.4, 1.2);
        }
      }
    }
  }

  // Für Karte und Minikarte
  markers() {
    const out = [];
    for (const d of this.drops.values()) if (d.state < 2) out.push({ x: d.x, z: d.z, color: '#ff4d4d', kind: 'drop', falling: d.state < 1 });
    return out;
  }

  // Gelandete, noch geschlossene Kiste in Reichweite (für den Hinweis „Öffnen“)
  nearest(pos) {
    let best = null;
    let bestD = AIRDROP.openRange + AIRDROP.half;
    for (const d of this.drops.values()) {
      if (d.state !== 1 || Math.abs(pos.y - d.y) > 2.6) continue;
      const dist = Math.hypot(d.x - pos.x, d.z - pos.z);
      if (dist <= bestD) {
        bestD = dist;
        best = d;
      }
    }
    return best;
  }

  dispose() {
    for (const d of this.drops.values()) {
      d.root.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
      });
      d.root.removeFromParent();
      d.beam.removeFromParent();
    }
    this.drops.clear();
  }
}

// ---------- Heil-Item in der Hand (Ich-Sicht) ----------
// Beim Benutzen senkt sich die Waffe, beide Hände halten das Item vor der Brust: Verband wird abgewickelt,
// Medikit geöffnet und angedrückt, Schildtrank zum Schluss getrunken. Liegt auf VIEW_LAYER.
export class HeldHeal {
  constructor(camera) {
    this.group = new THREE.Group();
    this.group.visible = false;
    this.group.layers.set(VIEW_LAYER); // die Pipeline zeichnet die Ich-Sicht nur, wenn ein Kind der Kamera darauf liegt
    camera.add(this.group);
    this.t = 0; // 0 = weg, 1 = im Bild
    this.kind = -1;
    this.item = null;
    this.arms = null;
    this.armsKey = '';
    this.spin = 0;
  }

  setLayer(obj) {
    obj.traverse((o) => {
      o.layers.set(VIEW_LAYER);
      if (o.isMesh || o.isLineSegments) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.frustumCulled = false;
      }
    });
  }

  // heal = [Item, vergangene Zeit, Dauer] oder null; def = Figur (Hände und Ärmel)
  update(dt, heal, def) {
    const want = heal ? 1 : 0;
    this.t = THREE.MathUtils.damp(this.t, want, heal ? 9 : 12, dt);
    if (this.t < 0.01 && !heal) {
      this.group.visible = false;
      return;
    }
    const n = heal ? heal[0] : this.kind;
    if (n !== this.kind && heal) {
      if (this.item) this.item.removeFromParent();
      this.item = createHealHandMesh(n);
      this.item.scale.setScalar(n === 1 ? 0.22 : 0.42);
      this.group.add(this.item);
      this.kind = n;
      this.setLayer(this.item);
    }
    const key = def ? def.id : '';
    if (key !== this.armsKey && def) {
      if (this.arms) for (const a of this.arms) a.removeFromParent();
      const w = n === 1 ? 0.06 : 0.065;
      this.arms = [
        holdingArm(def, 1, new THREE.Vector3(w, -0.01, 0), new THREE.Vector3(-0.35, 0.55, -0.6)),
        holdingArm(def, -1, new THREE.Vector3(-w, -0.01, 0), new THREE.Vector3(0.35, 0.55, -0.6)),
      ];
      for (const a of this.arms) {
        this.group.add(a);
        this.setLayer(a);
      }
      this.armsKey = key;
    }
    this.group.visible = true;
    const p = heal ? Math.min(1, heal[1] / Math.max(0.1, heal[2])) : 1;
    const k = THREE.MathUtils.smootherstep(this.t, 0, 1);
    // Grundlage: unten Mitte, kommt von unten ins Bild
    this.group.position.set(0, -0.2 - (1 - k) * 0.3, -0.42);
    this.group.rotation.set(0.35, 0, 0);
    if (!this.item) return;
    this.item.rotation.set(0, 0, 0);
    this.item.position.set(0, 0, 0);
    if (this.kind === 0) {
      // Verband: Rolle dreht sich beim Abwickeln
      this.spin += dt * 9 * want;
      this.item.rotation.x = this.spin;
      this.group.position.x = Math.sin(this.spin * 0.5) * 0.01;
    } else if (this.kind === 1) {
      // Medikit: aufklappen, kurz andrücken
      this.group.position.y += 0.05;
      this.group.position.z -= 0.06;
      this.item.rotation.x = -0.35 + Math.sin(p * Math.PI * 6) * 0.05;
      this.group.position.y -= Math.max(0, Math.sin(p * Math.PI * 3)) * 0.02;
    } else {
      // Schildtrank: zum Schluss ansetzen und trinken
      const drink = THREE.MathUtils.smoothstep(p, 0.55, 0.85);
      this.group.position.y += drink * 0.12;
      this.group.position.z += drink * 0.08;
      this.group.rotation.x = 0.35 + drink * 1.1;
      this.item.rotation.z = Math.sin(p * 20) * 0.04 * (1 - drink);
    }
  }

  dispose() {
    this.group.removeFromParent();
  }
}
