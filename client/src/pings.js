// Markierungen (Pings) im Team: Gegner, Beute, Fahrzeuge oder einen Ort mit einer Taste markieren.
// Die Markierung erscheint im Bild (mit Entfernung, am Rand, wenn sie außerhalb liegt), auf der
// Minikarte und auf der großen Karte. Im Solo sieht man nur die eigenen.
import * as THREE from 'three';
import { raycastWorld } from '../../shared/world.js';
import { rayVehicle, vehicleStats } from '../../shared/vehicles.js';
import { weaponLabel, RARITY_COLORS } from '../../shared/weapons.js';
import { PING_KINDS, PING_RANGE, PING_SECONDS } from '../../shared/social.js';

export const PING_COLORS = { enemy: '#e0483e', vehicle: '#5fc8ff' };
const MAX_PINGS = 12;
const LOOT_NAMES = { ammo: 'Ammo', medkit: 'Medkit', armor: 'Shield', frag: 'Frag grenade', smoke: 'Smoke grenade' };
const ICONS = {
  go: '<path d="M12 2C7 2 4 6 4 10c0 6 8 12 8 12s8-6 8-12c0-4-3-8-8-8Zm0 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z"/>',
  enemy: '<path d="M12 2 22 20H2ZM11 9h2v6h-2Zm0 7.5h2v2h-2Z"/>',
  loot: '<path d="M3 8h18v12H3ZM2 5h20v3H2Zm8 6h4v3h-4Z"/>',
  vehicle: '<path d="M5 11 7 6h10l2 5h2v6h-2a2 2 0 0 1-4 0H9a2 2 0 0 1-4 0H3v-6Zm3 0h8l-1-3H9Z"/>',
};

// Bezeichnung einer Beute (wie im Aufheben-Hinweis)
export function lootName(it) {
  if (!it) return 'Loot';
  if (it.t === 'weapon') return weaponLabel(it.w, it.r);
  return LOOT_NAMES[it.t] || 'Loot';
}

// Abstand eines Punkts c vom Strahl o + d·s (d normiert): { along, off }
export function rayOffset(o, d, c) {
  const vx = c.x - o.x;
  const vy = c.y - o.y;
  const vz = c.z - o.z;
  const along = vx * d.x + vy * d.y + vz * d.z;
  const ox = vx - d.x * along;
  const oy = vy - d.y * along;
  const oz = vz - d.z * along;
  return { along, off: Math.hypot(ox, oy, oz) };
}

/**
 * Was liegt unter dem Fadenkreuz? Reihenfolge: Gegner vor Beute vor Fahrzeug vor Ort. Alles muss vor der
 * nächsten Wand liegen. ctx = { world, origin, dir, players, myId, mates, loot, vehicles }.
 * Liefert { k, t, x, y, z } oder null (nichts in Reichweite).
 */
export function pickPingTarget(ctx) {
  const { world, origin: o, dir: d } = ctx;
  let wall = raycastWorld(world, o.x, o.y, o.z, d.x, d.y, d.z, PING_RANGE);
  let vehicle = null;
  for (const v of ctx.vehicles?.values() ?? []) {
    if (!v.inView || v.dead) continue;
    const t = rayVehicle({ type: v.type, x: v.pos.x, y: v.pos.y, z: v.pos.z, h: v.h }, o.x, o.y, o.z, d.x, d.y, d.z);
    if (t < wall && (!vehicle || t < vehicle.t)) vehicle = { v, t };
  }
  const limit = vehicle ? vehicle.t : wall;
  const c = new THREE.Vector3();
  // Gegner: großzügiger Fangbereich, der mit der Entfernung wächst
  let best = null;
  for (const p of ctx.players?.values() ?? []) {
    if (p.id === ctx.myId || ctx.mates?.has(p.id) || !p.alive || !p.inView) continue;
    c.set(p.pos.x, p.pos.y + 0.9, p.pos.z);
    const { along, off } = rayOffset(o, d, c);
    if (along <= 0.5 || along > Math.min(PING_RANGE, limit + 1.2)) continue;
    const tol = 0.9 + along * 0.02;
    if (off < tol && (!best || off / tol < best.score)) best = { score: off / tol, p };
  }
  if (best) return { k: 'enemy', t: best.p.id, x: best.p.pos.x, y: best.p.pos.y + 1, z: best.p.pos.z };
  // Beute: nur auf kurze Entfernung (Gegenstände sind klein)
  let item = null;
  for (const l of ctx.loot?.values() ?? []) {
    const it = l.data;
    c.set(it.x, it.y + 0.35, it.z);
    const { along, off } = rayOffset(o, d, c);
    if (along <= 0.3 || along > Math.min(120, limit + 1.5)) continue;
    const tol = 0.6 + along * 0.018;
    if (off < tol && (!item || off / tol < item.score)) item = { score: off / tol, it };
  }
  if (item) return { k: 'loot', t: item.it.i, x: item.it.x, y: item.it.y + 0.35, z: item.it.z };
  if (vehicle) return { k: 'vehicle', t: vehicle.v.id, x: vehicle.v.pos.x, y: vehicle.v.pos.y + 1, z: vehicle.v.pos.z };
  if (wall === Infinity) return null;
  // Ort: etwas vor der Wand, damit die Markierung nicht in ihr steckt
  wall = Math.max(0, wall - 0.15);
  return { k: 'go', t: 0, x: o.x + d.x * wall, y: o.y + d.y * wall, z: o.z + d.z * wall };
}

export class Pings {
  constructor(layer) {
    this.layer = layer; // DOM-Ebene im HUD
    this.list = [];
    this.v = new THREE.Vector3();
    this.nextLocal = -1;
  }

  clear() {
    for (const p of this.list) p.el.remove();
    this.list = [];
  }

  /**
   * Markierung hinzufügen. m = { m (Nummer), k, by, t, x, y, z }, info = { name (wer), color, label }.
   * Liefert die Markierung oder null.
   */
  add(m, info, now = performance.now()) {
    if (!PING_KINDS.includes(m.k)) return null;
    // Ein Ort je Person; dasselbe Ziel erneut markiert = nur auffrischen
    const same = this.list.find((p) => p.by === m.by && (m.k === 'go' ? p.k === 'go' : p.k === m.k && p.t === m.t));
    if (same) this.remove(same);
    while (this.list.length >= MAX_PINGS) this.remove(this.list[0]);
    const el = document.createElement('div');
    el.className = `ping k-${m.k}`;
    el.style.setProperty('--pc', info.color);
    el.innerHTML = `<b class="ping-label"></b><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[m.k]}</svg><span class="ping-dist"></span>`;
    el.querySelector('.ping-label').textContent = info.label;
    this.layer.append(el);
    const ping = {
      ...m, el, color: info.color, label: info.label, name: info.name,
      pos: new THREE.Vector3(m.x, m.y, m.z), until: now + PING_SECONDS[m.k] * 1000, born: now, dist: -1,
    };
    this.list.push(ping);
    return ping;
  }

  remove(p) {
    p.el.remove();
    this.list = this.list.filter((q) => q !== p);
  }

  // Punkte für Minikarte und große Karte
  markers() {
    return this.list.map((p) => ({ x: p.pos.x, z: p.pos.z, color: p.color, r: 4.5, pin: true }));
  }

  /**
   * Jedes Bild: abgelaufene entfernen, aufgehobene Beute vergessen, Position und Entfernung setzen.
   * from = eigene Position (für die Entfernung), loot = Beute der Partie (Map nach ID).
   */
  update(camera, from, loot, now = performance.now()) {
    const w = this.layer.clientWidth || window.innerWidth;
    const h = this.layer.clientHeight || window.innerHeight;
    const margin = 36;
    for (const p of [...this.list]) {
      if (now >= p.until || (p.k === 'loot' && loot && !loot.has(p.t))) {
        this.remove(p);
        continue;
      }
      const v = this.v.copy(p.pos).applyMatrix4(camera.matrixWorldInverse);
      const cx = v.x;
      const behind = v.z > -0.1;
      let x = 0;
      let y = 0;
      if (!behind) {
        v.applyMatrix4(camera.projectionMatrix);
        x = (v.x * 0.5 + 0.5) * w;
        y = (-v.y * 0.5 + 0.5) * h;
      }
      const edge = behind || x < margin || x > w - margin || y < margin || y > h - margin;
      if (edge) {
        // Außerhalb: am Bildrand in Richtung der Markierung (hinter einem: am linken oder rechten Rand)
        let dx = behind ? Math.sign(cx) || 1 : x - w / 2;
        let dy = behind ? -0.15 : y - h / 2;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const k = Math.min((w / 2 - margin) / Math.max(1e-3, Math.abs(dx)), (h / 2 - margin) / Math.max(1e-3, Math.abs(dy)));
        x = w / 2 + dx * k;
        y = h / 2 + dy * k;
      }
      p.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      p.el.classList.toggle('edge', edge);
      // Kurz vor dem Ablaufen verblassen
      p.el.classList.toggle('fading', p.until - now < 1500);
      const dist = from ? Math.round(Math.hypot(p.pos.x - from.x, p.pos.y - from.y, p.pos.z - from.z)) : -1;
      if (dist !== p.dist) {
        p.dist = dist;
        p.el.querySelector('.ping-dist').textContent = dist >= 0 ? `${dist} m` : '';
      }
    }
  }
}

// Farbe und Text einer Markierung (Beute in der Farbe ihrer Seltenheit)
export function pingInfo(m, { loot, vehicles, color }) {
  if (m.k === 'enemy') return { color: PING_COLORS.enemy, label: 'Enemy' };
  if (m.k === 'vehicle') {
    const v = vehicles?.get(m.t);
    return { color: PING_COLORS.vehicle, label: v ? vehicleStats(v.type).name : 'Vehicle' };
  }
  if (m.k === 'loot') {
    const it = loot?.get(m.t)?.data;
    return { color: it?.t === 'weapon' ? RARITY_COLORS[it.r] || color : color, label: lootName(it) };
  }
  return { color, label: 'Go here' };
}
