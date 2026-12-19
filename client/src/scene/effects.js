// Einfache Effekte: Leuchtspuren, Mündungsfeuer, Funken, Kirschblüten, Zonenwand, Beute.
import * as THREE from 'three';
import { mergeStatic } from './merge.js';
import { mesh, toon, canvasTexture } from './toon.js';
import { HEX_GLSL } from './worldMesh.js';
import { createWeaponMesh, weaponModelEpoch } from './weapons.js';
import { createGrenadeMesh } from './grenades.js';
import { buildGearLoot } from './gear.js';
import { RARITY_COLORS, weaponStats } from '../../../shared/weapons.js';

const UP = new THREE.Vector3(0, 1, 0);

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.amount = 1; // Menge an Funken, Staub und Rauch (Grafik-Einstellung „Partikel & Rauch“)
    this.tracers = [];
    this.sparks = [];
    this.flashes = [];
    this.tracerGeo = new THREE.CylinderGeometry(0.03, 0.045, 1, 6, 1, true);
    this.tracerGeo.translate(0, 0.5, 0);
    this.sparkGeo = new THREE.OctahedronGeometry(0.08);
    const flashTex = canvasTexture(64, 64, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,240,1)');
      g.addColorStop(0.3, 'rgba(255,220,120,0.9)');
      g.addColorStop(1, 'rgba(255,150,60,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    });
    this.flashMat = new THREE.SpriteMaterial({ map: flashTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    // Gezackter Trefferstern (klassischer Anime-Einschlag)
    this.starTex = canvasTexture(128, 128, (ctx, w, h) => {
      ctx.translate(w / 2, h / 2);
      const star = (points, outer, inner, fill) => {
        ctx.beginPath();
        for (let i = 0; i < points * 2; i++) {
          const r = i % 2 ? inner : outer * (0.8 + ((i * 7) % 5) * 0.05);
          const a = (i / (points * 2)) * Math.PI * 2;
          ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
      };
      star(10, 62, 26, '#ffffff');
      star(10, 44, 18, '#fff3a0');
      star(8, 22, 10, '#ffffff');
    });
    this.stars = [];
    // Weiche Staubwölkchen (Landung, Sprint)
    this.puffTex = canvasTexture(64, 64, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,255,0.95)');
      g.addColorStop(0.55, 'rgba(255,255,255,0.75)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    });
    this.puffs = [];
    // Wiederverwendung: Leuchtspuren, Sterne, Staub und Funken behalten Mesh + Material,
    // statt bei jedem Schuss neue Materialien anzulegen (spart Speicher und Shader-Updates)
    this.pool = { tracer: [], flash: [], star: [], puff: [], spark: [], ball: [] };
    this.balls = []; // Feuerbälle (Explosionen)
    this.ballGeo = new THREE.IcosahedronGeometry(1, 2);
    this.petals = this.createPetals();
    scene.add(this.petals);
  }

  tracer(from, to, color = '#fff1a8') {
    const dir = new THREE.Vector3().subVectors(to, from);
    const len = dir.length();
    if (len < 0.05) return;
    const m = this.take('tracer', () => new THREE.Mesh(this.tracerGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending })));
    m.material.color.set(color);
    m.material.opacity = 0.9;
    m.position.copy(from);
    m.quaternion.setFromUnitVectors(UP, dir.normalize());
    m.scale.set(1, len, 1);
    this.scene.add(m);
    this.tracers.push({ m, t: 0.09 });
  }

  muzzle(pos) {
    const s = this.take('flash', () => new THREE.Sprite(this.flashMat));
    s.position.copy(pos);
    s.scale.setScalar(0.7);
    this.scene.add(s);
    this.flashes.push({ m: s, t: 0.05 });
    this.star(pos, '#ffe9a0', 0.55);
  }

  // Trefferstern, der kurz aufploppt
  star(pos, color = '#ffffff', size = 1.1) {
    const m = this.take('star', () => new THREE.Sprite(new THREE.SpriteMaterial({ map: this.starTex, transparent: true, depthWrite: false, depthTest: false })));
    m.material.color.set(color);
    m.material.rotation = Math.random() * Math.PI;
    m.material.opacity = 1;
    m.scale.setScalar(0.01);
    m.position.copy(pos);
    m.renderOrder = 8;
    this.scene.add(m);
    this.stars.push({ m, t: 0.2, size });
  }

  // Staubwölkchen am Boden, die sich ausbreiten und verblassen
  dust(pos, count = 6, color = '#f3ead6', spread = 1) {
    count = this.scaled(count);
    for (let i = 0; i < count; i++) {
      const m = this.take('puff', () => new THREE.Sprite(new THREE.SpriteMaterial({ map: this.puffTex, transparent: true, depthWrite: false })));
      m.material.color.set(color);
      m.material.opacity = 0.8;
      m.scale.setScalar(0.01);
      const a = Math.random() * Math.PI * 2;
      m.position.set(pos.x + Math.cos(a) * 0.15, pos.y + 0.12, pos.z + Math.sin(a) * 0.15);
      const v = new THREE.Vector3(Math.cos(a) * (0.8 + Math.random() * 1.4) * spread, 0.35 + Math.random() * 0.5, Math.sin(a) * (0.8 + Math.random() * 1.4) * spread);
      this.scene.add(m);
      this.puffs.push({ m, v, t: 0.55, life: 0.55, size: 0.35 + Math.random() * 0.3 });
    }
  }

  // Auffälliger Ausbruch (z. B. beim Ausscheiden): Stern, Funken und Blütenwirbel
  burst(pos, color = '#ffb3d1') {
    this.star(pos, '#ffffff', 2.2);
    this.impact(pos, color, 14);
    this.impact(pos, '#fff3a0', 8);
    this.dust(pos, 6, '#ffd9e8', 1.6);
  }

  // Aufsteigender Rauch (beschädigtes Fahrzeug, Explosion)
  smoke(pos, color = '#5a5560', size = 0.8, life = 1.2, rise = 1.6, spread = 0.4) {
    const m = this.take('puff', () => new THREE.Sprite(new THREE.SpriteMaterial({ map: this.puffTex, transparent: true, depthWrite: false })));
    m.material.color.set(color);
    m.material.opacity = 0.8;
    m.scale.setScalar(0.01);
    m.position.set(pos.x + (Math.random() - 0.5) * spread, pos.y, pos.z + (Math.random() - 0.5) * spread);
    const v = new THREE.Vector3((Math.random() - 0.5) * spread * 2, rise * (0.7 + Math.random() * 0.6), (Math.random() - 0.5) * spread * 2);
    this.scene.add(m);
    this.puffs.push({ m, v, t: life, life, size });
  }

  // Explosion (Fahrzeug, Rakete): Lichtblitz, Feuerbälle, Funken und eine dunkle Rauchwolke.
  // size skaliert alles (Rakete etwas kleiner als ein Fahrzeug)
  explosion(pos, size = 1) {
    const f = this.take('flash', () => new THREE.Sprite(this.flashMat));
    f.position.copy(pos);
    f.scale.setScalar(8 * size);
    this.scene.add(f);
    this.flashes.push({ m: f, t: 0.16 });
    this.star(pos, '#ffe27a', 4.6 * size);
    const colors = ['#ffe066', '#ffab2e', '#ff7a1f', '#ff4d24'];
    for (let i = 0; i < 5; i++) {
      const b = this.take('ball', () => new THREE.Mesh(this.ballGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false })));
      b.material.color.set(colors[i % colors.length]);
      b.material.opacity = 1;
      const a = Math.random() * Math.PI * 2;
      const r = i === 0 ? 0 : (0.8 + Math.random() * 0.8) * size;
      b.position.set(pos.x + Math.cos(a) * r, pos.y + (i === 0 ? 0 : Math.random() * 0.9), pos.z + Math.sin(a) * r);
      b.scale.setScalar(0.3);
      this.scene.add(b);
      const life = 0.45 + i * 0.07;
      this.balls.push({ m: b, t: life, life, size: (i === 0 ? 3.2 : 1.6 + Math.random() * 0.8) * size, rise: 1.5 + Math.random() });
    }
    this.impact(pos, '#ffb347', Math.round(18 * size));
    this.impact(pos, '#ff5e3a', Math.round(10 * size));
    for (let i = 0; i < this.scaled(Math.round(16 * size)); i++) this.smoke(pos, i % 3 ? '#2f2a35' : '#4a4550', 3.4 * size, 2.8, 3.2, 2.2 * size);
    this.dust(pos, 10, '#d9cbb0', 2.6 * size);
  }

  // Anzahl je nach Einstellung, mindestens ein Teilchen
  scaled(count) {
    return count > 0 ? Math.max(1, Math.round(count * this.amount)) : 0;
  }

  impact(pos, color = '#ffe08a', count = 6) {
    count = this.scaled(count);
    for (let i = 0; i < count; i++) {
      const m = this.take('spark', () => new THREE.Mesh(this.sparkGeo, new THREE.MeshBasicMaterial({ transparent: true })));
      m.material.color.set(color);
      m.material.opacity = 1;
      m.position.copy(pos);
      const v = new THREE.Vector3((Math.random() - 0.5) * 6, Math.random() * 5, (Math.random() - 0.5) * 6);
      this.scene.add(m);
      this.sparks.push({ m, v, t: 0.35 });
    }
  }

  createPetals() {
    const count = 220;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 80;
      pos[i * 3 + 1] = Math.random() * 30;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 80;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const tex = canvasTexture(32, 32, (ctx) => {
      ctx.fillStyle = '#ffc4de';
      ctx.beginPath();
      ctx.ellipse(16, 16, 12, 7, 0.6, 0, Math.PI * 2);
      ctx.fill();
    });
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.35, map: tex, transparent: true, depthWrite: false, alphaTest: 0.2 }));
    pts.frustumCulled = false;
    return pts;
  }

  take(kind, make) {
    return this.pool[kind].pop() || make();
  }

  // Effekt aus der Szene nehmen und für später aufheben (höchstens 96 je Art)
  give(kind, m) {
    m.removeFromParent();
    const list = this.pool[kind];
    if (list.length < 96) list.push(m);
    else if (m.material !== this.flashMat) m.material.dispose();
  }

  update(dt, cameraPos, time) {
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i];
      t.t -= dt;
      t.m.material.opacity = Math.max(0, t.t / 0.09);
      if (t.t <= 0) {
        this.give('tracer', t.m);
        this.tracers.splice(i, 1);
      }
    }
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.t -= dt;
      if (f.t <= 0) {
        this.give('flash', f.m);
        this.flashes.splice(i, 1);
      }
    }
    for (let i = this.stars.length - 1; i >= 0; i--) {
      const s = this.stars[i];
      s.t -= dt;
      const k = 1 - Math.max(0, s.t) / 0.2;
      s.m.scale.setScalar(s.size * (0.35 + Math.sin(Math.min(1, k * 1.6) * Math.PI * 0.5) * 0.9));
      s.m.material.opacity = k < 0.6 ? 1 : Math.max(0, 1 - (k - 0.6) / 0.4);
      if (s.t <= 0) {
        this.give('star', s.m);
        this.stars.splice(i, 1);
      }
    }
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.t -= dt;
      const k = 1 - Math.max(0, p.t) / p.life;
      p.v.multiplyScalar(Math.exp(-3.5 * dt));
      p.m.position.addScaledVector(p.v, dt);
      p.m.scale.setScalar(p.size * (0.6 + k * 1.8));
      p.m.material.opacity = 0.8 * (1 - k) ** 1.5;
      if (p.t <= 0) {
        this.give('puff', p.m);
        this.puffs.splice(i, 1);
      }
    }
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      b.t -= dt;
      const k = 1 - Math.max(0, b.t) / b.life;
      b.m.scale.setScalar(b.size * (0.25 + Math.sin(Math.min(1, k * 1.4) * Math.PI * 0.5) * 0.9));
      b.m.position.y += b.rise * dt;
      b.m.material.opacity = k < 0.5 ? 1 : Math.max(0, 1 - (k - 0.5) / 0.5);
      if (b.t <= 0) {
        this.give('ball', b.m);
        this.balls.splice(i, 1);
      }
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.t -= dt;
      s.v.y -= 15 * dt;
      s.m.position.addScaledVector(s.v, dt);
      s.m.material.opacity = Math.max(0, s.t / 0.35);
      if (s.t <= 0) {
        this.give('spark', s.m);
        this.sparks.splice(i, 1);
      }
    }
    // Kirschblüten treiben um die Kamera herum
    const p = this.petals.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i) + Math.sin(time * 0.7 + i) * dt * 0.8 + dt * 1.2;
      let y = p.getY(i) - dt * (0.8 + (i % 5) * 0.15);
      let z = p.getZ(i) + Math.cos(time * 0.5 + i * 1.3) * dt * 0.6;
      if (y < cameraPos.y - 8) y += 30;
      if (x - cameraPos.x > 40) x -= 80;
      if (x - cameraPos.x < -40) x += 80;
      if (z - cameraPos.z > 40) z -= 80;
      if (z - cameraPos.z < -40) z += 80;
      p.setXYZ(i, x, y, z);
    }
    p.needsUpdate = true;
  }

  clear() {
    const lists = { tracer: this.tracers, spark: this.sparks, flash: this.flashes, star: this.stars, puff: this.puffs, ball: this.balls };
    for (const [kind, list] of Object.entries(lists)) {
      for (const t of list) this.give(kind, t.m);
      list.length = 0;
    }
  }
}

// ---------- Zonenwand ----------
export function createZoneMesh() {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 }, uRadius: { value: 100 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform float uTime; uniform float uRadius; varying vec2 vUv;
      ${HEX_GLSL}
      void main(){
        // Energiebarriere: Wabenmuster, Farbverlauf von Pink (unten) nach Violett (oben)
        float hex = hexLine(vec2(vUv.x * uRadius * 2.1, vUv.y * 40.0 + uTime * 0.25));
        vec3 col = mix(vec3(1.0, 0.5, 0.86), vec3(0.58, 0.4, 1.0), smoothstep(0.0, 0.5, vUv.y));
        float pulse = 0.5 + 0.5 * sin(vUv.y * 24.0 - uTime * 2.2);
        float a = (0.07 + hex * 0.3 + pulse * 0.04) * smoothstep(0.55, 0.06, vUv.y);
        a += smoothstep(0.02, 0.0, vUv.y) * 0.7;
        gl_FragColor = vec4(mix(col, vec3(1.0), hex * 0.55), a);
      }`,
  });
  const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 120, 128, 1, true), mat);
  m.position.y = 40;
  m.renderOrder = 4;
  m.frustumCulled = false;
  return { wall: m, material: mat };
}

// ---------- Beute ----------
// Lichtsäulen und Bodenringe der Beute teilen sich Geometrie und Material je Farbe
const lootCache = new Map();
function lootShared(key, make) {
  let v = lootCache.get(key);
  if (!v) {
    v = make();
    v.userData.shared = true;
    lootCache.set(key, v);
  }
  return v;
}

// Modell je Beuteart (Waffe + Seltenheit, Munition …) einmal bauen und zusammenfassen, danach nur
// noch klonen: Beute erscheint laufend beim Herumlaufen, das soll kein Bild ausbremsen.
const lootModels = new Map();
function lootModel(item) {
  // Epoche: nach dem Nachladen der echten Waffenmodelle neu bauen
  const key = `${item.t}|${item.w ?? ''}|${item.r ?? 0}|${weaponModelEpoch()}`;
  let m = lootModels.get(key);
  if (m) return m;
  const holder = new THREE.Group();
  const color = buildLootContent(item, holder);
  mergeStatic(holder, { deep: true });
  holder.traverse((o) => { if (o.geometry) o.geometry.userData.shared = true; });
  m = { holder, color };
  lootModels.set(key, m);
  return m;
}

function buildLootContent(item, holder) {
  let color = '#ffffff';
  if (item.t === 'weapon') {
    const w = createWeaponMesh(item.w, item.r);
    w.scale.setScalar(1.6);
    w.rotation.y = Math.PI / 2;
    holder.add(w);
    color = RARITY_COLORS[weaponStats(item.w, item.r).rarity];
  } else if (item.t === 'ammo') {
    holder.add(mesh(new THREE.BoxGeometry(0.45, 0.3, 0.32), '#e8b23a'));
    const band = mesh(new THREE.BoxGeometry(0.47, 0.08, 0.34), '#5b3d16', { outline: false });
    holder.add(band);
    color = '#ffd166';
  } else if (item.t === 'frag' || item.t === 'smoke') {
    // Zwei Granaten nebeneinander
    for (const dx of [-0.12, 0.12]) {
      const g = createGrenadeMesh(item.t);
      g.scale.setScalar(2.2);
      g.position.x = dx;
      holder.add(g);
    }
    color = item.t === 'frag' ? '#ff7a4d' : '#d5dde6';
  } else {
    // Westen, Helme und Heil-Items (1.42.0)
    color = buildGearLoot(item, holder) || color;
  }
  return color;
}

export function createLootMesh(item) {
  const g = new THREE.Group();
  const model = lootModel(item);
  const color = model.color;
  // Die Beute dreht sich nur als Ganzes (Teile sind in lootModel zusammengefasst)
  const holder = model.holder.clone();
  g.add(holder);
  holder.position.y = 0.7;
  const tall = item.t === 'weapon';
  const beam = new THREE.Mesh(
    lootShared(`beamGeo:${tall}`, () => new THREE.CylinderGeometry(0.28, 0.28, tall ? 5 : 2.2, 10, 1, true)),
    lootShared(`beam:${color}`, () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })),
  );
  beam.position.y = tall ? 2.5 : 1.1;
  g.add(beam);
  const ring = new THREE.Mesh(
    lootShared('ringGeo', () => new THREE.RingGeometry(0.4, 0.55, 24)),
    lootShared(`ring:${color}`, () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false })),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.06;
  g.add(ring);
  g.position.set(item.x, item.y, item.z);
  g.userData = { holder, phase: Math.random() * 6 };
  return g;
}

export function disposeObject(obj) {
  obj.traverse((o) => {
    if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
    if (o.material?.userData.ownMap) o.material.map.dispose();
    if (o.isInstancedMesh) o.dispose();
    if (o.material?.userData.transient || o.material?.isShaderMaterial) o.material.dispose();
    if (o.material && !o.material.userData?.shared) {
      // Toon-Materialien werden zwischengespeichert und wiederverwendet; nur Einweg-Materialien freigeben
      if (o.material.isMeshBasicMaterial && o.material.transparent) o.material.dispose();
    }
  });
  obj.removeFromParent();
}

export { toon };
