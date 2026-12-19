// Prozedurale Anime-Figuren: geformter Kopf mit spitzem Kinn, gezeichnetes Gesicht (große Augen, Glanzlichter),
// Haare aus einzelnen, spitz zulaufenden Strähnen, Kleidung mit Kragen/Mantel/Kapuze und Accessoires.
// Alle Figuren sind Erwachsene in alltagstauglicher, nicht sexualisierter Kleidung.
import { drape } from './silk.js';
import { followSlope, footPose } from './stance.js';
import { uniform, sleeves, cargo, headwear, makeHand, makeGripHand } from './wardrobe.js';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mesh, addOutline, toon, getSoftGradientMap, canvasTexture, lighten, darken } from './toon.js';
import { BOLT_TIME, boltPhase, createWeaponMesh, holdOf, poseBolt, weaponModelEpoch } from './weapons.js';
import { reloadPose, reloadState, resetReload } from './reload.js';
import { getCharacter } from '../../../shared/characters.js';
import { skinnedCharacter } from '../../../shared/skins.js';
import { WEAPON_IDS } from '../../../shared/weapons.js';
import { FREEFALL_SPEED, CLIMB_CYCLE } from '../../../shared/constants.js';

// Waffe aus der Hand nehmen und ihre eigenen Teile freigeben (geteilte Modelldaten bleiben)
function disposeWeapon(m) {
  m.traverse((o) => {
    if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
    if (o.material?.isShaderMaterial) o.material.dispose();
  });
  m.removeFromParent();
}

const CHUTE_OPEN_TIME = 0.7; // Sekunden, bis der Fallschirm ganz offen ist

const HEAD_R = 0.128;
const RIM = 0.28;
const LINE = 0.0032; // Umrissstärke der Figuren
const PAPER_DEPTH = 0.12; // Dicke der Papierfigur relativ zur echten Tiefe
const HEAD_SCALE = 0.905; // schlanke Silhouette mit rund acht Kopfhöhen

// ---------- Kopf ----------

// Lokale Rundungen für Wangen, Augenhöhlen, Nasenrücken und Kinn.
// Die Gesichtsgrafik folgt demselben Netz auch in der Profilansicht.
function shapeHead(geo, r) {
  const pos = geo.attributes.position;
  const colors = [];
  const gauss = t => Math.exp(-t*t);
  for (let i=0; i<pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const jaw = Math.max(0,-y/r);
    const front = THREE.MathUtils.smoothstep(-z,0,0.084);
    x *= 1-0.31*jaw*jaw;
    y *= 1.06 + 0.09*jaw;
    z = z*(1-0.16*jaw*jaw) - 0.063*jaw**3;
    const cheek = gauss((Math.abs(x)-0.066)/0.036)*gauss((y+0.048)/0.028);
    const socket = gauss((Math.abs(x)-0.05)/0.038)*gauss((y+0.012)/0.019);
    const nose = gauss(x/0.014)*(0.012*gauss((y+0.032)/0.043) + 0.013*gauss((y+0.054)/0.013));
    z -= front*(0.006*cheek - 0.004*socket + nose + 0.011*gauss((y+0.084)/0.023)*gauss(x/0.046));
    pos.setXYZ(i,x,y,z);
    const shade = 0.39*THREE.MathUtils.smoothstep(y,0.002,0.061) + 0.12*socket
      + 0.18*THREE.MathUtils.smoothstep(jaw,0.66,1);
    colors.push(1-shade*0.55,1-shade-0.245*cheek,1-shade*0.67-0.145*cheek);
  }
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geo.computeVertexNormals();
  return geo;
}

// Relative Formziele für bewegliche Augenbrauen, Wangen und Kiefer.
// Dieselben Funktionen wirken auf Haut, Tuschekontur und Gesichtszeichnung.
function expressions(geometry) {
  const pos=geometry.attributes.position;
  const targets=['focus','smile','jaw'].map(name=>{
    const deltas=new Float32Array(pos.count*3);
    for(let i=0;i<pos.count;i++){
      const x=pos.getX(i), y=pos.getY(i), z=pos.getZ(i);
      const front=THREE.MathUtils.smoothstep(-z,0.035,0.099);
      const patch=(u,v,w,h)=>front*Math.exp(-(((Math.abs(x)-u)/w)**2+((y-v)/h)**2));
      if(name==='focus'){
        deltas[i*3+1]=-0.009*patch(0.03,0.012,0.035,0.018)+0.004*patch(0.074,0.019,0.02,0.014)
          -0.008*patch(0.035,-0.083,0.019,0.023);
      }else if(name==='smile'){
        deltas[i*3]=Math.sign(x)*0.004*patch(0.03,-0.079,0.019,0.019);
        deltas[i*3+1]=0.005*patch(0.029,-0.082,0.018,0.017)+0.003*patch(0.06,-0.044,0.034,0.026);
      }else{
        const chin=front*THREE.MathUtils.smoothstep(-y,0.07,0.12);
        deltas[i*3+1]=-chin*0.008;
        deltas[i*3+2]=chin*0.003;
      }
    }
    const attr=new THREE.BufferAttribute(deltas,3);
    attr.name=name;
    return attr;
  });
  geometry.morphAttributes.position=targets;
  geometry.morphTargetsRelative=true;
  return geometry;
}

let headGeoCache = null;
let faceGeoCache = null;

function headGeometry() {
  if (!headGeoCache) headGeoCache = expressions(shapeHead(new THREE.SphereGeometry(HEAD_R, 80, 56), HEAD_R));
  return headGeoCache;
}

// Vorderseite des Kopfes als eigenes Netz mit planar projizierten UVs für das gezeichnete Gesicht
const FACE_W = 0.28;
const FACE_H = 0.3;
const FACE_TOP = 0.12;

function faceGeometry() {
  if (faceGeoCache) return faceGeoCache;
  const src = headGeometry().toNonIndexed();
  const p = src.attributes.position;
  const n = src.attributes.normal;
  const pos = [];
  const uv = [];
  for (let i = 0; i < p.count; i += 3) {
    let front = true;
    for (let k = 0; k < 3; k++) if (p.getZ(i + k) > -0.03) front = false;
    if (!front) continue;
    for (let k = 0; k < 3; k++) {
      const x = p.getX(i + k) + n.getX(i + k) * 0.0012;
      const y = p.getY(i + k) + n.getY(i + k) * 0.0012;
      const z = p.getZ(i + k) + n.getZ(i + k) * 0.0012;
      pos.push(x, y, z);
      uv.push(0.5 - x / FACE_W, 1 - (FACE_TOP - y) / FACE_H);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  faceGeoCache = expressions(g);
  return g;
}

const faceTextureCache = new Map();
const FW = 512;
const FH = Math.round((512 * FACE_H) / FACE_W);
const px = (x) => (0.5 + x / FACE_W) * FW; // Kopfkoordinate -> Leinwand (gespiegelt wie beim Betrachten von vorn)
const py = (y) => ((FACE_TOP - y) / FACE_H) * FH;

function drawEye(ctx, cx, cy, w, h, color, fem, mirror) {
  ctx.save();
  ctx.translate(cx, cy);
  if (mirror) ctx.scale(-1, 1);
  if (!fem) ctx.rotate(0.07);
  const dark = darken(color, 0.72);
  const light = lighten(color, 0.55);

  // Augenweiß mit Lidschatten
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 0.5, h * 0.5, 0, 0, Math.PI * 2);
  ctx.clip();
  const white = ctx.createLinearGradient(0, -h * 0.5, 0, h * 0.5);
  white.addColorStop(0, '#b9c3e6');
  white.addColorStop(0.35, '#ffffff');
  white.addColorStop(1, '#ffffff');
  ctx.fillStyle = white;
  ctx.fillRect(-w, -h, w * 2, h * 2);

  // Iris mit Verlauf (oben dunkel, unten leuchtend)
  const irx = w * 0.36;
  const iry = h * 0.5;
  const g = ctx.createLinearGradient(0, -iry, 0, iry);
  g.addColorStop(0, dark);
  g.addColorStop(0.45, color);
  g.addColorStop(1, light);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(w * 0.02, h * 0.04, irx, iry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = dark;
  ctx.stroke();
  // Pupille
  ctx.fillStyle = darken(color, 0.9);
  ctx.beginPath();
  ctx.ellipse(w * 0.02, h * 0.02, irx * 0.42, iry * 0.46, 0, 0, Math.PI * 2);
  ctx.fill();
  // Leuchtender Halbmond unten in der Iris
  ctx.strokeStyle = lighten(color, 0.8);
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.ellipse(w * 0.02, h * 0.06, irx * 0.68, iry * 0.72, 0, Math.PI * 0.2, Math.PI * 0.8);
  ctx.stroke();
  // Glanzlichter
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(-w * 0.13, -h * 0.2, w * 0.12, h * 0.13, -0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(w * 0.17, h * 0.24, w * 0.055, h * 0.06, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Oberes Lid: kräftige, geschwungene Linie mit Schwung am äußeren Rand (links = außen)
  ctx.strokeStyle = '#1c1228';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = fem ? 13 : 11;
  ctx.beginPath();
  ctx.moveTo(-w * 0.58, h * 0.02);
  ctx.bezierCurveTo(-w * 0.5, -h * 0.62, w * 0.3, -h * 0.68, w * 0.52, -h * 0.12);
  ctx.stroke();
  if (fem) {
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(-w * 0.56, -h * 0.02);
    ctx.lineTo(-w * 0.76, -h * 0.3);
    ctx.moveTo(-w * 0.46, -h * 0.3);
    ctx.lineTo(-w * 0.62, -h * 0.52);
    ctx.stroke();
  }
  // Lidfalte
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(-w * 0.42, -h * 0.66);
  ctx.quadraticCurveTo(0, -h * 0.9, w * 0.42, -h * 0.56);
  ctx.stroke();
  // Unteres Lid
  ctx.globalAlpha = 0.8;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(-w * 0.42, h * 0.44);
  ctx.quadraticCurveTo(-w * 0.1, h * 0.56, w * 0.22, h * 0.5);
  ctx.stroke();
  ctx.restore();
}

// Gezeichnete Gesichtstexturen (Bilddateien in client/public/textures). Angaben in Metern auf dem Kopf:
// Breite/Höhe der Bildfläche und die Lage der Augenlinie im Bild (0 = oben, 1 = unten).
const FACE_IMAGES = {
  kaito: { file: 'face-kaito.png', width: 0.222, height: 0.29, eyeLine: 0.437 },
  ren: { file: 'face-ren.png', width: 0.243, height: 0.29, eyeLine: 0.447 },
  takeshi: { file: 'face-takeshi.png', width: 0.249, height: 0.29, eyeLine: 0.433 },
  aiko: { file: 'face-aiko.png', width: 0.235, height: 0.3, eyeLine: 0.46 },
  yuna: { file: 'face-yuna.png', width: 0.251, height: 0.3, eyeLine: 0.4625 },
  hikari: { file: 'face-hikari.png', width: 0.277, height: 0.33, eyeLine: 0.468 },
};
const EYE_Y = -0.018;

function applyFaceImage(tex, cfg) {
  const img = new Image();
  img.onload = () => {
    const canvas = tex.image;
    const ctx = canvas.getContext('2d');
    const dw = (cfg.width / FACE_W) * FW * 0.94;
    const dh = (cfg.height / FACE_H) * FH * 0.84;
    ctx.clearRect(0, 0, FW, FH);
    ctx.drawImage(img, (FW - dw) / 2, py(EYE_Y) - cfg.eyeLine * dh, dw, dh);
    tex.needsUpdate = true;
  };
  // Schlägt das Laden fehl, bleibt das prozedural gezeichnete Gesicht erhalten.
  img.src = `${import.meta.env.BASE_URL || '/'}textures/${cfg.file}`;
}

function faceTexture(def) {
  if (faceTextureCache.has(def.id)) return faceTextureCache.get(def.id);
  const fem = def.gender === 'f';
  const c = def.colors;
  const tex = canvasTexture(FW, FH, (ctx) => {
    ctx.clearRect(0, 0, FW, FH);
    const eyeY = py(-0.014);
    const ex = 0.05;
    const ew = fem ? 112 : 102;
    const eh = fem ? 124 : 96;
    // Wangenröte
    for (const s of [-1, 1]) {
      const bx = px(s * 0.066);
      const by = py(-0.07);
      const blush = ctx.createRadialGradient(bx, by, 0, bx, by, 46);
      blush.addColorStop(0, 'rgba(255,120,140,0.36)');
      blush.addColorStop(1, 'rgba(255,120,140,0)');
      ctx.fillStyle = blush;
      ctx.fillRect(bx - 50, by - 50, 100, 100);
    }
    drawEye(ctx, px(-ex), eyeY, ew, eh, c.eyes, fem, false);
    drawEye(ctx, px(ex), eyeY, ew, eh, c.eyes, fem, true);
    // Augenbrauen
    ctx.strokeStyle = darken(c.hair, 0.35);
    ctx.lineCap = 'round';
    ctx.lineWidth = fem ? 6 : 9;
    for (const s of [-1, 1]) {
      const bx = px(s * ex);
      const by = eyeY - eh * 0.86;
      ctx.beginPath();
      if (fem) {
        ctx.moveTo(bx - s * 44, by + 6);
        ctx.quadraticCurveTo(bx, by - 14, bx + s * 40, by + 2);
      } else {
        ctx.moveTo(bx - s * 46, by - 8);
        ctx.quadraticCurveTo(bx, by - 6, bx + s * 40, by + 12);
      }
      ctx.stroke();
    }
    // Nase (nur angedeutet)
    ctx.strokeStyle = 'rgba(150,80,70,0.55)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(px(0) - 3, py(-0.07));
    ctx.lineTo(px(0) + 4, py(-0.078));
    ctx.stroke();
    // Mund (leichtes Lächeln)
    ctx.strokeStyle = '#8a3344';
    ctx.lineWidth = 5;
    ctx.beginPath();
    const my = py(-0.108);
    ctx.moveTo(px(0) - (fem ? 20 : 24), my - 2);
    ctx.quadraticCurveTo(px(0), my + (fem ? 12 : 8), px(0) + (fem ? 20 : 24), my - 2);
    ctx.stroke();
  });
  if (FACE_IMAGES[def.id]) applyFaceImage(tex, FACE_IMAGES[def.id]);
  faceTextureCache.set(def.id, tex);
  return tex;
}

// ---------- Haare ----------

const ORIGIN = new THREE.Vector3();

/**
 * Eine spitz zulaufende, abgeflachte Haarsträhne entlang einer Kurve (typische Anime-Strähne).
 */
function lockGeometry(points, r0, { flat = 0.5, radial = 7, seg = 10, pow = 0.75, root = 0.55, center = ORIGIN } = {}) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])), false, 'catmullrom', 0.5);
  const pos = [];
  const idx = [];
  const P = new THREE.Vector3();
  const T = new THREE.Vector3();
  const O = new THREE.Vector3();
  const S = new THREE.Vector3();
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    curve.getPointAt(t, P);
    curve.getTangentAt(t, T);
    O.copy(P).sub(center);
    O.addScaledVector(T, -O.dot(T));
    if (O.lengthSq() < 1e-8) O.set(0, 0, 1).addScaledVector(T, -T.z);
    O.normalize();
    S.crossVectors(T, O).normalize();
    const swell = root + (1 - root) * Math.sin(Math.min(1, t * 3) * Math.PI * 0.5);
    const r = r0 * swell * (1 - t) ** pow + 0.0004;
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const cs = Math.cos(a) * r;
      const sn = Math.sin(a) * r * flat;
      pos.push(P.x + S.x * cs + O.x * sn, P.y + S.y * cs + O.y * sn, P.z + S.z * cs + O.z * sn);
    }
  }
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j;
      const b = i * radial + ((j + 1) % radial);
      idx.push(a, a + radial, b, b, a + radial, b + radial);
    }
  }
  // Wurzel schließen
  const rootIndex = pos.length / 3;
  curve.getPointAt(0, P);
  pos.push(P.x, P.y, P.z);
  for (let j = 0; j < radial; j++) idx.push(rootIndex, j, (j + 1) % radial);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// Haarkappe: etwas größere Kopfform, Gesicht und (je nach Frisur) Nacken ausgespart
function capGeometry(napeY = -0.07, hairline = 0.074, radius = 0.144) {
  const g = new THREE.SphereGeometry(radius, 56, 24, 0, Math.PI*2, 0, Math.PI*0.9);
  const p = g.attributes.position;
  for (let i=0; i<p.count; i++) {
    const theta = g.attributes.uv.getX(i)*Math.PI*2;
    const fringe = THREE.MathUtils.smoothstep(-Math.sin(theta),0.18,0.72);
    const edge = THREE.MathUtils.lerp(napeY,hairline,fringe);
    const a = (1-g.attributes.uv.getY(i))*Math.acos(edge/radius);
    p.setXYZ(i,-radius*Math.cos(theta)*Math.sin(a),radius*1.08*Math.cos(a),radius*Math.sin(theta)*Math.sin(a));
  }
  g.computeVertexNormals();
  return g;
}

function frontZ(x, y, R = 0.154) {
  return -Math.sqrt(Math.max(1e-4, R * R - x * x - y * y * 0.8));
}

// Ponysträhne: vom Scheitel über die Stirn nach unten bis yEnd
function bang(x0, xEnd, yEnd, r, opts = {}) {
  const xm = (x0 + xEnd) / 2 + 0.009*Math.cos(x0*57);
  return lockGeometry([
    [x0 * 0.45, 0.138, 0.0],
    [x0 * 0.9, 0.124, frontZ(x0 * 0.9, 0.124) + 0.012],
    [xm, 0.077, frontZ(xm, 0.077)-0.007],
    [xm*0.42+xEnd*0.58, 0.032+yEnd*0.52, frontZ(xm*0.42+xEnd*0.58, 0.032+yEnd*0.52)-0.008],
    [xEnd, yEnd, frontZ(xEnd, yEnd) - 0.004],
  ], r * 1.17, { flat: 0.37, pow:0.91, seg:16, ...opts });
}

// Seitensträhne vor dem Ohr
function sideLock(s, yEnd, r, opts = {}) {
  return lockGeometry([
    [s * 0.085, 0.112, -0.075],
    [s * 0.128, 0.03, -0.088],
    [s * 0.124, -0.07, -0.086],
    [s * (yEnd < -0.2 ? 0.092 : 0.11), yEnd, -0.082 + (opts.curl || 0)],
  ], r * 1.25, { flat: 0.5, ...opts });
}

// Hintere Strähne vom Scheitel den Rücken hinab
function backLock(x, yEnd, r, opts = {}) {
  const pts = [
    [x * 0.3, 0.135, 0.04],
    [x * 0.9, 0.05, frontZ(x, 0.05) * -1],
    [x * 1.05, -0.08, 0.136],
  ];
  if (yEnd < -0.2) pts.push([x * 1.05, -0.22, 0.15]);
  if (yEnd < -0.42) pts.push([x * 1.0, -0.4, 0.168]);
  pts.push([x * (opts.spread ?? 0.95), yEnd, (yEnd < -0.2 ? 0.16 : 0.12) + (opts.out || 0)]);
  return lockGeometry(pts, r, { flat: 0.5, seg: 14, ...opts });
}

// Stachel in Richtung d (vom Kopf weg)
function spike(dx, dy, dz, len, r, sweep = [0, 0, 0]) {
  const d = new THREE.Vector3(dx, dy, dz).normalize();
  return lockGeometry([
    [d.x * 0.095, d.y * 0.1, d.z * 0.095],
    [d.x * 0.15, d.y * 0.16, d.z * 0.15],
    [d.x * (0.15 + len * 0.5) + sweep[0] * 0.5, d.y * (0.16 + len * 0.5) + sweep[1] * 0.5, d.z * (0.15 + len * 0.5) + sweep[2] * 0.5],
    [d.x * (0.15 + len) + sweep[0], d.y * (0.16 + len) + sweep[1], d.z * (0.15 + len) + sweep[2]],
  ], r, { flat: 0.7, pow: 0.9 });
}

const HAIR = {
  spiky() {
    const g = [capGeometry(-0.085)];
    // Locker abstehende Spitzen und lange, einseitig auslaufende Decksträhnen.
    for(const side of [-1,1]){
      for(let j=0;j<4;j++){
        const h=0.19-0.029*j;
        g.push(lockGeometry([
          [side*0.023,0.128,-0.062],[side*(0.092+j*0.009),h-0.024,-0.022],
          [side*(0.138+j*0.011),h-0.047,-0.013],[side*(0.161+0.013*(j%2)),h-0.035-0.025*j,0.035],
        ],0.03,{seg:16,flat:0.42}));
      }
    }
    for (let j=0;j<3;j++) {
      const t=j*0.022;
      g.push(lockGeometry([[0.036,0.114,-0.065],[-0.024,0.16+t*0.44,-0.044],
        [-0.08+t*0.4,0.187-t*0.2,0.026],[-0.14+t,0.158+t*1.22,0.075]],
        0.029,{seg:14,flat:0.39}));
    }
    // Gestufter, vom Scheitel nach hinten fallender Schnitt.
    for (let i=-5; i<=5; i++) {
      const t=i/5, x=t*0.134;
      g.push(lockGeometry([
        [x*0.3,0.12,-0.04], [x*0.8,0.17-t*t*0.048,0.01],
        [x,0.151-t*t*0.077,0.095], [x*1.23+0.016,0.078-t*t*0.105+0.023*Math.sin(i*4),0.221-t*t*0.145],
      ],0.049,{flat:0.44,seg:14}));
    }
    for (let i=-4; i<=4; i++) g.push(backLock(i*0.027,-0.117+0.022*Math.sin(i*2),0.038));
    for (const [a,b,y,r] of [[-0.086,-0.119,-0.048,0.032],[-0.06,-0.088,0.004,0.038],
      [-0.025,-0.065,0.021,0.049],[0.012,-0.023,-0.011,0.04],[0.03,0.012,0.03,0.036],
      [0.048,0.077,0.011,0.045],[0.081,0.106,-0.038,0.038]]) g.push(bang(a,b,y,r));
    for (const side of [-1,1]) {
      g.push(sideLock(side,-0.084,0.027));
      for(let j=0;j<4;j++) g.push(lockGeometry([
        [side*0.06,0.12,-0.04],[side*0.134,0.065,-0.05+j*0.028],
        [side*0.15,0.002-j*0.012,0.012+j*0.024],[side*(0.14+j*0.007),-0.079+j*0.029,0.074+j*0.025],
      ],0.033,{flat:0.47}));
    }
    return { static: g };
  },
  swept() {
    const g = [capGeometry(-0.1)];
    // Versetzte Lagen um einen seitlichen Scheitel und einen kurzen Nacken.
    for(let i=-5;i<=5;i++){
      const t=i/5, x=t*0.136, height=0.171-0.052*t*t;
      g.push(lockGeometry([[0.043,0.12,-0.047],[x*0.64+0.03,height,-0.026],
        [x,0.114-t*t*0.078,0.124-t*t*0.073],
        [x*1.22-0.024,0.024-0.076*t*t+0.018*Math.cos(i*4),0.171-t*t*0.115]],
        0.051,{flat:0.47,seg:15}));
      g.push(lockGeometry([[x*0.62,0.121,0.037],[x,0.056,0.149-0.092*t*t],
        [x*1.06,-0.037,0.147-0.101*t*t],[x*0.92+0.018*Math.sin(i*1.2),-0.151+0.061*t*t+0.021*Math.sin(i*4),0.103-0.085*t*t]],
        0.043,{flat:0.48,seg:14}));
    }
    for (const [a,b,y,r] of [[-0.081,-0.121,-0.063,0.031],[-0.049,-0.109,-0.026,0.035],
      [-0.02,-0.093,-0.003,0.04],[0.012,-0.072,0.008,0.04],[0.034,-0.055,-0.039,0.039],
      [0.048,-0.021,-0.005,0.03],[0.044,0.018,0.03,0.025],[0.063,0.091,0.018,0.036],[0.081,0.122,-0.044,0.039]])
      g.push(bang(a,b,y,r));
    for (const side of [-1,1]){
      g.push(sideLock(side,-0.095,0.027));
      for(let j=0;j<4;j++) g.push(lockGeometry([[0.07*side,0.118,0],
        [side*0.133,0.065,-0.049+j*0.023],[side*0.15,0,-0.041+j*0.024],
        [side*(0.133+j*0.012),-0.097+j*0.036,0.014+j*0.036]],0.035,{flat:0.41}));
    }
    g.push(lockGeometry([[0.032,0.132,0],[0.026,0.192,0.018],[-0.034,0.194,0.025],[-0.071,0.149,0.013]],0.013));
    return { static: g };
  },
  short() {
    const g = [capGeometry(-0.06)];
    const dirs = [
      [0, 1, -0.5, 0.05], [-0.45, 1, -0.35, 0.05], [0.45, 1, -0.35, 0.05], [0, 1, 0.2, 0.055], [-0.6, 0.9, 0.1, 0.05], [0.6, 0.9, 0.1, 0.05],
      [-0.35, 0.8, 0.7, 0.045], [0.35, 0.8, 0.7, 0.045], [0, 0.6, 1, 0.04], [-0.9, 0.5, 0.2, 0.035], [0.9, 0.5, 0.2, 0.035],
    ];
    for (const [x, y, z, len] of dirs) g.push(spike(x, y, z, len*0.84, 0.055, [0.033, 0.0, 0.046]));
    g.push(bang(-0.07, -0.09, 0.05, 0.03), bang(-0.03, -0.04, 0.058, 0.032), bang(0.02, 0.02, 0.052, 0.032), bang(0.065, 0.085, 0.05, 0.03));
    g.push(sideLock(-1, -0.035, 0.03), sideLock(1, -0.035, 0.03));
    return { static: g };
  },
  ponytail() {
    const g = [capGeometry(-0.075)];
    for (const [a,b,y,r] of [[-0.09,-0.113,-0.034,0.036],[-0.056,-0.094,0.009,0.043],
      [-0.032,-0.067,0.025,0.035],[-0.022,-0.041,0.01,0.028],[0.001,0.012,-0.008,0.039],
      [0.019,0.058,0.024,0.042],[0.046,0.088,0.014,0.04],[0.077,0.113,-0.028,0.037]]) {
      g.push(bang(a,b,y,r));
    }
    for (const side of [-1,1]) {
      g.push(sideLock(side,-0.225+side*0.017,0.024,{seg:16,curl:-0.02}));
      g.push(lockGeometry([[side*0.058,0.127,-0.052],[side*0.134,0.033,-0.079],
        [side*0.141,-0.084,-0.064],[side*0.114,-0.157,-0.084],[side*0.132,-0.19,-0.093]],
        0.016,{flat:0.43,seg:16}));
    }
    // Feine lose Stirn- und Schläfensträhnen vor dem gebundenen Haar.
    for (const side of [-1,1]){
      g.push(lockGeometry([[0.003,0.145,-0.056],[side*0.057,0.134,-0.105],
        [side*0.092,0.067,-0.114],[side*0.122,0.018,-0.106]],0.008,{flat:0.48,seg:15}));
      g.push(lockGeometry([[side*0.109,0.048,-0.086],[side*0.147,-0.036,-0.085],
        [side*0.107,-0.142,-0.093],[side*0.142,-0.209,-0.086]],0.006,{flat:0.66,seg:18}));
    }
    // Pferdeschwanz als eigene, schwingende Gruppe (Ursprung am Haarband)
    const tail = [];
    for (const [ox, len, out] of [[0, 0.56, 0.2], [-0.035, 0.5, 0.17], [0.035, 0.5, 0.17], [-0.018, 0.42, 0.12], [0.018, 0.45, 0.24]]) {
      tail.push(lockGeometry([
        [ox * 0.3, 0.0, 0.0],
        [ox*1.6, 0.047, 0.07],
        [ox * 2.4+0.045, -len * 0.37, out * 1.12],
        [ox * 2.5+0.013, -len * 0.77, out * 1.16],
        [ox*2.7-0.076, -len, out + 0.023],
      ], 0.057, { flat: 0.69, seg: 20, center: new THREE.Vector3(0, -0.2, -0.1) }));
    }
    return { static: g, sway: [{ geos: tail, pivot: [0, 0.085, 0.125], amp: 0.5 }], ribbon: [0, 0.085, 0.13] };
  },
  bob() {
    const g = [capGeometry(-0.13, 0.074, 0.146)];
    // rundum fallende Strähnen bis zur Kinnlinie, Spitzen leicht nach innen
    for (let i = 0; i < 13; i++) {
      const a = (i / 12) * Math.PI * 1.36 - Math.PI * 0.68; // hinten herum
      const x = Math.sin(a) * 0.126;
      const z = Math.cos(a) * 0.126;
      g.push(lockGeometry([
        [x * 0.35, 0.125, z * 0.35],
        [x * 1.08, 0.04, z * 1.08],
        [x * 1.2, -0.07, z * 1.16],
        [x * 1.02, -0.155, z * 0.98],
      ], 0.056, { flat: 0.55 }));
    }
    g.push(sideLock(-1, -0.15, 0.034, { curl: -0.012 }), sideLock(1, -0.15, 0.034, { curl: -0.012 }));
    // gerader Pony
    for (let i = -3; i <= 3; i++) g.push(bang(i * 0.03, i * 0.035, 0.014 - Math.abs(i) * 0.006 + 0.012*Math.sin(1.7*i), 0.033));
    return { static: g, clips: true };
  },
  long() {
    const g = [capGeometry(-0.1)];
    for (let i = -3; i <= 3; i++) g.push(bang(i * 0.03, i * 0.034+0.009, 0.009 - Math.abs(i) * 0.004+0.013*Math.sin(2*i), 0.033));
    // lange Seitensträhnen (Hime-Schnitt) bis auf die Brust
    g.push(sideLock(-1, -0.36, 0.034, { seg: 14 }), sideLock(1, -0.36, 0.034, { seg: 14 }));
    const back = [];
    for (const [x, len] of [[-0.105, 0.56], [-0.07, 0.64], [-0.035, 0.7], [0, 0.72], [0.035, 0.7], [0.07, 0.64], [0.105, 0.56]]) {
      back.push(lockGeometry([
        [x * 0.5, 0.02, -0.02],
        [x, -0.06, 0.03],
        [x * 1.08, -len * 0.5, 0.105],
        [x*1.13+0.04,-len*0.81,0.134],[x * 1.16+0.017*Math.sin(x*77), -len, 0.147],
      ], 0.05, { flat: 0.6, seg: 14, center: new THREE.Vector3(0, -0.3, -0.25) }));
    }
    for (const x of [-0.08, -0.04, 0, 0.04, 0.08]) g.push(backLock(x, -0.1, 0.04));
    return { static: g, sway: [{ geos: back, pivot: [0, 0.03, 0.105], amp: 0.28 }], star: true };
  },
};

// ---------- Körperteile ----------

function lathe(profile, segments = 20, phiStart = 0, phiLength = Math.PI * 2) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments, phiStart, phiLength);
}

// Längsprofile vom Gelenk bis zum Saum. Der Ansatz greift auch bei
// gebeugten Knien und Ellbogen in das vorherige Segment hinein.
const cuts = {
  thigh: [[0,0.93],[0.12,1.04],[0.32,1.09],[0.66,1.02],[0.78,0.95],[0.82,1.02],[0.86,0.96]],
  shin: [[0,0.95],[0.13,0.96],[0.32,1.17],[0.47,1.13],[0.69,0.94],[0.73,1.04],[0.78,0.96]],
  forearm: [[0,0.94],[0.15,1.05],[0.26,1.13],[0.57,1.02],[0.7,0.96],[0.76,1.06],[0.82,0.95]],
};
function limb(cut, top, bottom, length) {
  const rings = cuts[cut].map(([t, fullness]) => [
    THREE.MathUtils.lerp(top,bottom,t)*fullness, -t*length,
  ]);
  const g = lathe([
    [0,-length],[bottom*0.74,-length+bottom*0.25],[bottom,-length+bottom*0.82],
    ...rings.reverse(), [top*0.73,top*0.54],[0,top*0.86],
  ],16);
  if (cut === 'thigh' || cut === 'shin') {
    g.scale(1,1,1.13);
    const pos=g.attributes.position;
    for(let i=0;i<pos.count;i++) {
      const t=-pos.getY(i)/length;
      const a=Math.atan2(pos.getX(i),pos.getZ(i));
      const crease=Math.sin(3*a+9*t)*Math.sin(t*3.14);
      pos.setY(i,pos.getY(i)+0.031*crease);
      pos.setZ(i,pos.getZ(i)*(1+0.083*crease));
    }
    g.computeVertexNormals();
  }
  return g;
}

// Gefalteter Drachenflügel. Die Leinen und das Tuch teilen dieselben Ankerpunkte.
function buildWing(c) {
  const wing = new THREE.Group();
  const vertices = [], colors = [], lines = [];
  function point(u, v) {
    const t = Math.abs(u);
    return [u * 1.95, 1.54 - 0.72 * t ** 2 + 0.15 * Math.sin(v * Math.PI),
      0.92 * t ** 1.6 - 0.83 + v * (1.58 - 0.96 * t)];
  }
  for (let i = -10; i < 10; i++) {
    const band = Math.floor(Math.abs(i + 0.5));
    for (let j = 0; j < 5; j++) {
      const col = new THREE.Color(j === 0 || band === 9 ? c.top :
        band === 6 || (band < 3 && j === 4 - band) ? '#fff7ca' : c.accent);
      const a = point(i / 10, j / 5), b = point((i + 1) / 10, j / 5);
      const d = point(i / 10, (j + 1) / 5), e = point((i + 1) / 10, (j + 1) / 5);
      vertices.push(...a, ...d, ...b, ...d, ...e, ...b);
      for (let k = 0; k < 6; k++) colors.push(col.r, col.g, col.b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  wing.add(new THREE.Mesh(geo, toon('#ffffff', { vertexColors: true, side: THREE.DoubleSide })));
  for (const sign of [-1, 1]) {
    for (const u of [0.3, 0.9]) {
      lines.push(sign * 0.29, 0, 0, ...point(u * sign, 0.4));
    }
  }
  const cords = new THREE.BufferGeometry();
  cords.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
  const anchors = cords.attributes.position.setUsage(THREE.DynamicDrawUsage);
  const grip = new THREE.Vector3();
  // Die Hände folgen der Körperanimation, der Schirm neigt sich unabhängig.
  // Nur die unteren Enden der vier Leinen im Schirmraum nachführen.
  wing.userData.attach = arms => {
    for(let i=0;i<2;i++){
      arms[i].hand.localToWorld(grip.set(0,-0.052,0));
      wing.worldToLocal(grip);
      anchors.setXYZ(4*i,grip.x,grip.y,grip.z);
      anchors.setXYZ(4*i+2,grip.x,grip.y,grip.z);
    }
    anchors.needsUpdate = true;
    cords.computeBoundingSphere();
  };
  wing.add(new THREE.LineSegments(cords, new THREE.LineBasicMaterial({ color: '#252144' })));
  return wing;
}

/**
 * Eine Spielfigur mit Gelenken (Hüfte, Knie, Schulter, Ellbogen, Kopf) und prozeduraler Animation.
 */
const _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _m3 = new THREE.Matrix4(), _m4 = new THREE.Matrix4();
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3(), _v6 = new THREE.Vector3(), _v7 = new THREE.Vector3(), _v8 = new THREE.Vector3();
const _v9 = new THREE.Vector3(), _v10 = new THREE.Vector3(), _v11 = new THREE.Vector3(), _v12 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();
const _e1 = new THREE.Euler();

// Unterarm wie an der Figur (Ärmelsaum, Haut oder Stoff), für die Arme in der Ich-Sicht. Der Ellbogen liegt
// im Ursprung, der Unterarm läuft nach unten (−y) bis zum Handgelenk bei y = −0,253.
export function forearm(def, side) {
  const c = def.colors;
  const elbow = new THREE.Group();
  const scrap = new THREE.Group(); // Oberarmärmel wird nicht gebraucht
  const sleeve = sleeves(def, scrap, elbow, side);
  scrap.traverse((o) => o.geometry?.dispose());
  const mat = sleeve === c.skin ? toon(c.skin, { soft: true }) : toon(sleeve, { rim: RIM });
  elbow.add(mesh(limb('forearm', 0.046, 0.034, 0.27), mat, { outline: LINE }));
  return elbow;
}

// Armhaltung am Motorradlenker: [Schulter vor, Schulter seitlich, Ellbogen]; Grundpose, die Hände setzt solveGrips
const BARS_POSE = [1.2, 0.15, 0.4];
// Halber Querschnitt von Lenkergriff und Lenkradkranz (für die Griffhände des Fahrers)
const DRIVE_GRIP_R = 0.03;
// Beine auf dem Autositz: [Hüfte vor, Knie, Hüfte seitlich]
const SEATED_LEGS = [1.4, -0.8, 0.08];
// im tiefen Sportwagen: Beine fast gestreckt nach vorn
const SEATED_LEGS_LOW = [1.55, -0.2, 0.06];

export class CharacterModel {
  // skin / weaponSkin: Skins aus shared/skins.js (Kleidungsfarben bzw. Lackierung aller Waffen)
  constructor(characterId, { name = '', isBot = false, nameTag = true, skin: outfitSkin = null, weaponSkin = null } = {}) {
    this.def = skinnedCharacter(getCharacter(characterId), outfitSkin);
    this.weaponSkin = weaponSkin;
    const c = this.def.colors;
    const fem = this.def.gender === 'f';
    const outfit = this.def.outfit;
    const C = (color, extra = {}) => toon(color, { rim: RIM, ...extra });
    const part = (geo, color, outline = LINE) => mesh(geo, color && color.isMaterial ? color : C(color), { outline });

    this.root = new THREE.Group();
    this.body = new THREE.Group();
    // Zwischenebene für den Papierlook: drückt die Figur entlang der Blickrichtung flach (Pappfigur)
    this.flat = new THREE.Group();
    this.flat.matrixAutoUpdate = false;
    this.root.add(this.flat);
    this.flat.add(this.body);
    this.body.scale.setScalar(fem ? 0.965 : 1.0);
    this.sway = [];
    this.turn = 0;
    this.lastYaw = null;
    this.drive = 0;
    this.gait = 0;

    const boots = outfit === 'coat';
    // ---------- Beine ----------
    this.legs = [];
    const thighR = fem ? 0.074 : 0.081;
    for (const side of [-1, 1]) {
      const hip = new THREE.Group();
      hip.position.set(side * 0.076, 0.97, 0);
      hip.add(part(limb('thigh', thighR, 0.055, 0.515), c.pants));
      const knee = new THREE.Group();
      knee.position.y = -0.47;
      hip.add(knee);
      knee.add(part(limb('shin', boots ? 0.059 : 0.055, 0.041, 0.46), boots ? c.shoes : c.pants));
      cargo(this.def,hip,knee,side);
      const ankle = new THREE.Group();
      ankle.position.y = -0.415;
      knee.add(ankle);
      const shoe = part(lathe([[0,-0.056],[0.055,-0.055],[0.059,-0.042],
        [0.058,-0.022],[0.051,-0.009],[0.036,0.005],[0,0.014]],20), c.shoes);
      shoe.scale.z = 1.94;
      shoe.position.z = -0.04;
      ankle.add(shoe);
      for (let i=0; i<3; i++) {
        const lace = part(new THREE.BoxGeometry(0.063,0.008,0.011), c.accent, false);
        lace.position.set(0,0.016-i*0.006,-0.061-i*0.016);
        lace.rotation.y = (i%2 ? -1 : 1)*0.14;
        ankle.add(lace);
      }
      const sole = part(new THREE.CylinderGeometry(0.056, 0.06, 0.026, 14), darken(c.shoes, 0.55), false);
      sole.scale.set(1, 1, 1.95);
      sole.position.set(0, -0.062, -0.04);
      ankle.add(sole);
      const collar = part(new THREE.CylinderGeometry(0.056,0.061,0.095,12),c.shoes,false);
      collar.position.y=0.034;
      ankle.add(collar);
      const trim = part(new THREE.CylinderGeometry(0.065,0.066,0.022,16),c.accent,false);
      trim.position.y=0.077;
      ankle.add(trim);
      this.body.add(hip);
      this.legs.push({ hip, knee, ankle });
    }
    // Hüfte (Hose) als geschlossene Form, damit Beine fließend ansetzen
    const hips = part(lathe([[0.001, -0.135], [0.07, -0.125], [0.126, -0.07], [fem ? 0.134 : 0.13, -0.01], [fem ? 0.128 : 0.128, 0.04]], 20), c.pants);
    hips.scale.z = 0.66;
    hips.position.y = 0.985;
    this.body.add(hips);

    // ---------- Oberkörper ----------
    this.torso = new THREE.Group();
    this.torso.position.y = 0.99;
    this.body.add(this.torso);
    uniform(this);
    const shoulderX = fem ? 0.159 : 0.183;

    // ---------- Arme ----------
    this.arms = [];
    for (const side of [-1, 1]) {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * shoulderX, 0.435, 0);
      const elbow = new THREE.Group();
      elbow.position.y = -0.275;
      shoulder.add(elbow);
      const sleeve = sleeves(this.def,shoulder,elbow,side);
      elbow.add(part(limb('forearm',0.046,0.034,0.27),sleeve===c.skin ? toon(c.skin,{soft:true}) : sleeve));
      const hand = makeHand(this.def,elbow,side);
      this.torso.add(shoulder);
      this.arms.push({ shoulder, elbow, hand });
    }
    // Handgelenk der Schusshand: trägt Waffe und Griffhand gemeinsam, damit der Lauf auf der Ziellinie
    // bleiben kann, auch wenn der Unterarm schräg liegt
    this.wrist = new THREE.Group();
    this.wrist.position.y = -0.253;
    this.arms[1].elbow.add(this.wrist);
    this.leftWrist = new THREE.Group();
    this.leftWrist.position.y = -0.253;
    this.arms[0].elbow.add(this.leftWrist);
    this.weaponMount = new THREE.Group();
    this.weaponMount.position.y = -0.047;
    this.weaponMount.rotation.x = -Math.PI / 2;
    this.wrist.add(this.weaponMount);
    this.weaponMeshes = new Map();
    this.holds = new Map();
    this.hold = null;
    this.supportK = 0;
    this.aimRef = new THREE.Quaternion();
    this.bladeY = 0;
    this.currentWeapon = -1;

    // ---------- Kopf ----------
    const skin = toon(c.skin, { rim: RIM * 0.6, soft: true });
    const neck = part(new THREE.CylinderGeometry(0.043, 0.054, 0.155, 18), skin, false);
    neck.position.y = 0.563;
    this.torso.add(neck);
    this.head = new THREE.Group();
    this.head.position.set(0,0.704,-0.023);
    this.head.scale.set(HEAD_SCALE*(fem ? 0.966 : 1), HEAD_SCALE, HEAD_SCALE);
    this.torso.add(this.head);
    const skull = part(headGeometry(), toon(c.skin, { soft: true, vertexColors: true }), LINE * 0.85);
    this.head.add(skull);
    // Ein schmaler, warmer Schlagschatten unter dem Kinn.
    const underChin=part(new THREE.CylinderGeometry(0.044,0.047,0.062,20),darken(c.skin,0.39),false);
    underChin.position.y=0.587;
    this.torso.add(underChin);
    const face = new THREE.Mesh(faceGeometry(), new THREE.MeshBasicMaterial({
      map: faceTexture(this.def), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    // Nur die Augenpartie schließt sich. Brauen, Nasenlinie und Mund bleiben stehen.
    this.expression=skull.morphTargetInfluences;
    face.morphTargetInfluences=this.expression;
    for(const outline of skull.children) outline.morphTargetInfluences=this.expression;
    this.blink = { value: 0 };
    this.gaze = { value: new THREE.Vector2() };
    this.faceMaterial = face.material;
    face.material.onBeforeCompile = shader => {
      shader.uniforms.uLid = this.blink;
      shader.uniforms.uGaze=this.gaze;
      shader.fragmentShader = 'uniform vec2 uGaze; uniform float uLid;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
        vec2 uvEye = vMapUv;
        float eye = abs(uvEye.x-0.5);
        float mask = smoothstep(0.07,0.1,eye)*(1.0-smoothstep(0.348,0.405,eye));
        float y = uvEye.y - 0.56;
        float line = -0.035 + 0.66*pow(abs(eye-0.176),2.0);
        float lid = mix(0.088,line,uLid);
        float iris = 1.-smoothstep(0.038,0.087,length(vec2(eye-0.177,y*1.35)));
        vec4 paint = texture2D(map,uvEye-uGaze*iris*(1.-uLid));
        if (y > -0.088 && y < 0.036 + 0.053*smoothstep(0.08,0.31,eye) && uLid > 0.0) {
          float cover = smoothstep(lid-0.005,lid+0.005,y);
          paint.a *= 1.0 - mask*max(cover,smoothstep(0.7,0.97,uLid));
          float lash = (1.0-smoothstep(0.003,0.009,abs(y-lid))) * mask * smoothstep(0.15,0.7,uLid);
          paint = mix(paint,vec4(0.037,0.016,0.04,1.0),lash);
        }
        diffuseColor *= paint;
      `);
    };
    face.renderOrder = 1;
    this.head.add(face);
    for (const side of [-1, 1]) {
      const ear = part(new THREE.SphereGeometry(1, 10, 8), skin, false);
      ear.scale.set(0.014, 0.03, 0.022);
      ear.position.set(side * 0.118, -0.02, 0.012);
      this.head.add(ear);
    }
    this.buildHair(c, C);
    this.buildAccessories(c, C, part);

    // ---------- Gleitschirm ----------
    this.glider = buildWing(c);
    this.glider.position.y = 1.7;
    this.root.add(this.glider);

    // ---------- Namensschild ----------
    this.nameTag = null;
    if (nameTag && name) {
      const tex = canvasTexture(320, 72, (ctx, w, h) => {
        const label = isBot ? `${name} · AI` : name;
        ctx.font = '900 italic 32px "Segoe UI", system-ui, sans-serif';
        const tw = Math.min(w - 24, ctx.measureText(label).width + 36);
        ctx.fillStyle = 'rgba(29,21,48,0.72)';
        ctx.beginPath();
        ctx.roundRect((w - tw) / 2, 10, tw, h - 20, 18);
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isBot ? '#d9d4ff' : '#ffe27a';
        ctx.fillText(label, w / 2, h / 2 + 2, w - 40);
      });
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
      sprite.scale.set(1.7, 0.38, 1);
      sprite.position.y = 2.2;
      sprite.renderOrder = 5;
      this.root.add(sprite);
      this.nameTag = sprite;
    }

    // Animationszustand
    this.phase = Math.random() * 10;
    this.impactSpeed = 0;
    this.swingT = 0;
    this.recoilT = 0;
    this.boltT = 0; // Repetieren (< 0: kurz warten nach dem Schuss, 0–1: Ablauf)
    this.reloadPlan = null; // Nachladen (reload.js reloadPlan), reloadEl = vergangene Zeit (s)
    this.reloadEl = 0;
    this.reloadSt = reloadState();
    this.deadT = 0;
    this.hitT = 0;
    this.idleT = Math.random() * 10;
    this.blinkT = 2 + Math.random() * 3;
    this.equipT = 0;
    this.fireHoldT = 0;
    this.swingDir = 1;
    this.flinchDir = 1;
    this.landT = 0;
    this.landPower = 0;
    this.airTime = 0;
    this.wasGrounded = true;
    this.deathSide = Math.random() < 0.5 ? -1 : 1;
    this.root.traverse((o) => {
      if (o.isMesh && !o.userData.isOutline) {
        o.castShadow = true;
        // Haut behält die gemalte Schattierung auch bei grober Schattenkarte.
        o.receiveShadow = !!o.material.isMeshToonMaterial && o.material.gradientMap !== getSoftGradientMap();
      }
    });
    face.castShadow = false;
    // Weicher Kontaktschatten auch auf der niedrigsten Qualitätsstufe.
    const shade = canvasTexture(64, 64, ctx => {
      const fade = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      fade.addColorStop(0, '#25184b');
      fade.addColorStop(1, '#25184b00');
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, 64, 64);
    });
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.55, 1.15),
      new THREE.MeshBasicMaterial({ map: shade, transparent: true, depthWrite: false }));
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.visible = false;
    this.root.add(this.shadow);
    this.setWeapon(0);
  }

  buildHair(c, C) {
    const style = (HAIR[this.def.hairStyle] || HAIR.short)();
    const hairMat = C('#ffffff', { vertexColors:true, rim:0.12, rimColor: lighten(c.hair, 0.52) });
    const build = (geos) => {
      const base = new THREE.Color(c.hair);
      const shine = new THREE.Color(lighten(c.hair,0.48));
      const shade = new THREE.Color(darken(c.hair,0.48));
      for (const [index,g] of geos.entries()) {
        const pos = g.attributes.position;
        const color = new THREE.Color();
        const tones = [];
        for(let i=0;i<pos.count;i++){
          const x=pos.getX(i), y=pos.getY(i), z=pos.getZ(i);
          const band = y-0.067+0.33*x*x+0.008*Math.sin(x*63+z*28+index);
          const bright = Math.exp(-((band/0.013)**2));
          color.copy(shade).lerp(base,0.42+0.55*THREE.MathUtils.smoothstep(y,-0.128,0.09));
          color.multiplyScalar(0.84+0.23*Math.sin(index*2.68));
          const glint = Math.exp(-(((band-0.017)/0.005)**2));
          color.lerp(shine,bright*(0.43+0.26*Math.sin(index*7))+glint*0.34);
          color.multiplyScalar(0.97+0.064*Math.cos(x*480+50*y+index));
          tones.push(color.r,color.g,color.b);
        }
        g.setAttribute('color',new THREE.Float32BufferAttribute(tones,3));
        g.deleteAttribute('uv');
        if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
      }
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      const m = new THREE.Mesh(merged, hairMat);
      m.castShadow = true;
      addOutline(m, LINE*0.58);
      return m;
    };
    this.hair = new THREE.Group();
    this.head.add(this.hair);
    this.hair.add(build(style.static));
    for (const s of style.sway || []) {
      const g = new THREE.Group();
      g.position.set(...s.pivot);
      g.add(build(s.geos));
      this.hair.add(g);
      this.sway.push({ group: g, amp: s.amp, x: 0, velocity: 0 });
    }
    if (style.ribbon) {
      const [x, y, z] = style.ribbon;
      const mat = C(c.accent);
      for (const s of [-1, 1]) {
        const bow = mesh(new THREE.SphereGeometry(1, 10, 8), mat, { outline: LINE });
        bow.scale.set(0.05, 0.03, 0.018);
        bow.position.set(x + s * 0.045, y + 0.012, z + 0.012);
        bow.rotation.z = s * 0.5;
        this.hair.add(bow);
      }
      const knot = mesh(new THREE.SphereGeometry(0.02, 8, 6), mat, { outline: LINE });
      knot.position.set(x, y + 0.005, z + 0.014);
      this.hair.add(knot);
    }
    if (style.clips) {
      for (const dy of [0, 0.022]) {
        const clip = mesh(new THREE.BoxGeometry(0.045, 0.011, 0.012), C(c.accent), { outline: false });
        clip.position.set(0.098, 0.052 - dy, -0.108);
        clip.rotation.set(0, -0.72, 0.25);
        this.hair.add(clip);
      }
    }
    if (style.star) {
      const star = mesh(new THREE.OctahedronGeometry(0.024), new THREE.MeshBasicMaterial({ color: '#ffe27a' }), { outline: LINE * 0.7 });
      star.position.set(-0.105, 0.062, -0.095);
      star.scale.set(1, 1.3, 0.5);
      this.hair.add(star);
    }
  }

  buildAccessories(c, C, part) {
    const id = this.def.id;
    if (id === 'kaito') {
      // Schal mit wehenden Enden
      const scarf = part(new THREE.TorusGeometry(0.068, 0.032, 10, 22), c.accent);
      scarf.rotation.x = Math.PI / 2 - 0.12;
      scarf.position.y = 0.545;
      scarf.scale.set(1, 0.9, 1);
      this.torso.add(scarf);
    }
    this.cloth=drape(this.def,this.torso);
    headwear(this);
  }

  // code = Waffenindex | Seltenheit << 4
  setWeapon(code) {
    // Neue Waffenmodelle geladen: zwischengespeicherte Waffen und Griffhände neu bauen
    if (this.weaponEpoch !== weaponModelEpoch()) {
      this.weaponEpoch = weaponModelEpoch();
      for (const m of this.weaponMeshes.values()) disposeWeapon(m);
      this.weaponMeshes.clear();
      for (const h of this.holds.values()) h.right.removeFromParent(), h.left.removeFromParent();
      this.holds.clear();
      if (code === this.currentWeapon) this.currentWeapon = -2;
    }
    if (code === this.currentWeapon) return;
    if (this.boltT !== 0) {
      poseBolt(this.currentWeaponMesh()?.userData.bolt, boltPhase(0));
      this.boltT = 0;
    }
    this.stopReload();
    if (this.currentWeapon >= 0) this.equipT = 0.24;
    this.currentWeapon = code;
    for (const m of this.weaponMeshes.values()) m.visible = false;
    const id = WEAPON_IDS[code & 15] || 'blade';
    const rarity = code >> 4;
    const key = id + rarity;
    let m = this.weaponMeshes.get(key);
    if (!m) {
      m = createWeaponMesh(id, rarity, this.weaponSkin);
      m.traverse((o) => {
        if (o.isMesh && !o.userData.isOutline) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      this.weaponMount.add(m);
      this.weaponMeshes.set(key, m);
    }
    m.visible = true;
    this.isGun = id !== 'blade';
    for (const h of this.holds.values()) h.right.visible = h.left.visible = false;
    this.hold = this.isGun ? this.prepareHold(id) : null;
    if (this.hold) this.weaponMount.position.copy(this.hold.mount);
    else this.weaponMount.position.set(0, -0.047, 0);
  }

  // Griffhände für eine Waffe: rechts um den Pistolengriff (Waffe sitzt so, dass der Griff in der
  // Faust liegt), links um Handschutz oder Vordergriff. Einmal je Waffe gebaut.
  prepareHold(id) {
    const H = holdOf(id);
    if (!H) return null;
    let h = this.holds.get(id);
    if (h) return h;
    const [gy, gz, a, b, rake] = H.grip;
    const R = makeGripHand(this.def, this.wrist, 1, a, b);
    R.hand.position.y = 0;
    R.hand.rotation.x = -rake; // Griff ist nach hinten geneigt, das Handgelenk knickt mit
    R.hand.updateMatrix();
    const c = R.center.clone().applyMatrix4(R.hand.matrix);
    const f = H.fore;
    const L = makeGripHand(this.def, this.leftWrist, -1, f.a, f.b);
    L.hand.position.y = 0;
    h = {
      right: R.hand, left: L.hand,
      leftCenter: L.center,
      // Waffe (x, y, z) liegt im Handgelenksraum bei Lage + (x, z, −y)
      mount: new THREE.Vector3(c.x, c.y - gz, c.z + gy),
      fore: new THREE.Vector3(...f.at),
      axis: f.axis === 'y' ? new THREE.Vector3(0, -1, 0) : new THREE.Vector3(0, 0, 1),
      // Handfläche → Waffe: unter dem Handschutz nach oben, am senkrechten Griff nach rechts
      palm: f.axis === 'y' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(f.roll || 0, 1, 0),
      pose: H.pose || [0, 0, 0],
      blade: H.blade || 0,
    };
    if (this.lodParts) {
      for (const o of [h.right, h.left]) {
        o.geometry.computeBoundingSphere();
        this.lodParts.push({ o, outline: null, r: o.geometry.boundingSphere.radius });
        if (this.lod === 2) o.layers.set(1);
      }
    }
    this.holds.set(id, h);
    return h;
  }

  // Liegend oder ausgeschieden: linke Hand lässt die Waffe los
  releaseSupport() {
    this.supportK = 0;
    this.wrist.quaternion.identity();
    this.leftWrist.quaternion.identity();
    this.arms[0].hand.visible = true;
    if (this.hold) this.hold.left.visible = false;
    if (this.wheelHands?.[1].hand.visible) {
      for (const H of this.wheelHands) H.hand.visible = false;
      this.arms[1].hand.visible = true;
    }
  }

  // Stützhand an die Waffe: Lage und Ausrichtung der Hand stehen fest (Handfläche unter dem Handschutz bzw.
  // seitlich am Griff), daraus folgt das Handgelenk; Schulter und Ellbogen per Zweigelenk-IK dorthin.
  // k blendet von der Grundpose über.
  solveSupport(k) {
    const A = this.arms, h = this.hold;
    for (const o of [A[1].shoulder, A[1].elbow, this.wrist, this.weaponMount]) o.updateMatrix();
    const M = _m1.multiplyMatrices(A[1].shoulder.matrix, A[1].elbow.matrix).multiply(this.wrist.matrix).multiply(this.weaponMount.matrix);
    const T = _v1.copy(h.fore);
    if (this.reloadSt.active) T.add(this.reloadSt.hand); // Nachladen: Hand am Magazin statt am Handschutz
    T.applyMatrix4(M);
    // Hand: z entlang des umfassten Teils, x zeigt von der Handfläche zur Waffe
    const Z = _v2.copy(h.axis).transformDirection(M);
    const X = _v3.copy(h.palm).transformDirection(M);
    X.addScaledVector(Z, -X.dot(Z)).normalize();
    const Y = _v4.crossVectors(Z, X);
    const hand = _q1.setFromRotationMatrix(_m2.makeBasis(X, Y, Z));
    const W = T.sub(_v5.copy(h.leftCenter).applyQuaternion(hand)); // Handgelenk
    this.reachArm(0, W, hand, k);
  }

  // Zweigelenk-IK im Rumpfraum: Schulter und Ellbogen von Arm i (0 links, 1 rechts) so drehen, dass das
  // Handgelenk bei W liegt (bzw. so nah wie möglich), dann die Hand in die Lage hand. Ellbogen nach unten außen.
  // k blendet von der Grundpose über.
  reachArm(i, W, hand, k) {
    const A = this.arms[i], wrist = i ? this.wrist : this.leftWrist;
    const side = i ? 1 : -1;
    const S = A.shoulder.position;
    const L1 = -A.elbow.position.y, L2 = -wrist.position.y;
    const toW = _v5.copy(W).sub(S);
    const d = THREE.MathUtils.clamp(toW.length(), Math.abs(L1 - L2) + 1e-3, L1 + L2 - 1e-3);
    const n = toW.normalize();
    const pole = _v6.set(side * 0.6, -1, 0.35).addScaledVector(n, -_v7.set(side * 0.6, -1, 0.35).dot(n)).normalize();
    const along = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
    const E = _v7.copy(S).addScaledVector(n, along).addScaledVector(pole, Math.sqrt(Math.max(0, L1 * L1 - along * along)));
    const Wr = _v8.copy(S).addScaledVector(n, d); // erreichbares Handgelenk
    const up = _v9.copy(S).sub(E).normalize();
    const f = _v10.copy(Wr).sub(E).normalize();
    const zs = _v11.copy(f).addScaledVector(up, -f.dot(up)).negate().normalize();
    const xs = _v12.crossVectors(up, zs);
    const sh = _q2.setFromRotationMatrix(_m3.makeBasis(xs, up, zs));
    const bend = Math.acos(THREE.MathUtils.clamp(-up.dot(f), -1, 1));
    A.shoulder.quaternion.slerp(sh, k);
    A.elbow.quaternion.slerp(_q3.setFromAxisAngle(_v12.set(1, 0, 0), bend), k);
    // Handgelenk: Hand in die gewünschte Lage, unabhängig von der Armstellung
    const arm = _q2.multiply(_q3).invert().multiply(hand);
    wrist.quaternion.identity().slerp(arm, k);
  }

  // Griffhände für Lenker und Lenkrad (einmal je Figur gebaut)
  prepareWheelHands() {
    if (this.wheelHands) return this.wheelHands;
    const r = DRIVE_GRIP_R;
    this.wheelHands = [this.leftWrist, this.wrist].map((wrist, i) => {
      const H = makeGripHand(this.def, wrist, i ? 1 : -1, r, r);
      H.hand.position.y = 0;
      if (this.lodParts) {
        H.hand.geometry.computeBoundingSphere();
        this.lodParts.push({ o: H.hand, outline: null, r: H.hand.geometry.boundingSphere.radius });
        if (this.lod === 2) H.hand.layers.set(1);
      }
      return H;
    });
    return this.wheelHands;
  }

  // Fahrer: beide Hände an Lenker bzw. Lenkrad. grips = [links, rechts] in Weltlage, je { p: Griffpunkt,
  // axis: Richtung des umfassten Rohrs, push: Richtung Handfläche → Rohr }. k blendet über.
  solveGrips(grips, k) {
    const H = this.prepareWheelHands();
    // Rumpflage ohne das Flachdrücken des Papierlooks (this.flat): die Pose wird in echter Tiefe gerechnet, flach
    // gedrückt wird erst beim Zeichnen (zur Kamera hin, dabei bleiben die Hände im Bild am Lenkrad)
    this.root.updateWorldMatrix(true, false);
    this.body.updateMatrix();
    this.torso.updateMatrix();
    const TW = _m4.multiplyMatrices(this.root.matrixWorld, this.body.matrix).multiply(this.torso.matrix);
    _m1.copy(TW).invert();
    TW.decompose(_v1, _q1, _v2);
    const rot = _q1.invert();
    const qs = [];
    for (let i = 0; i < 2; i++) {
      const g = grips[i], side = i ? 1 : -1;
      const T = _v1.copy(g.p).applyMatrix4(_m1);
      const Z = _v2.copy(g.axis).applyQuaternion(rot).normalize();
      // Handraum: Handfläche → Griff ist −side·x
      const X = _v3.copy(g.push).applyQuaternion(rot).multiplyScalar(-side);
      X.addScaledVector(Z, -X.dot(Z)).normalize();
      let Y = _v4.crossVectors(Z, X);
      // +y der Hand zeigt zum Unterarm (Richtung Schulter); sonst Rohrrichtung umdrehen
      if (Y.dot(_v5.copy(this.arms[i].shoulder.position).sub(T)) < 0) {
        Z.negate();
        Y = _v4.crossVectors(Z, X);
      }
      const hand = new THREE.Quaternion().setFromRotationMatrix(_m2.makeBasis(X, Y, Z));
      const W = _v6.copy(H[i].center).applyQuaternion(hand);
      qs.push([T.clone().sub(W), hand]);
    }
    for (let i = 0; i < 2; i++) this.reachArm(i, qs[i][0], qs[i][1], k);
  }

  swing() {
    this.swingT = SWING_TIME;
    this.swingDir *= -1;
  }

  recoil() {
    this.recoilT = 0.11;
    this.fireHoldT = 0.8;
  }

  // Repetierer nach dem Schuss durchladen: Kammerstängel hoch, zurück, vor, runter
  cycleBolt() {
    this.boltT = -0.12 / BOLT_TIME;
    this.fireHoldT = Math.max(this.fireHoldT, 1.3);
  }

  // Nachladen abspielen (plan aus reload.js reloadPlan; el: schon vergangene Zeit, z. B. bei spät eintreffender Nachricht)
  reload(plan, el = 0) {
    if (!plan) return;
    this.reloadPlan = plan;
    this.reloadEl = el;
    this.fireHoldT = Math.max(this.fireHoldT, plan.time - el + 0.3); // Waffe im Anschlag, nicht vor der Brust
  }

  stopReload() {
    if (!this.reloadPlan) return;
    this.reloadPlan = null;
    this.reloadSt.active = false;
    this.reloadSt.hand.set(0, 0, 0);
    resetReload(this.currentWeaponMesh());
  }

  currentWeaponMesh() {
    return this.weaponMeshes.get((WEAPON_IDS[this.currentWeapon & 15] || 'blade') + (this.currentWeapon >> 4));
  }

  flashHit() {
    this.hitT = 0.24;
    this.flinchDir = Math.random() < 0.5 ? -1 : 1;
  }

  muzzleWorldPosition(target = new THREE.Vector3()) {
    const m = this.weaponMeshes.get((WEAPON_IDS[this.currentWeapon & 15] || 'blade') + (this.currentWeapon >> 4));
    this.root.updateMatrixWorld(true);
    if (!m) return this.root.getWorldPosition(target).add(new THREE.Vector3(0, 1.4, 0));
    return m.localToWorld(m.userData.muzzle ? target.copy(m.userData.muzzle) : target.set(0, 0.03, -0.6));
  }

  /**
   * Prozedurale Ganzkörper-Animation aus überlagerten Schichten:
   * Gangzyklus (richtungsabhängig: vorwärts, rückwärts, seitwärts), Sprung/Fall/Landung, Gleiten,
   * Zielen mit Rückstoß, Nahkampfschwung, Waffenwechsel, Trefferreaktion, Ausscheiden.
   * @param {number} dt
   * @param {{speed:number, moveF?:number, moveR?:number, vy?:number, grounded:boolean, gliding:boolean,
   *          alive:boolean, pitch:number, sprint:boolean, lobby?:boolean, heightAt?:Function}} s
   */
  // Detailstufen nach Entfernung: kleine Teile und feine Umrisse, die auf dem Bildschirm
  // kleiner als ein paar Pixel wären, wandern auf Ebene 1 (wird von Kamera und Schatten nicht
  // gezeichnet). Das spart auf Distanz rund die Hälfte der Draw-Calls je Figur.
  // Ebene statt visible, damit die Animation Sichtbarkeiten weiter frei setzen kann.
  buildLod() {
    this.lodParts = [];
    const s = new THREE.Vector3();
    this.root.updateMatrixWorld(true);
    const rootScale = Math.max(this.root.scale.x, 1e-6);
    this.root.traverse((o) => {
      if (!o.isMesh || o === this.shadow || o.userData.isOutline || !o.geometry) return;
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      o.getWorldScale(s);
      const r = (o.geometry.boundingSphere.radius * Math.max(s.x, s.y, s.z)) / rootScale;
      const outline = o.children.find((c) => c.userData.isOutline) || null;
      this.lodParts.push({ o, outline, r });
    });
  }

  // Papierfigur: flach zur Kamera gedrückt (ohne weißen Schnittrand, der wurde in 1.40.1 entfernt).
  // Die Pose bleibt erhalten – von der Seite sieht man das Profil, von hinten den Rücken.
  // cam = null: nicht flach drücken (Kamera sitzt im Kopf der Figur am Steuer; flach gedrückt lägen die Arme
  // im Rumpf statt vorn am Lenkrad)
  paperFacing(cam) {
    if (!cam) {
      this.flat.matrix.identity();
      this.flat.matrixWorldNeedsUpdate = true;
      return;
    }
    const a = Math.atan2(cam.x - this.root.position.x, cam.z - this.root.position.z) - this.root.rotation.y;
    const sn = Math.sin(a), cs = Math.cos(a), k = 1 - PAPER_DEPTH;
    // M = I − (1 − Tiefe) · d dᵀ mit d = Blickrichtung im Figurenraum
    this.flat.matrix.set(
      1 - k * sn * sn, 0, -k * sn * cs, 0,
      0, 1, 0, 0,
      -k * sn * cs, 0, 1 - k * cs * cs, 0,
      0, 0, 0, 1,
    );
    this.flat.matrixWorldNeedsUpdate = true;
  }

  // level 0 = alles, 1 = mittlere Entfernung, 2 = weit entfernt
  setLod(level) {
    if (level === this.lod) return;
    if (!this.lodParts) this.buildLod();
    this.lod = level;
    for (const { o, outline, r } of this.lodParts) {
      const hide = level === 2 ? r < 0.12 : level === 1 ? r < 0.05 : false;
      const hideLine = hide || level === 2 || (level === 1 && r < 0.15);
      o.layers.set(hide ? 1 : 0);
      if (outline) outline.layers.set(hideLine ? 1 : 0);
    }
  }

  update(dt, s) {
    const L = this.legs;
    // Die Bodenanpassung ist nur für das aktuelle Bild bestimmt und
    // soll die Interpolation der nächsten Pose nicht beeinflussen.
    for(const leg of L) {
      if(!leg.preSlope) continue;
      const {hip,knee,ankle}=leg;
      hip.rotation.x=leg.preSlope.hip;
      knee.rotation.x=leg.preSlope.knee;
      ankle.rotation.x=leg.preSlope.ankle;
      leg.preSlope=null;
    }
    const A = this.arms;
    // Stützhand-IK gilt nur für das aktuelle Bild: Grundpose der linken Hand wiederherstellen
    if (this.armFk) {
      const f = this.armFk;
      A[0].shoulder.rotation.set(f[0], 0, f[1]);
      A[0].elbow.rotation.set(f[2], 0, f[3]);
      this.leftWrist.quaternion.identity();
      this.armFk = null;
    }
    // Hände am Lenker gelten ebenso nur für das aktuelle Bild
    if (this.gripFk) {
      const f = this.gripFk;
      for (let i = 0; i < 2; i++) {
        A[i].shoulder.rotation.set(f[i][0], 0, f[i][1]);
        A[i].elbow.rotation.set(f[i][2], 0, f[i][3]);
      }
      this.leftWrist.quaternion.identity();
      this.wrist.quaternion.identity();
      this.gripFk = null;
    }
    // Absprung: erst freier Fall (Schirm zu), dann klappt der Fallschirm aus dem Rucksack auf
    const freefall = !!s.gliding && !!s.freefall && s.alive;
    this.freeK = THREE.MathUtils.damp(this.freeK ?? 0, freefall ? 1 : 0, 5, dt);
    this.chuteT = s.gliding && !freefall ? Math.min(1, (this.chuteT ?? 1) + dt / CHUTE_OPEN_TIME) : 0;
    this.glider.visible = !!s.gliding && !freefall && s.alive;
    this.idleT += dt;
    this.blinkT -= dt;
    if (this.blinkT <= 0) this.blinkT = 2.3 + Math.random()*3.8;
    this.blink.value = s.alive ? THREE.MathUtils.smoothstep(this.blinkT,0,0.085)
      * (1-THREE.MathUtils.smoothstep(this.blinkT,0.115,0.18)) : 1;

    // ---------- Ausscheiden: nach hinten umfallen, Arme ausgebreitet ----------
    if (!s.alive) {
      this.deadT = Math.min(1, this.deadT + dt * 1.9);
      const k = 1 - (1 - this.deadT) ** 3;
      const bounce = this.deadT > 0.75 ? Math.sin((this.deadT - 0.75) * 4 * Math.PI) * 0.05 * (1 - this.deadT) * 4 : 0;
      this.body.rotation.x = k * (Math.PI / 2 - 0.06);
      this.body.rotation.z = this.deathSide * 0.28 * k;
      this.body.position.y = 0.1 * k + Math.max(0, bounce);
      this.body.position.z = lerp(this.body.position.z, 0, dt * 6); // falls vorher am Boden gelegen
      this.downT = 0;
      this.torso.rotation.set(lerp(this.torso.rotation.x, 0.1, dt * 6), 0, 0);
      this.head.rotation.x = lerp(this.head.rotation.x, 0.25, dt * 6);
      A[0].shoulder.rotation.x = lerp(A[0].shoulder.rotation.x, 0.3, dt * 8);
      A[1].shoulder.rotation.x = lerp(A[1].shoulder.rotation.x, 0.5, dt * 8);
      A[0].shoulder.rotation.z = lerp(A[0].shoulder.rotation.z, -1.25, dt * 8);
      A[1].shoulder.rotation.z = lerp(A[1].shoulder.rotation.z, 1.05, dt * 8);
      A[0].elbow.rotation.x = lerp(A[0].elbow.rotation.x, 0.5, dt * 8);
      A[1].elbow.rotation.x = lerp(A[1].elbow.rotation.x, 0.3, dt * 8);
      L[0].hip.rotation.x = lerp(L[0].hip.rotation.x, 0.25, dt * 8);
      L[1].hip.rotation.x = lerp(L[1].hip.rotation.x, -0.05, dt * 8);
      L[0].hip.rotation.z = lerp(L[0].hip.rotation.z, -0.22, dt * 8);
      L[1].hip.rotation.z = lerp(L[1].hip.rotation.z, 0.18, dt * 8);
      L[0].knee.rotation.x = lerp(L[0].knee.rotation.x, -0.7, dt * 8);
      L[1].knee.rotation.x = lerp(L[1].knee.rotation.x, -0.15, dt * 8);
      if (this.nameTag) this.nameTag.visible = false;
      this.releaseSupport();
      return;
    }
    if (this.deadT > 0) {
      this.deadT = 0;
      this.body.rotation.set(0, 0, 0);
      this.body.position.y = 0;
      this.body.position.z = 0;
      if (this.nameTag) this.nameTag.visible = true;
    }

    // ---------- Niedergeschlagen (Duo/Squad): bäuchlings am Boden, kriecht mit den Armen ----------
    if (s.downed) {
      this.downT = Math.min(1, (this.downT || 0) + dt * 3.2);
      const k = 1 - (1 - this.downT) ** 3;
      const crawl = Math.min(s.speed || 0, 2.5);
      this.crawlPhase = (this.crawlPhase || 0) + crawl * dt * 4.5;
      const c = Math.sin(this.crawlPhase) * Math.min(1, crawl);
      this.body.rotation.set(-k * (Math.PI / 2 - 0.12), 0, 0);
      this.body.position.y = 0.16 * k;
      // Körpermitte über den Standpunkt schieben (dort liegt die Trefferfläche): Füße hinten, Kopf vorn
      this.body.position.z = 0.75 * k;
      this.torso.rotation.set(lerp(this.torso.rotation.x, -0.08, dt * 8), 0, 0);
      this.head.rotation.x = lerp(this.head.rotation.x, -0.75, dt * 8);
      // Arme nach vorn (über den Kopf), abwechselnd ziehend
      A[0].shoulder.rotation.x = lerp(A[0].shoulder.rotation.x, 2.5 + c * 0.45, dt * 10);
      A[1].shoulder.rotation.x = lerp(A[1].shoulder.rotation.x, 2.5 - c * 0.45, dt * 10);
      A[0].shoulder.rotation.z = lerp(A[0].shoulder.rotation.z, -0.35, dt * 8);
      A[1].shoulder.rotation.z = lerp(A[1].shoulder.rotation.z, 0.35, dt * 8);
      A[0].elbow.rotation.x = lerp(A[0].elbow.rotation.x, 0.5 - c * 0.3, dt * 10);
      A[1].elbow.rotation.x = lerp(A[1].elbow.rotation.x, 0.5 + c * 0.3, dt * 10);
      L[0].hip.rotation.x = lerp(L[0].hip.rotation.x, 0.12 + c * 0.25, dt * 10);
      L[1].hip.rotation.x = lerp(L[1].hip.rotation.x, 0.12 - c * 0.25, dt * 10);
      L[0].hip.rotation.z = lerp(L[0].hip.rotation.z, -0.12, dt * 8);
      L[1].hip.rotation.z = lerp(L[1].hip.rotation.z, 0.12, dt * 8);
      L[0].knee.rotation.x = lerp(L[0].knee.rotation.x, -0.35 - Math.max(0, c) * 0.5, dt * 10);
      L[1].knee.rotation.x = lerp(L[1].knee.rotation.x, -0.35 - Math.max(0, -c) * 0.5, dt * 10);
      this.glider.visible = false;
      this.releaseSupport();
      return;
    }
    if (this.downT > 0) {
      // Wiederbelebt: aufstehen
      this.downT = 0;
      this.body.rotation.set(0, 0, 0);
      this.body.position.y = 0;
      this.body.position.z = 0;
    }

    // ---------- Eingangsgrößen ----------
    const speed = s.speed || 0;
    const mf = s.moveF ?? 1; // Anteil der Bewegung in Blickrichtung (−1 = rückwärts)
    const mr = s.moveR ?? 0; // Anteil nach rechts (−1 = links)
    const vy = s.vy || 0;
    const pitch = s.pitch || 0;
    const grounded = s.grounded && !s.gliding;
    // Haltungen: geduckt, Slide (Rutschen) und Sitzen auf dem Drachen, weich überblendet
    const riding = !!s.riding;
    const sliding = !!s.slide && grounded && !riding;
    const crouching = !!s.crouch && !sliding && !riding;
    this.crouchK = THREE.MathUtils.damp(this.crouchK ?? 0, crouching ? 1 : 0, 12, dt);
    this.slideK = THREE.MathUtils.damp(this.slideK ?? 0, sliding ? 1 : 0, 16, dt);
    this.rideK = riding ? 1 : 0;
    this.gait = THREE.MathUtils.damp(this.gait, grounded ? Math.min(1, speed/5) : 0, 14, dt);
    const amp = grounded ? this.gait : 0;
    const fast = grounded ? clamp01((speed - 6.4) / 2.6) : 0;
    const armed = this.isGun;
    const climbing = !!s.climb && s.alive && !riding;
    // Kletterzyklus folgt dem Weg nach oben (wie die Hände in der Ich-Sicht, climbHands.js): ein Zyklus = beide
    // Hände je einmal; beim Herunterrutschen halten beide Hände oben fest
    if (climbing) this.climbPhase = (this.climbPhase || 0) + Math.max(0, vy) * dt * 2 * Math.PI / CLIMB_CYCLE;
    this.climbK = THREE.MathUtils.damp(this.climbK ?? 0, climbing ? 1 : 0, 14, dt);
    this.climbSlide = THREE.MathUtils.damp(this.climbSlide ?? 0, climbing && vy < -0.5 ? 1 : 0, 10, dt);
    // Eigener Sprintzyklus: hohe Knie, Fersen zum Gesäß, kräftiger Armeinsatz, kurze Flugphase
    this.sprintK = THREE.MathUtils.damp(this.sprintK ?? 0, grounded && s.sprint && speed > 7 && mf > 0.3 ? 1 : 0, 9, dt);
    const sprintK = this.sprintK;

    // Kurvenneigung und verzögerte Gegenbewegung beim Abbremsen.
    const delta = this.root.rotation.y - (this.lastYaw ?? this.root.rotation.y);
    this.lastYaw = this.root.rotation.y;
    const rate = Math.atan2(Math.sin(delta), Math.cos(delta)) / Math.max(dt, 0.001);
    this.turn = THREE.MathUtils.damp(this.turn, THREE.MathUtils.clamp(rate / 4, -1, 1), 9, dt);
    const drive = amp * mf;
    this.drive = THREE.MathUtils.damp(this.drive, drive, 7, dt);
    const impulse = grounded ? drive - this.drive : 0;
    if (s.gliding) {
      // Öffnen: der Schirm schießt nach oben, entfaltet sich in die Breite und federt nach
      const k = this.chuteT;
      const out = 1 - (1 - k) ** 3;
      const spread = k >= 1 ? 1 : 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2; // leicht über 1 (Nachfedern)
      this.glider.rotation.z = 0.33 * this.turn - mr * 0.22 + 0.04 * Math.sin(this.idleT * 2);
      this.glider.rotation.x = -0.07 * mf + 0.045 * Math.cos(this.idleT * 2.4) + 0.5 * (1 - out);
      this.glider.position.y = 0.9 + 0.8 * out;
      this.glider.scale.set(0.12 + 0.88 * spread, (0.3 + 0.7 * out) * (1 + 0.035 * Math.sin(this.idleT * 3)), 0.5 + 0.5 * out);
    }

    // Landung erkennen (federt in den Knien ab)
    if (grounded && !this.wasGrounded && this.airTime > 0.22) {
      this.landT = LAND_TIME;
      this.landPower = clamp01(0.2 + this.impactSpeed / 15);
    }
    this.impactSpeed = grounded ? 0 : Math.max(this.impactSpeed,-vy);
    this.airTime = grounded ? 0 : this.airTime + dt;
    this.wasGrounded = grounded;
    let land = 0;
    if (this.landT > 0) {
      this.landT -= dt;
      land = Math.sin(clamp01(this.landT / LAND_TIME) * Math.PI) * this.landPower;
    }

    // ---------- Gangzyklus ----------
    // Distanz statt Zeit bestimmt den Schritt. Lange Sprints verlängern den Schritt.
    const cycle = 2.45 + fast * 1.18 + sprintK * 0.55;
    if (grounded) this.phase += Math.min(speed,10) * dt * 2 * Math.PI / cycle;
    const sn = Math.sin(this.phase);
    const cs = Math.cos(this.phase);
    const stride = (0.6 + fast * 0.3) * (mf < -0.3 ? 0.7 : 1);

    let hipLx;
    let hipRx;
    let hipLz = 0;
    let hipRz = 0;
    let kneeL;
    let kneeR;
    if (climbing) {
      // Klettern: Beine steigen abwechselnd, Knie stark gebeugt
      const c = Math.sin(this.climbPhase) * (1 - this.climbSlide);
      hipLx = 0.75 + c * 0.45;
      hipRx = 0.75 - c * 0.45;
      kneeL = -1.25 - Math.max(0, c) * 0.5;
      kneeR = -1.25 - Math.max(0, -c) * 0.5;
    } else if (freefall) {
      // Freier Fall, Bauch nach unten: Beine leicht gespreizt, Unterschenkel angewinkelt, flattern im Fahrtwind
      const flutter = Math.sin(this.idleT * 9) * 0.04;
      hipLx = -0.25 + flutter;
      hipRx = -0.25 - flutter;
      hipLz = -0.22;
      hipRz = 0.22;
      kneeL = -1.0;
      kneeR = -1.0;
    } else if (s.gliding) {
      const swayG = Math.sin(this.idleT * 1.4) * 0.07;
      hipLx = -0.22 + swayG;
      hipRx = -0.36 - swayG;
      kneeL = -0.62;
      kneeR = -0.42;
    } else if (!grounded) {
      if (vy > 0.8) {
        // Absprung: ein Knie hochgezogen
        hipLx = 1.0;
        kneeL = -1.4;
        hipRx = -0.2;
        kneeR = -0.4;
      } else {
        // Fall: Beine suchen den Boden
        hipLx = 0.42;
        kneeL = -0.62;
        hipRx = 0.08;
        kneeR = -0.3;
      }
    } else {
      hipLx = sn * stride * amp * mf;
      hipRx = -sn * stride * amp * mf;
      hipLz = sn * 0.32 * amp * mr;
      hipRz = -sn * 0.32 * amp * mr;
      // Knie heben sich in der Schwungphase des jeweiligen Beins
      const lift = 1.0 + fast * 0.5;
      kneeL = -(0.1 + Math.max(0, cs) * lift) * amp - 0.05;
      kneeR = -(0.1 + Math.max(0, -cs) * lift) * amp - 0.05;
      // leichte Grätsche im Stand
      hipLx += (1 - amp) * 0.19;
      hipRx -= (1 - amp) * 0.045;
      kneeL -= (1 - amp) * 0.12;
      hipLz -= (1 - amp) * 0.075;
      hipRz += (1 - amp) * 0.045;
      if (sprintK > 0.01) {
        // Sprint: Oberschenkel weit nach vorn, Unterschenkel in der Rückholphase fast waagerecht
        const k = sprintK;
        hipLx = lerp(hipLx, 0.28 + 0.95 * sn, k);
        hipRx = lerp(hipRx, 0.28 - 0.95 * sn, k);
        kneeL = lerp(kneeL, -(0.28 + 1.75 * Math.max(0, cs) + 0.35 * Math.max(0, -sn)), k);
        kneeR = lerp(kneeR, -(0.28 + 1.75 * Math.max(0, -cs) + 0.35 * Math.max(0, sn)), k);
        hipLz = lerp(hipLz, 0, k);
        hipRz = lerp(hipRz, 0, k);
      }
    }
    // Geduckt: Hüfte tiefer, Füße bleiben am Boden (Beinkette neu lösen), kürzere Schritte
    const crouchDrop = 0.36 * this.crouchK;
    if (this.crouchK > 0.01) {
      const solve = (h, k) => {
        const fwd = 0.47 * Math.sin(h) + 0.415 * Math.sin(h + k);
        const down = 0.47 * Math.cos(h) + 0.415 * Math.cos(h + k);
        return footPose(fwd * 0.75 + 0.08, down - crouchDrop);
      };
      const l = solve(hipLx, kneeL);
      const r = solve(hipRx, kneeR);
      hipLx = lerp(hipLx, l.hip, this.crouchK);
      kneeL = lerp(kneeL, l.knee, this.crouchK);
      hipRx = lerp(hipRx, r.hip, this.crouchK);
      kneeR = lerp(kneeR, r.knee, this.crouchK);
    }
    // Slide: vorderes Bein gestreckt, hinteres untergeschlagen
    const slideDrop = 0.6 * this.slideK;
    if (this.slideK > 0.01) {
      const front = footPose(0.74, 0.97 - 0.6 - 0.06);
      const back = footPose(-0.06, 0.97 - 0.6 - 0.2);
      hipLx = lerp(hipLx, front.hip, this.slideK);
      kneeL = lerp(kneeL, front.knee, this.slideK);
      hipRx = lerp(hipRx, back.hip, this.slideK);
      kneeR = lerp(kneeR, back.knee, this.slideK);
      hipLz = lerp(hipLz, -0.08, this.slideK);
      hipRz = lerp(hipRz, 0.32, this.slideK);
    }
    // Im Sattel: Beine seitlich um den Drachenrücken
    if (this.rideK && s.seated) {
      // Auf dem Autositz: Oberschenkel fast waagerecht nach vorn, Unterschenkel schräg zum Fußraum
      const P = s.seated === 'low' ? SEATED_LEGS_LOW : SEATED_LEGS;
      hipLx = hipRx = P[0];
      kneeL = kneeR = P[1];
      hipLz = -P[2];
      hipRz = P[2];
    } else if (this.rideK) {
      hipLx = hipRx = 1.25;
      kneeL = kneeR = -1.35;
      hipLz = -0.5;
      hipRz = 0.5;
    }
    if (land > 0) {
      hipLx += 0.5 * land;
      hipRx += 0.42 * land;
      kneeL -= 0.95 * land;
      kneeR -= 0.85 * land;
    }
    const legRate = 1 - Math.exp(-25*dt);
    L[0].hip.rotation.x = lerp(L[0].hip.rotation.x, hipLx, legRate);
    L[1].hip.rotation.x = lerp(L[1].hip.rotation.x, hipRx, legRate);
    L[0].hip.rotation.z = lerp(L[0].hip.rotation.z, hipLz, legRate);
    L[1].hip.rotation.z = lerp(L[1].hip.rotation.z, hipRz, legRate);
    L[0].knee.rotation.x = lerp(L[0].knee.rotation.x, kneeL, legRate);
    L[1].knee.rotation.x = lerp(L[1].knee.rotation.x, kneeR, legRate);

    // Knöchel gleichen die Ausrichtung des Unterschenkels während der Standphase aus.
    for (let i=0; i<2; i++) {
      const {hip,knee,ankle} = L[i];
      const lift = Math.max(0, i===0 ? cs : -cs);
      const pitch = grounded ? -(hip.rotation.x+knee.rotation.x) * (1-lift*0.65)
        - lift*0.32*amp : -0.34;
      ankle.rotation.x = THREE.MathUtils.damp(ankle.rotation.x,pitch,32,dt);
      ankle.rotation.y = (i ? -1 : 1)*0.23*(1-amp);
      ankle.rotation.z = -hip.rotation.z*0.75;
    }

    // ---------- Körper: Auf und Ab, Neigung in Bewegungsrichtung ----------
    let flinch = 0;
    if (this.hitT > 0) {
      this.hitT -= dt;
      flinch = Math.sin(clamp01(this.hitT / 0.24) * Math.PI);
    }
    // Sprint: tiefer Bodenkontakt und deutliche Flugphase zwischen den Schritten
    const bob = grounded ? lerp(-(0.048 + Math.cos(this.phase * 2)*0.033)*amp, -0.075 - Math.cos(this.phase * 2) * 0.06, sprintK) : 0;
    // Seitliche Gewichtsverlagerung auf das Standbein und ruhiger Leerlauf.
    this.body.position.x = cs*0.032*amp + Math.sin(this.idleT*1.35)*0.009*(1-amp);
    this.body.position.y = bob * (1 - this.crouchK * 0.5) * (1 - this.slideK) - 0.15 * land - crouchDrop - slideDrop - 0.82 * this.rideK
      + (flinch > 0 ? Math.sin(this.hitT * 70) * 0.012 : 0);
    const roll = grounded ? this.turn * amp * 0.19 - mr * 0.14 * amp + sn * 0.03 * amp : s.gliding ? this.glider.rotation.z * 0.45 : 0;
    this.body.rotation.z = lerp(this.body.rotation.z, roll, dt * 8);
    // Freier Fall: Bauch zum Boden, im Sturzflug (Sprint) mehr Kopf voraus; der Körper dreht um die Hüfte
    const dive = clamp01((-vy - FREEFALL_SPEED - 1) / 8);
    const glidePitch = s.gliding ? -0.16 - Math.min(0.2, speed * 0.015) : 0;
    this.body.rotation.x = lerp(this.body.rotation.x, lerp(glidePitch, -1.3 - 0.45 * dive + 0.12 * mf, this.freeK), dt * 5);
    this.body.position.y += 0.95 * this.freeK;
    this.body.position.z = 0.8 * this.freeK; // Körpermitte über dem Standpunkt

    if (grounded && s.heightAt && !riding && this.slideK < 0.5) followSlope(this,s.heightAt,cs,amp,land);

    let recoil = 0;
    if (this.recoilT > 0) {
      this.recoilT -= dt;
      recoil = clamp01(this.recoilT / 0.11);
    }
    this.fireHoldT = Math.max(0, this.fireHoldT - dt);
    let swing = -1;
    if (this.swingT > 0) {
      this.swingT -= dt;
      swing = 1 - clamp01(this.swingT / SWING_TIME);
    }
    let equip = 0;
    if (this.equipT > 0) {
      this.equipT -= dt;
      equip = Math.sin(clamp01(this.equipT / 0.24) * Math.PI);
    }

    const lean = climbing ? 0.12 : grounded ? (0.09 * amp + 0.22 * fast + 0.16 * sprintK) * (mf >= -0.2 ? 1 : -0.5) : !s.gliding && vy < -2 ? 0.1 : 0;
    const swingEase = swing >= 0 ? swing * swing * (3 - 2 * swing) : 0;
    const twist = swing >= 0 ? this.swingDir * (0.55 - swingEase * 1.1) : sn * (0.15 + 0.12 * sprintK) * amp * (mf >= 0 ? 1 : -1);
    // geduckt leicht nach vorn, im Slide zurückgelehnt
    const posture = -0.24 * this.crouchK + 0.42 * this.slideK + 0.05 * this.rideK;
    this.torso.rotation.x = lerp(this.torso.rotation.x, -lean * (1 - this.slideK) - 0.19 * impulse - 0.28 * land + 0.2 * flinch + 0.045 * recoil - (swing >= 0 ? 0.18 : 0) + posture, dt * 10);
    // Mit Langwaffe im Anschlag dreht der Oberkörper die linke Schulter etwas vor (die Waffe bleibt auf der Ziellinie)
    const blade = (this.hold?.blade || 0) * this.supportK;
    // s.twist: sitzend im Fahrzeug dreht nur der Oberkörper zum Ziel (die Beine bleiben im Sitz)
    this.torso.rotation.y = lerp(this.torso.rotation.y - this.bladeY, twist + (s.twist || 0) + this.flinchDir * 0.22 * flinch, dt * 14) + blade;
    this.bladeY = blade;
    this.torso.rotation.z = lerp(this.torso.rotation.z, grounded ? -mr * 0.07 * amp : 0, dt * 8);
    this.torso.position.y = 0.99 + Math.sin(this.idleT * 1.9) * 0.005 * (1 - amp);
    // Kopf bleibt auf das Ziel gerichtet und gleicht die Oberkörperbewegung aus
    const portrait = s.lobby && s.speed===0;
    const look = portrait ? -0.49*Math.sin(this.root.rotation.y)+0.046*Math.sin(this.idleT*0.72) : amp < 0.1 && !armed ? Math.sin(this.idleT*0.45)*0.22 : this.turn*0.22;
    this.head.rotation.x = lerp(this.head.rotation.x, pitch * 0.55 + lean * 0.8 + 0.2 * land - 0.1 * flinch, dt * 10);
    this.head.rotation.y = lerp(this.head.rotation.y, -this.torso.rotation.y * 0.75 + look, dt * 6);
    const focus = clamp01(0.58*amp + 0.24*fast + 0.7*flinch + (armed ? 0.52 : 0));
    const breath = Math.sin(this.idleT*(1.9+amp*1.3));
    this.expression[0]=THREE.MathUtils.damp(this.expression[0],focus,10,dt);
    this.expression[1]=THREE.MathUtils.damp(this.expression[1],portrait ? 0.59+0.32*breath : 0.06,5,dt);
    this.expression[2]=THREE.MathUtils.damp(this.expression[2],0.1+0.6*flinch+amp*(0.36+0.29*breath),10,dt);
    this.gaze.value.set(0.006*Math.sin(this.idleT*1.33)+0.014*this.turn,0.002*breath+0.007*pitch);
    this.head.rotation.z=THREE.MathUtils.damp(this.head.rotation.z,(portrait?0.045:0.012)*Math.sin(this.idleT*0.93)-0.07*this.turn,5,dt);
    this.torso.scale.x=1+breath*0.009;
    this.torso.scale.z=1+breath*0.017;
    if (this.coatTail) {
      // Sitzend liegen die Mantelschöße nach hinten auf dem Sitz (sonst hingen sie durch den Wagenboden)
      this.coatTail.rotation.x = THREE.MathUtils.damp(this.coatTail.rotation.x, s.seated && this.rideK ? -1.35
        : -amp * 0.3 * Math.max(0,mf) - (grounded ? 0 : 0.35) + Math.sin(this.idleT*2.2)*0.02,6,dt);
      this.coatTail.rotation.z = THREE.MathUtils.damp(this.coatTail.rotation.z,
        0.16*this.turn - 0.19*mr*amp + 0.035*sn*amp,8,dt);
    }

    for (const fabric of this.cloth) {
      fabric.mesh.visible = !s.distant;
      if (s.distant) continue;
      fabric.update(dt,Math.min(14,speed),this.turn,mr*amp,s.gliding?1:clamp01(-vy/13));
    }
    // Haare schwingen nach hinten und pendeln nach
    for (const w of this.sway) {
      const target = Math.min(1.1, amp * w.amp * Math.max(0.2, mf) + (s.gliding ? w.amp * 0.9 : 0) + (!grounded && !s.gliding ? w.amp * (vy < 0 ? 0.8 : 0.2) : 0));
      // Gedämpfte Feder in kleinen Schritten, auch bei niedriger Bildrate stabil.
      let remaining = Math.min(dt, 0.1);
      while (remaining > 0) {
        const h = Math.min(remaining, 1 / 90);
        w.velocity += ((target - w.x) * 115 - 13 * w.velocity) * h;
        w.x += w.velocity * h;
        remaining -= h;
      }
      w.group.rotation.x = -w.x + Math.sin(this.idleT * 3.1 + w.amp * 7) * 0.035 * (1 + amp * 2) + land * 0.25;
      w.group.rotation.z = Math.sin(this.idleT * 2.3 + w.amp * 3) * 0.03 * (1 + amp * 2) + mr * amp * 0.25 - this.turn * w.amp * 0.4;
    }

    // ---------- Arme (Rz wirkt vor Rx; links negativ = nach außen; Ellbogen positiv = beugen) ----------
    const idleSway = Math.sin(this.idleT * 1.9) * 0.03;
    let shL;
    let shR;
    let elL;
    let elR;
    let aimHold = false;
    if (climbing) {
      // Klettern: Hände greifen abwechselnd nach oben (rutschend: beide oben)
      const c = Math.sin(this.climbPhase) * (1 - this.climbSlide);
      shL = { x: Math.PI - 0.55 + c * 0.45, z: -0.22 };
      shR = { x: Math.PI - 0.55 - c * 0.45, z: 0.22 };
      elL = 0.55 - c * 0.4;
      elR = 0.55 + c * 0.4;
    } else if (freefall) {
      // Freier Fall: Arme seitlich ausgebreitet, Ellbogen gebeugt (Hände auf Kopfhöhe), lenken neigt
      const steer = mr * 0.25;
      shL = { x: 0.75 + steer, z: -1.45 };
      shR = { x: 0.75 - steer, z: 1.45 };
      elL = 1.1;
      elR = 1.1;
    } else if (s.gliding) {
      shL = { x: Math.PI - 0.15, z: -0.35 };
      shR = { x: Math.PI - 0.15, z: 0.35 };
      elL = 0.1;
      elR = 0.1;
    } else if (riding && s.bars) {
      // Motorradlenker: Arme fast gestreckt nach vorn, Hände an den Griffen
      const B = globalThis.__barsPose || BARS_POSE;
      shL = { x: B[0], z: -B[1] };
      shR = { x: B[0], z: B[1] };
      elL = B[2];
      elR = B[2];
    } else if (riding) {
      // Zügel halten, Hände vor dem Körper
      shL = { x: 0.85 + Math.sin(this.idleT * 1.7) * 0.04, z: 0.25 };
      shR = { x: 0.85 + Math.sin(this.idleT * 1.7 + 0.5) * 0.04, z: -0.25 };
      elL = 1.0;
      elR = 1.0;
    } else if (sliding && !armed) {
      // Slide ohne Waffe: eine Hand stützt sich hinten am Boden ab, die andere balanciert
      shL = { x: -0.75, z: -0.55 };
      shR = { x: 0.9, z: 0.5 };
      elL = 0.15;
      elR = 0.6;
    } else if (swing >= 0) {
      // Nahkampf: weit ausholen, quer durchziehen (wechselt die Richtung)
      const d = this.swingDir;
      shR = { x: Math.PI / 2 + 0.75 - swingEase * 1.5, z: d * (0.95 - swingEase * 1.9) - 0.1 };
      elR = 0.35 - swingEase * 0.2;
      shL = { x: -0.35 + swingEase * 0.5, z: -0.35 };
      elL = 0.7;
    } else if (armed) {
      const carry = fast > 0.5 && this.fireHoldT <= 0 && grounded;
      if (carry) {
        // Sprint mit Waffe: Waffe in der rechten Hand schräg vor der Brust, freie Hand pumpt kräftig mit
        shR = { x: 0.62 + sn * 0.2, z: -0.3 };
        elR = 1.35 + cs * 0.1;
        shL = { x: 0.15 - sn * 0.95 * sprintK + (1 - sprintK) * 0.8, z: -0.16 };
        elL = 1.5 + cs * 0.2;
      } else {
        // Anschlag: Lauf bleibt auf der Ziellinie, leichtes Mitwippen beim Gehen; die linke Hand greift den Handschutz
        aimHold = true;
        const aimBob = cs * 0.025 * amp;
        shR = { x: Math.PI / 2 - 0.42 + pitch + lean + aimBob + 0.16 * recoil, z: -0.12 };
        elR = 0.42 + 0.1 * recoil;
        // Lage des Laufs merken; der Arm selbst rückt näher an den Körper, das Handgelenk hält den Lauf
        // auf dieser Linie (siehe unten), so erreicht die linke Hand den Handschutz
        _e1.set(shR.x, 0, shR.z);
        this.aimRef.setFromEuler(_e1).multiply(_q3.setFromEuler(_e1.set(elR, 0, 0)))
          .premultiply(_q3.setFromAxisAngle(_v1.set(0, 1, 0), -this.bladeY));
        const pose = this.hold?.pose;
        if (pose) {
          shR.x += pose[0];
          shR.z += pose[1];
          elR += pose[2];
        }
        shL = { x: Math.PI / 2 - 0.2 + pitch + lean + aimBob + 0.12 * recoil, z: 0.58 };
        elL = 0.1;
      }
    } else if (!grounded) {
      // Sprung/Fall: Arme zur Balance angehoben
      const up = vy > 0.8 ? 0.5 : 0.95;
      shL = { x: 0.25, z: -up };
      shR = { x: -0.15, z: up * 0.85 };
      elL = 0.55;
      elR = 0.5;
    } else if (sprintK > 0.3) {
      // Sprint ohne Waffe: Arme rechtwinklig gebeugt, schwingen weit gegengleich zu den Beinen
      shL = { x: 0.12 - sn * 1.0, z: -0.16 };
      shR = { x: 0.12 + sn * 1.0, z: 0.16 };
      elL = 1.45 + Math.max(0, -sn) * 0.35;
      elR = 1.45 + Math.max(0, sn) * 0.35;
    } else {
      const swingArm = (0.55 + fast * 0.3) * amp * (mf >= 0 ? 1 : -0.7);
      shL = { x: -sn * swingArm + idleSway - 0.12*(1-amp), z: -0.13 - 0.05 * amp };
      shR = { x: sn * swingArm - idleSway + (1 - amp) * 0.22, z: 0.1 + 0.05 * amp + (1 - amp) * 0.06 };
      elL = 0.33 + amp * 0.58 + Math.max(0, -sn) * 0.25 * amp;
      elR = 0.3 + amp * 0.62 + Math.max(0, sn) * 0.25 * amp;
    }
    // Nur in der Lobby: Headset richten oder die freie Hand am Gürtel ablegen.
    let wristTurn=0;
    if (portrait) {
      if (this.def.id==='aiko') {
        shL={x:1.77+idleSway,z:-0.72};
        elL=2.29;
        wristTurn=0.21;
      } else if (this.def.id==='ren' || this.def.id==='yuna') {
        shL={x:-0.38+idleSway,z:-0.31};
        elL=1.05;
        wristTurn=0.78;
      }
    }
    A[0].elbow.rotation.z=THREE.MathUtils.damp(A[0].elbow.rotation.z,wristTurn,12,dt);
    if (land > 0) {
      shL.z -= 0.25 * land;
      shR.z += 0.25 * land;
    }
    if (this.boltT !== 0) {
      this.boltT += dt / BOLT_TIME;
      if (this.boltT >= 1) this.boltT = 0;
      const B = boltPhase(Math.max(0, this.boltT));
      poseBolt(this.currentWeaponMesh()?.userData.bolt, B);
      // Waffe beim Durchladen etwas gesenkt
      if (armed) {
        shR.x -= 0.16 * B.tilt;
        shL.x -= 0.12 * B.tilt;
      }
    }
    // Nachladen: Waffe etwas gesenkt und gekippt, linke Hand folgt dem Magazin (solveSupport)
    if (this.reloadPlan) {
      this.reloadEl += dt;
      if (this.reloadEl >= this.reloadPlan.time) this.stopReload();
      else {
        const R = reloadPose(this.currentWeaponMesh(), this.reloadPlan, this.reloadEl, this.hold?.fore || _v1.set(0, 0, 0), this.reloadSt);
        if (armed) {
          shR.x -= 0.22 * R.tilt + 0.1 * R.pitch - 0.05 * R.kick;
          shL.x -= 0.18 * R.tilt;
        }
      }
    }
    if (equip > 0) {
      shR.x -= 0.85 * equip;
      elR += 0.4 * equip;
    }
    A[0].shoulder.rotation.x = lerp(A[0].shoulder.rotation.x, shL.x, dt * 16);
    A[0].shoulder.rotation.z = lerp(A[0].shoulder.rotation.z, shL.z, dt * 16);
    A[1].shoulder.rotation.x = lerp(A[1].shoulder.rotation.x, shR.x, dt * 20);
    A[1].shoulder.rotation.z = lerp(A[1].shoulder.rotation.z, shR.z, dt * 20);
    A[0].elbow.rotation.x = lerp(A[0].elbow.rotation.x, elL, dt * 14);
    A[1].elbow.rotation.x = lerp(A[1].elbow.rotation.x, elR, dt * 16);
    // Beim Klettern sind beide Hände an der Wand: Waffe weggesteckt
    this.weaponMount.visible = !s.gliding && !riding && this.climbK < 0.5;
    // Griffhände statt Fäusten, solange eine Schusswaffe sichtbar in der Hand liegt
    const gunShown = this.weaponMount.visible && !!this.hold;
    this.supportK = THREE.MathUtils.damp(this.supportK, aimHold && gunShown ? 1 : 0, 12, dt);
    if (aimHold || this.supportK > 0.01) {
      // Handgelenk: Waffe zeigt wie bei gestrecktem Arm, egal wie Schulter und Ellbogen gerade stehen
      _q1.copy(A[1].shoulder.quaternion).multiply(A[1].elbow.quaternion).invert().multiply(this.aimRef);
      this.wrist.quaternion.identity().slerp(_q1, this.supportK);
    } else this.wrist.quaternion.identity();
    if (gunShown && this.supportK > 0.01) {
      this.armFk = [A[0].shoulder.rotation.x, A[0].shoulder.rotation.z, A[0].elbow.rotation.x, A[0].elbow.rotation.z];
      this.solveSupport(this.supportK);
    }
    const leftGrip = gunShown && this.supportK > 0.5;
    A[1].hand.visible = !gunShown;
    A[0].hand.visible = !leftGrip;
    if (this.hold) {
      this.hold.right.visible = gunShown;
      this.hold.left.visible = leftGrip;
    }
    // Fahrer: Hände greifen Lenker bzw. Lenkrad (Lage kommt vom Fahrzeug und folgt dem Lenkeinschlag)
    const grips = riding && s.alive ? s.grips : null;
    this.gripK = THREE.MathUtils.damp(this.gripK ?? 0, grips ? 1 : 0, 10, dt);
    if (grips) this.lastGrips = grips;
    const gripping = this.gripK > 0.01 && this.lastGrips && riding;
    if (gripping) {
      this.gripFk = A.map((a) => [a.shoulder.rotation.x, a.shoulder.rotation.z, a.elbow.rotation.x, a.elbow.rotation.z]);
      this.solveGrips(this.lastGrips, this.gripK);
    }
    const wheelHand = gripping && this.gripK > 0.5;
    if (wheelHand || this.wheelHands) {
      const H = this.prepareWheelHands();
      for (let i = 0; i < 2; i++) {
        H[i].hand.visible = wheelHand;
        if (wheelHand) A[i].hand.visible = false;
      }
    }
    if (s.gliding) this.glider.userData.attach(A);
  }

  dispose() {
    this.faceMaterial.dispose();
    this.shadow.material.map.dispose();
    this.shadow.material.dispose();
    this.root.traverse((o) => {
      if (o.isLineSegments) {
        o.geometry.dispose();
        o.material.dispose();
      }
      if (o.isSprite) {
        o.material.map?.dispose();
        o.material.dispose();
      }
      if (o.isMesh && o.geometry && !o.userData.isOutline && o.geometry !== headGeoCache && o.geometry !== faceGeoCache) o.geometry.dispose();
    });
    this.root.removeFromParent();
  }
}

const SWING_TIME = 0.34;
const LAND_TIME = 0.3;

function lerp(a, b, t) {
  return a + (b - a) * Math.min(1, t);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
