import { addDistrict } from './districts.js';
import { getMap } from './maps.js';
import { buildCity, cityHeight, STREET_LINES, streetWidth, RIVER, riverZ, RAIL, PARK } from './city.js';
import { BREAKABLE } from './gear.js';
// Prozedurale Arena, Kollision, Bewegung und Strahltests.
// Diese Datei wird unverändert von Server (maßgebliche Simulation) und Client
// (Vorhersage, Kamera, Darstellung) verwendet.

import { mulberry32, randRange, randInt, pick } from './rng.js';
import {
  ARENA_HALF, PLAYER_RADIUS, PLAYER_HEIGHT, STEP_HEIGHT, KEY, WATER_LEVEL,
  WALK_SPEED, SPRINT_SPEED, AIR_ACCELERATION, JUMP_SPEED, CLIMB_SPEED, GRAVITY, GLIDE_FALL_SPEED, GLIDE_SPEED,
  FREEFALL_SPEED, FREEFALL_DIVE_SPEED, FREEFALL_MOVE_SPEED, CHUTE_AUTO_HEIGHT, CHUTE_BRAKE,
  EYE_HEIGHT, SHOULDER_OFFSET, CROUCH_HEIGHT, CROUCH_EYE_HEIGHT, CROUCH_SPEED, SLIDE_MIN_SPEED,
  SLIDE_BOOST_SPEED, SLIDE_FRICTION, SLIDE_SLOPE_GRAVITY, SLIDE_END_SPEED, SLIDE_MAX_TIME, SLIDE_COOLDOWN, SLIDE_STEER,
  AIR_JUMPS, AIR_JUMP_SPEED, CLIMB_MAX_HEIGHT, CLIMB_SLIDE_SPEED, CHUTE_MIN_HEIGHT, FALL_SAFE_HEIGHT, FALL_DAMAGE_PER_M, DOWN_SPEED, DOWN_HEIGHT, DOWN_EYE_HEIGHT,
} from './constants.js';

const CELL = 16;
const GRID_OFFSET = 256;
const MAX_TERRAIN = 32; // höchster Geländepunkt (Wellen + Hügel + Kuppen) für Strahltests

const WALL_COLORS = ['#fff4e0', '#f6e7d8', '#e8f1f2', '#fdebd3'];
const ROOF_COLORS = ['#d94f5c', '#3a7ca5', '#5c946e', '#8a5cc2', '#e07a3f'];

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

const TOWER_DECK = 6.2; // Höhe der Turmplattform über dem Boden
// Mengen je Objektart, Dorfringe, Hotspots und Hügel stehen je Karte in shared/maps.js (valley).

// Hilfsfunktionen zum Platzieren: Belegung (Kreise), trockener Boden, Kollider + Dekoration
export function createPlacer(world) {
  const occupied = [];
  const half = world.half;
  const isFree = (x, z, r) => {
    if (Math.abs(x) > half - r - 3 || Math.abs(z) > half - r - 3) return false;
    for (const o of occupied) {
      const dx = x - o.x;
      const dz = z - o.z;
      const min = r + o.r;
      if (dx * dx + dz * dz < min * min) return false;
    }
    return true;
  };
  const occupy = (x, z, r) => occupied.push({ x, z, r });
  // Nichts in Teiche bauen
  const isDry = (x, z, r = 0) => Math.min(
    world.heightAt(x, z), world.heightAt(x - r, z - r), world.heightAt(x + r, z - r),
    world.heightAt(x - r, z + r), world.heightAt(x + r, z + r),
  ) > WATER_LEVEL + 0.25;
  const minHeightAround = (x, z, hx, hz) => Math.min(
    world.heightAt(x, z),
    world.heightAt(x - hx, z - hz), world.heightAt(x + hx, z - hz),
    world.heightAt(x - hx, z + hz), world.heightAt(x + hx, z + hz),
  );
  const addBox = (x, z, hx, hz, h, extra) => {
    const y0 = minHeightAround(x, z, hx, hz) - 0.35;
    const c = { t: 'b', x, z, hx, hz, h: h + 0.35, y0 };
    world.colliders.push(c);
    if (extra) world.decor.push({ ...extra, x, z, hx, hz, h: c.h, y0 });
    return c;
  };
  const addCyl = (x, z, r, h, extra) => {
    const y0 = minHeightAround(x, z, r * 0.7, r * 0.7) - 0.3;
    const c = { t: 'c', x, z, r, h: h + 0.3, y0 };
    world.colliders.push(c);
    if (extra) world.decor.push({ ...extra, x, z, r, h: c.h, y0 });
    return c;
  };
  return { world, isFree, occupy, isDry, addBox, addCyl };
}

// count Objekte mit je bis zu attempts Versuchen platzieren; place() liefert true bei Erfolg
export function scatter(count, attempts, place) {
  for (let i = 0; i < count; i++) {
    for (let attempt = 0; attempt < attempts; attempt++) if (place()) break;
  }
}

// Zentraler Platz mit Tor (Torii-ähnlicher Bogen, frei gestaltet) und Laternen
function placePlaza({ world, occupy, addCyl }) {
  const y0 = world.heightAt(0, 0);
  world.decor.push({ type: 'gate', x: 0, z: 0, y0: y0 - 0.3 });
  addCyl(-3.4, 0, 0.45, 6.5);
  addCyl(3.4, 0, 0.45, 6.5);
  occupy(0, 0, 7);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const lx = Math.cos(a) * 11;
    const lz = Math.sin(a) * 11;
    addCyl(lx, lz, 0.4, 1.6, { type: 'lantern' });
    occupy(lx, lz, 1.2);
  }
  world.lootSpots.push({ x: 0, z: 5, kind: 'center' }, { x: 0, z: -5, kind: 'center' }, { x: 7, z: 7, kind: 'center' });
}

// Dörfer mit 3–5 Häusern auf vier Ringen um die Mitte, jeweils mit Brunnen
function placeVillages({ world, isFree, occupy, isDry, addBox, addCyl }, rand) {
  const cfg = world.map.valley;
  const edge = world.half - 45;
  const baseAngle = rand() * Math.PI * 2;
  const sites = [];
  cfg.villageCounts.forEach((n, ring) => {
    const offset = baseAngle + ring * 0.9;
    for (let i = 0; i < n; i++) sites.push({ ring, ang: offset + (i / n) * Math.PI * 2 + randRange(rand, -0.6, 0.6) / n * Math.PI });
  });
  for (const { ring, ang } of sites) {
    const toEdge = edge / Math.max(Math.abs(Math.cos(ang)), Math.abs(Math.sin(ang)));
    const dist = cfg.villageRings[ring] * toEdge + randRange(rand, -17, 17);
    const vx = Math.cos(ang) * dist;
    const vz = Math.sin(ang) * dist;
    // Brunnen auf dem Dorfplatz (zuerst, die Häuser gruppieren sich darum)
    if (isFree(vx, vz, 2.6) && isDry(vx, vz, 1.4)) {
      occupy(vx, vz, 4.5);
      addCyl(vx, vz, 1.0, 1.0, { type: 'well', rot: rand() * Math.PI });
      world.lootSpots.push({ x: vx + 1.9, z: vz, kind: 'well' });
    }
    scatter(randInt(rand, 3, 5), 25, () => {
      const hx = randRange(rand, 3, 5);
      const hz = randRange(rand, 3, 4.5);
      const x = vx + randRange(rand, -18, 18);
      const z = vz + randRange(rand, -18, 18);
      const r = Math.hypot(hx, hz) + 2.5;
      if (!isFree(x, z, r) || !isDry(x, z, Math.max(hx, hz) + 1)) return false;
      occupy(x, z, r);
      const height = randRange(rand, 4.5, 6.5);
      addBox(x, z, hx, hz, height, {
        type: 'house',
        wall: pick(rand, WALL_COLORS),
        roof: pick(rand, ROOF_COLORS),
        door: randInt(rand, 0, 3),
      });
      world.lootSpots.push({ x: x + hx + 1.6, z, kind: 'house' });
      world.lootSpots.push({ x: x - hx - 1.6, z: z + randRange(rand, -hz, hz) * 0.6, kind: 'house' });
      if (rand() < 0.6) world.lootSpots.push({ x, z: z + hz + 1.6, kind: 'house' });
      return true;
    });
  }
}

// Wahrzeichen: Wachtürme (Plattform zum Landen), Schreine und Heukarren
function placeLandmarks({ world, isFree, occupy, isDry, addBox, addCyl }, rand) {
  const cfg = world.map.valley;
  const H = world.half;
  scatter(cfg.towers, 30, () => {
    const x = randRange(rand, -H + 30, H - 30);
    const z = randRange(rand, -H + 30, H - 30);
    if (Math.hypot(x, z) < 60 || !isFree(x, z, 5) || !isDry(x, z, 3)) return false;
    occupy(x, z, 5);
    const base = Math.min(world.heightAt(x - 2, z - 2), world.heightAt(x + 2, z - 2), world.heightAt(x - 2, z + 2), world.heightAt(x + 2, z + 2));
    // Turmbeine sind kletterbar bis zur Plattform
    for (const [px, pz] of [[-1.8, -1.8], [1.8, -1.8], [-1.8, 1.8], [1.8, 1.8]]) addCyl(x + px, z + pz, 0.22, TOWER_DECK + 2.6).climbTop = base + TOWER_DECK + 0.3;
    // Plattform: man kann im Gleitflug darauf landen (Aussichtspunkt), darunter liegt Beute
    world.colliders.push({ t: 'b', x, z, hx: 2.3, hz: 2.3, h: 0.3, y0: base + TOWER_DECK, type: 'roof' });
    world.decor.push({ type: 'tower', x, z, y0: base, deck: TOWER_DECK, rot: rand() < 0.5 ? 0 : Math.PI / 2 });
    world.lootSpots.push({ x, z, kind: 'tower' });
    return true;
  });
  scatter(cfg.shrines, 25, () => {
    const x = randRange(rand, -H + 15, H - 15);
    const z = randRange(rand, -H + 15, H - 15);
    if (!isFree(x, z, 3.2) || !isDry(x, z, 1.5)) return false;
    occupy(x, z, 3.2);
    const alongX = rand() < 0.5;
    addBox(x, z, alongX ? 0.9 : 0.7, alongX ? 0.7 : 0.9, 1.7, { type: 'shrine', facing: alongX ? 1 : 0 });
    world.lootSpots.push(alongX ? { x, z: z + 1.9, kind: 'shrine' } : { x: x + 1.9, z, kind: 'shrine' });
    return true;
  });
  scatter(cfg.carts, 20, () => {
    const x = randRange(rand, -H + 10, H - 10);
    const z = randRange(rand, -H + 10, H - 10);
    if (!isFree(x, z, 3) || !isDry(x, z, 1.5)) return false;
    occupy(x, z, 3);
    const alongX = rand() < 0.5;
    addBox(x, z, alongX ? 1.3 : 0.8, alongX ? 0.8 : 1.3, 1.25, { type: 'cart', alongX });
    return true;
  });
}

// Deckung und Natur: Kistenstapel, Steinmauern, Felsen, Bäume
function placeCoverAndNature({ world, isFree, occupy, isDry, addBox, addCyl }, rand) {
  const cfg = world.map.valley;
  const H = world.half;
  // Kistenstapel (überspringbar, Deckung)
  scatter(cfg.crates, 20, () => {
    const x = randRange(rand, -H + 10, H - 10);
    const z = randRange(rand, -H + 10, H - 10);
    if (!isFree(x, z, 3.5) || !isDry(x, z, 2)) return false;
    occupy(x, z, 3.5);
    const count = randInt(rand, 1, 4);
    for (let k = 0; k < count; k++) {
      const cx = x + (k % 2) * 1.45 - 0.7;
      const cz = z + Math.floor(k / 2) * 1.45 - 0.7;
      addBox(cx, cz, 0.65, 0.65, 1.3, { type: 'crate' });
    }
    world.lootSpots.push({ x: x + 2.4, z: z + 0.5, kind: 'crate' });
    return true;
  });
  // Niedrige Steinmauern
  scatter(cfg.walls, 20, () => {
    const x = randRange(rand, -H + 12, H - 12);
    const z = randRange(rand, -H + 12, H - 12);
    const len = randRange(rand, 3, 6);
    if (!isFree(x, z, len + 1) || !isDry(x, z, len)) return false;
    occupy(x, z, len + 1);
    const alongX = rand() < 0.5;
    addBox(x, z, alongX ? len : 0.45, alongX ? 0.45 : len, 1.15, { type: 'wall' });
    return true;
  });
  // Felsen
  scatter(cfg.rocks, 20, () => {
    const x = randRange(rand, -H + 6, H - 6);
    const z = randRange(rand, -H + 6, H - 6);
    const r = randRange(rand, 1.0, 2.6);
    if (!isFree(x, z, r + 1)) return false;
    occupy(x, z, r + 1);
    addCyl(x, z, r, randRange(rand, 1.6, 3.4), { type: 'rock', rot: rand() * Math.PI });
    return true;
  });
  // Bäume (Kirschblüte und Kiefer)
  scatter(cfg.trees, 15, () => {
    const x = randRange(rand, -H + 4, H - 4);
    const z = randRange(rand, -H + 4, H - 4);
    if (!isFree(x, z, 2.2) || !isDry(x, z, 0.5)) return false;
    occupy(x, z, 2.2);
    addCyl(x, z, 0.45, 7, {
      type: 'tree',
      kind: rand() < 0.55 ? 'cherry' : 'pine',
      scale: randRange(rand, 0.85, 1.25),
      rot: rand() * Math.PI * 2,
    });
    return true;
  });
}

// Beutepunkte im offenen Gelände und Blumen/Grasbüschel ohne Kollision
function placeOpenLootAndFlowers(world, rand) {
  const cfg = world.map.valley;
  const H = world.half;
  for (let i = 0; i < cfg.openLoot; i++) {
    const x = randRange(rand, -H + 8, H - 8);
    const z = randRange(rand, -H + 8, H - 8);
    world.lootSpots.push({ x, z, kind: 'open' });
  }
  for (let i = 0; i < cfg.flowers; i++) {
    const x = randRange(rand, -H + 2, H - 2);
    const z = randRange(rand, -H + 2, H - 2);
    world.decor.push({ type: 'flower', x, z, y0: 0, color: rand() < 0.5 ? 0 : rand() < 0.5 ? 1 : 2, rot: rand() * 6.28 });
  }
  for (const d of world.decor) if (d.type === 'flower') d.y0 = world.heightAt(d.x, d.z);
}

// Kleine Haine an Platz und Gebäuden. Separater Zufallsgenerator lässt
// die bestehenden Grundrisse und Beutepunkte eines Seeds unverändert.
function placeGroves({ world, isFree, occupy, isDry, addCyl }) {
  const grove = mulberry32(world.seed ^ 58431);
  const sapling = (x,z,scale) => {
    if (!isFree(x,z,2.1) || !isDry(x,z,0.6)) return;
    if (world.lootSpots.some(p=>Math.hypot(p.x-x,p.z-z)<1.6)) return;
    occupy(x,z,2.1);
    addCyl(x,z,0.45,7,{type:'tree',kind:'cherry',scale,rot:grove()*Math.PI*2});
  };
  for (const sign of [-1,1]) {
    for (const z of [-11,-4,4,11]) sapling(sign*(Math.abs(z)>6?11:14),z,1.05+grove()*0.38);
    for (const site of world.districts)
      for (const side of [-1,1]) sapling(site.x+sign*13,site.z+side*21,1.1+grove()*0.22);
  }
  for(const d of world.decor.filter(d=>d.type==='house')) {
    const a=grove()*Math.PI*2;
    sapling(d.x+Math.cos(a)*10,d.z+Math.sin(a)*10,0.77+grove()*0.46);
  }
}

const EMPTY = [];

// Kuppen: nicht im Zentrum, nicht an den großen Gebäuden; Hotspot-Burgen bekommen eine eigene Kuppe
function createHills(world, sites) {
  const rand = mulberry32(world.seed ^ 0x4111);
  const hills = [];
  const clear = (x, z, r) => Math.hypot(x, z) > r + 45
    && world.districts.every((d) => Math.hypot(x - d.x, z - d.z) > r + 45)
    && sites.every((s) => s.kind === 'fort' || Math.hypot(x - s.x, z - s.z) > r + 30)
    && hills.every((h) => Math.hypot(x - h.x, z - h.z) > r + h.r * 0.6);
  for (const s of sites) if (s.kind === 'fort') hills.push({ x: s.x, z: s.z, r: 46, h: 8, top: 0.48 });
  const H = world.half;
  for (let i = 0, tries = 0; i < world.map.valley.hills && tries < 400; tries++) {
    const r = randRange(rand, 22, 42);
    const x = randRange(rand, -H + r, H - r);
    const z = randRange(rand, -H + r, H - r);
    if (!clear(x, z, r)) continue;
    hills.push({ x, z, r, h: randRange(rand, 5, Math.min(12, r * 0.3)), top: randRange(rand, 0.2, 0.4) });
    i++;
  }
  return hills;
}

// Lage der Hotspots: auf einem Ring zwischen den großen Gebäuden verteilt
function hotspotSites(world) {
  const rand = mulberry32(world.seed ^ 0x51a7);
  const sites = [];
  const start = rand() * Math.PI * 2;
  const H = world.half;
  const k = H / 450;
  const types = world.map.valley.hotspots;
  types.forEach((t, i) => {
    for (let tries = 0; tries < 40; tries++) {
      const a = start + (i / types.length) * Math.PI * 2 + randRange(rand, -0.25, 0.25);
      const d = randRange(rand, 150 * k, 340 * k);
      const x = clamp(Math.cos(a) * d, -H + 50, H - 50);
      const z = clamp(Math.sin(a) * d, -H + 50, H - 50);
      if (world.districts.some((s) => Math.hypot(x - s.x, z - s.z) < Math.max(45, 85 * k))) continue;
      if (sites.some((s) => Math.hypot(x - s.x, z - s.z) < Math.max(55, 110 * k))) continue;
      sites.push({ ...t, x, z });
      break;
    }
  });
  return sites;
}

// Hotspot bauen: Burgruine (Mauerring mit Toren und Bergfried), Markt (Stände), Steinbruch (Felsen, Karren),
// Lager (Sandsack-Ring, Heuballen, Zelte). Alles mit Deckung und dichter, besserer Beute.
function placeHotspot(placer, site, rand) {
  const { world, occupy, addBox, addCyl } = placer;
  const { x, z } = site;
  const loot = (dx, dz, kind = 'center') => world.lootSpots.push({ x: x + dx, z: z + dz, kind });
  const rot = rand() < 0.5;
  const P = (u, v) => (rot ? [v, u] : [u, v]);
  const box = (u, v, hu, hv, h, extra) => {
    const [px, pz] = P(u, v);
    const [hx, hz] = rot ? [hv, hu] : [hu, hv];
    return addBox(x + px, z + pz, hx, hz, h, extra);
  };
  if (site.kind === 'fort') {
    occupy(x, z, 26);
    // Mauerring 26 × 26 m mit einem Tor je Seite, Zinnen als niedrige Brüstung obendrauf
    for (const s of [-1, 1]) {
      for (const w of [-1, 1]) {
        box(s * 13, w * 7.5, 0.6, 5.5, 3.4, { type: 'wall' });
        box(w * 7.5, s * 13, 5.5, 0.6, 3.4, { type: 'wall' });
      }
      loot(s * 9, s * -9);
      loot(s * 4, s * 9, 'tower');
    }
    // Bergfried in der Mitte: kletterbar, oben flach (Aussichtspunkt)
    box(0, 0, 3.5, 3.5, 7.5, { type: 'house', wall: '#e8e0d0', roof: '#6c5a7a', door: 0 });
    loot(0, 5.2);
    for (const [u, v] of [[-8, 4], [8, -4], [4, 8]]) box(u, v, 0.65, 0.65, 1.3, { type: 'crate' });
  } else if (site.kind === 'market') {
    occupy(x, z, 20);
    // zwei Reihen Marktstände, dazwischen eine Gasse
    for (const row of [-1, 1]) {
      for (let i = -2; i <= 2; i++) {
        box(i * 5.5, row * 5, 1.9, 0.9, 1.05, { type: 'stall', color: STALL_COLORS[(i + 2 + (row > 0 ? 2 : 0)) % STALL_COLORS.length], facing: row, rotated: rot });
        if (i % 2 === 0) loot(i * 5.5, row * 2.6, 'house');
      }
    }
    for (const [u, v] of [[-14, 0], [14, 1.5]]) box(u, v, 0.65, 0.65, 1.3, { type: 'crate' });
    const [cx, cz] = P(0, 11);
    addBox(x + cx, z + cz, rot ? 0.8 : 1.3, rot ? 1.3 : 0.8, 1.25, { type: 'cart', alongX: !rot });
  } else if (site.kind === 'quarry') {
    occupy(x, z, 22);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + rand() * 0.3;
      const d = randRange(rand, 9, 17);
      addCyl(x + Math.cos(a) * d, z + Math.sin(a) * d, randRange(rand, 1.8, 3.2), randRange(rand, 2.6, 4.8), { type: 'rock', rot: rand() * Math.PI });
    }
    for (const [u, v] of [[-4, -3], [3, 4], [5, -5]]) {
      box(u, v, 0.65, 0.65, 1.3, { type: 'crate' });
      box(u + 1.4, v, 0.65, 0.65, 1.3, { type: 'crate' });
      loot(u + 0.7, v + 1.8, 'crate');
    }
    const [cx, cz] = P(-2, 6);
    addBox(x + cx, z + cz, rot ? 0.8 : 1.3, rot ? 1.3 : 0.8, 1.25, { type: 'cart', alongX: !rot });
    loot(0, 0);
  } else {
    occupy(x, z, 16);
    // Ring aus Sandsackmauern mit Lücken, Heuballen und Zelten
    for (let i = 0; i < 8; i++) {
      if (i % 2) continue;
      const a = (i / 8) * Math.PI * 2;
      const along = Math.abs(Math.cos(a)) < 0.5;
      addBox(x + Math.cos(a) * 11, z + Math.sin(a) * 11, along ? 3.2 : 0.55, along ? 0.55 : 3.2, 1.2, { type: 'wall' });
    }
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.6;
      addCyl(x + Math.cos(a) * 6.5, z + Math.sin(a) * 6.5, 0.85, 1.25, { type: 'hay' });
    }
    for (const s of [-1, 1]) {
      box(s * 4, -1, 1.6, 1.3, 2.1, { type: 'tent', color: s > 0 ? '#c8553d' : '#3f7cac', rotated: rot });
      loot(s * 4, 1.8, 'house');
    }
    loot(0, 0);
  }
  world.hotspots.push({ x, z, label: site.label, kind: site.kind });
}

const STALL_COLORS = ['#d94f5c', '#f2b134', '#3a7ca5', '#5c946e', '#8a5cc2'];

// Deckungsnester im offenen Gelände: L-förmige Mauerecken, Heuballen, Kistenpaare
function placeCoverNests({ world, isFree, occupy, isDry, addBox, addCyl }, rand) {
  const H = world.half;
  scatter(world.map.valley.coverNests, 20, () => {
    const x = randRange(rand, -H + 20, H - 20);
    const z = randRange(rand, -H + 20, H - 20);
    if (Math.hypot(x, z) < 30 || !isFree(x, z, 6) || !isDry(x, z, 4)) return false;
    occupy(x, z, 6);
    const v = randInt(rand, 0, 2);
    const sx = rand() < 0.5 ? -1 : 1, sz = rand() < 0.5 ? -1 : 1;
    if (v === 0) {
      addBox(x, z + sz * 2.4, 3, 0.45, 1.35, { type: 'wall' });
      addBox(x + sx * 2.6, z, 0.45, 2.4, 1.35, { type: 'wall' });
    } else if (v === 1) {
      addCyl(x - 1.1, z, 0.85, 1.25, { type: 'hay' });
      addCyl(x + 1.1, z + 0.3, 0.85, 1.25, { type: 'hay' });
      addCyl(x, z + sz * 1.9, 0.85, 1.25, { type: 'hay' });
    } else {
      addBox(x - 0.7, z, 0.65, 0.65, 1.3, { type: 'crate' });
      addBox(x + 0.7, z, 0.65, 0.65, 1.3, { type: 'crate' });
      addBox(x, z + sz * 2.2, 2.5, 0.45, 1.35, { type: 'wall' });
    }
    world.lootSpots.push({ x: x - sx * 1.5, z: z - sz * 1.5, kind: 'crate' });
    return true;
  });
}

// Deterministische Arena aus Startwert und Karte (Server und Client erzeugen dieselbe Welt)
export function createWorld(seed, mapId) {
  const map = getMap(mapId);
  const rand = mulberry32(seed >>> 0);
  const world = {
    seed: seed >>> 0,
    map,
    mapId: map.id,
    half: map.half,
    districts: map.districts,
    hillStart: map.valley?.hillStart ?? HILL_START,
    hillFull: map.valley?.hillFull ?? HILL_FULL,
    ox: rand() * 1000,
    oz: rand() * 1000,
    colliders: [],
    decor: [],
    lootSpots: [],
    hotspots: [],
    hills: [],
    grid: new Map(),
    _stamp: 0,
    _query: [],
    breakables: [], // zerstörbare Holzdeckung (shared/gear.js BREAKABLE), Index = ID
  };
  let placer;
  if (map.kind === 'city') {
    world.heightAt = (x, z) => cityHeight(world, x, z);
    placer = createPlacer(world);
    for (const site of world.districts) {
      placer.occupy(site.x, site.z, 22);
      addDistrict(world, site);
    }
    buildCity(placer, rand);
  } else {
    world.heightAt = (x, z) => terrainHeight(world, x, z);
    const sites = hotspotSites(world);
    world.hills = createHills(world, sites);
    placer = createPlacer(world);

    placePlaza(placer);
    for (const site of world.districts) {
      placer.occupy(site.x, site.z, 22);
      addDistrict(world, site);
    }
    const hotRand = mulberry32(world.seed ^ 0x7e57);
    for (const site of sites) placeHotspot(placer, site, hotRand);
    placeVillages(placer, rand);
    placeLandmarks(placer, rand);
    placeCoverNests(placer, mulberry32(world.seed ^ 0xc0e5));
    placeCoverAndNature(placer, rand);
    placeOpenLootAndFlowers(world, rand);
    placeGroves(placer);
  }
  // Eigener Zufallsstrom: Gebäude, Beute und Fahrzeuge eines Seeds bleiben wie vor 1.42.0
  placeBreakables(placer, mulberry32(world.seed ^ 0xb4e4c0));
  buildGrid(world);

  // Beutepunkte bereinigen: nicht in Hindernissen, innerhalb der Arena
  const lim = world.half - 3;
  world.lootSpots = world.lootSpots
    .map((s) => ({ ...s, x: clamp(s.x, -lim, lim), z: clamp(s.z, -lim, lim) }))
    .filter((s) => !pointInsideCollider(world, s.x, s.z, 0.9) && world.heightAt(s.x, s.z) > WATER_LEVEL + 0.1);
  for (const s of world.lootSpots) s.y = world.heightAt(s.x, s.z);

  return world;
}

export function terrainHeight(world, x, z) {
  const X = x + world.ox;
  const Z = z + world.oz;
  const h = Math.sin(X * 0.031) * 1.7
    + Math.cos(Z * 0.027) * 1.5
    + Math.sin((X + Z) * 0.017) * 2.0
    + Math.cos((X - Z) * 0.047) * 0.6;
  const d = Math.hypot(x, z);
  const flat = 0.2 + 0.8 * smoothstep(10, 34, d);
  let v = h * flat;
  // Breite Hügel im Außenbereich (Aussichtspunkte); um Gebäude sanft auf Bodenhöhe 0 auslaufend
  let hills = smoothstep(world.hillStart, world.hillFull, d) * (HILL_BASE + HILL_VAR * Math.sin(X * 0.0105 + 1.3) * Math.cos(Z * 0.0093 - 0.7));
  for (const site of world.districts) {
    const edge = Math.max(Math.abs(x-site.x)-19, Math.abs(z-site.z)-14);
    if (edge < 22) v *= smoothstep(0, 22, edge);
    if (edge < 80) hills *= smoothstep(0, 80, edge);
  }
  v += hills;
  // Einzelne Kuppen mit flacher Spitze (deterministisch aus dem Startwert, siehe createHills)
  for (const k of world.hills || EMPTY) {
    const dx = x - k.x, dz = z - k.z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= k.r * k.r) continue;
    v += k.h * smoothstep(k.r, k.r * k.top, Math.sqrt(d2));
  }
  return floorBelowWater(v);
}

// Senken auslaufen lassen: unterhalb der Wasserlinie wird der Boden flach (Teiche bleiben knöcheltief)
export function floorBelowWater(v) {
  if (v < TERRAIN_FLOOR_START) v = TERRAIN_FLOOR_START - 0.45 * (1 - Math.exp((v - TERRAIN_FLOOR_START) * 1.5));
  return v;
}

export const TERRAIN_FLOOR_START = WATER_LEVEL - 0.05;
// Obergrenze der Geländesteigung (m Höhe je m Strecke) für das schnelle Abtasten in raycastTerrain;
// test/bigmap.test.js prüft sie für mehrere Startwerte.
export const TERRAIN_SLOPE_LIMIT = 1.5;
export const HILL_START = 140;
export const HILL_FULL = 300;
export const HILL_BASE = 4.2;
export const HILL_VAR = 3.8;

function cellKey(cx, cz) {
  return cx * 4096 + cz;
}

// Zellen des Rasters, die ein Hindernis überdeckt
function forCells(c, fn) {
  const ex = c.t === 'b' ? c.hx : c.r;
  const ez = c.t === 'b' ? c.hz : c.r;
  const x0 = Math.floor((c.x - ex + GRID_OFFSET) / CELL);
  const x1 = Math.floor((c.x + ex + GRID_OFFSET) / CELL);
  const z0 = Math.floor((c.z - ez + GRID_OFFSET) / CELL);
  const z1 = Math.floor((c.z + ez + GRID_OFFSET) / CELL);
  for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) fn(cellKey(cx, cz));
}

// Hindernis während der Partie hinzufügen (gelandete Versorgungskiste) bzw. entfernen (zerstörte Holzdeckung)
export function addCollider(world, c) {
  world.colliders.push(c);
  forCells(c, (k) => {
    let list = world.grid.get(k);
    if (!list) world.grid.set(k, (list = []));
    list.push(c);
  });
  return c;
}

export function removeCollider(world, c) {
  const i = world.colliders.indexOf(c);
  if (i < 0) return false;
  world.colliders.splice(i, 1);
  forCells(c, (k) => {
    const list = world.grid.get(k);
    if (!list) return;
    const j = list.indexOf(c);
    if (j >= 0) list.splice(j, 1);
  });
  return true;
}

// Zerstörbares Holzteil entfernen (Server und Client gleich); liefert false, wenn es schon kaputt war
export function breakBreakable(world, id) {
  const b = world.breakables[id];
  if (!b || b.broken) return false;
  b.broken = true;
  b.hp = 0;
  removeCollider(world, b.c);
  return true;
}

// ---------- Zerstörbare Holzdeckung ----------
// Lattenzäune und Bretterwände auf den Talkarten, Bauzäune und Parkzäune in Tokio. Jedes Teilstück ist
// ein eigenes Hindernis mit Lebenspunkten (Index in world.breakables = ID für Server und Client).
function addBreakable(placer, type, x, z, alongX) {
  const { world } = placer;
  const B = BREAKABLE[type];
  const hx = alongX ? B.len / 2 : B.thick / 2;
  const hz = alongX ? B.thick / 2 : B.len / 2;
  const y0 = Math.min(world.heightAt(x, z), world.heightAt(x - hx, z - hz), world.heightAt(x + hx, z + hz)) - 0.35;
  const id = world.breakables.length;
  const c = { t: 'b', x, z, hx, hz, h: B.h + 0.35, y0, type: 'wood', brk: id };
  world.colliders.push(c);
  world.breakables.push({ id, type, x, z, hx, hz, h: c.h, y0, alongX, hp: B.hp, broken: false, c });
}

// Reihe aus n Teilstücken ab (x, z) in Richtung alongX
function breakableRow(placer, type, x, z, n, alongX) {
  const L = BREAKABLE[type].len;
  for (let i = 0; i < n; i++) {
    const o = (i - (n - 1) / 2) * L;
    addBreakable(placer, type, alongX ? x + o : x, alongX ? z : z + o, alongX);
  }
}

function placeBreakables(placer, rand) {
  const { world, isFree, occupy, isDry } = placer;
  const cfg = world.map.breakables;
  if (!cfg) return;
  const H = world.half;
  if (world.map.kind === 'city') {
    placeCityBarriers(placer, rand, cfg);
    return;
  }
  // Lattenzäune: gerade Reihen aus 3–5 Teilen, manchmal mit einem Knick (L-Form)
  scatter(cfg.fences || 0, 20, () => {
    const n = randInt(rand, 3, 5);
    const L = n * BREAKABLE.fence.len;
    const x = randRange(rand, -H + 15, H - 15);
    const z = randRange(rand, -H + 15, H - 15);
    if (Math.hypot(x, z) < 20 || !isFree(x, z, L / 2 + 1.5) || !isDry(x, z, L / 2)) return false;
    occupy(x, z, L / 2 + 1.5);
    const alongX = rand() < 0.5;
    breakableRow(placer, 'fence', x, z, n, alongX);
    if (rand() < 0.4) {
      // Knick: 2 Teile quer am Ende
      const s = rand() < 0.5 ? -1 : 1;
      const m = 2;
      const end = (L / 2) * (rand() < 0.5 ? -1 : 1);
      const off = (m * BREAKABLE.fence.len) / 2 + BREAKABLE.fence.thick;
      const ex = alongX ? x + end : x + s * off;
      const ez = alongX ? z + s * off : z + end;
      if (isFree(ex, ez, 1) && isDry(ex, ez, 1)) breakableRow(placer, 'fence', ex, ez, m, !alongX);
    }
    return true;
  });
  // Bretterwände: einzeln, zu zweit nebeneinander oder als Ecke
  scatter(cfg.planks || 0, 20, () => {
    const x = randRange(rand, -H + 12, H - 12);
    const z = randRange(rand, -H + 12, H - 12);
    if (Math.hypot(x, z) < 20 || !isFree(x, z, 3.6) || !isDry(x, z, 2.6)) return false;
    occupy(x, z, 3.6);
    const alongX = rand() < 0.5;
    const v = randInt(rand, 0, 2);
    const L = BREAKABLE.planks.len;
    if (v === 0) breakableRow(placer, 'planks', x, z, 1, alongX);
    else if (v === 1) breakableRow(placer, 'planks', x, z, 2, alongX);
    else {
      breakableRow(placer, 'planks', x, z, 1, alongX);
      const s = rand() < 0.5 ? -1 : 1;
      const off = L / 2 + BREAKABLE.planks.thick / 2;
      addBreakable(placer, 'planks', alongX ? x + s * off : x + L / 2 - 0.1, alongX ? z + L / 2 - 0.1 : z + s * off, !alongX);
    }
    world.lootSpots.push({ x: alongX ? x : x + 1.4, z: alongX ? z + 1.4 : z, kind: 'crate' });
    return true;
  });
}

// Tokio: hölzerne Bauzäune am Fahrbahnrand (Deckung auf den Straßen) und Holzzäune im Schreinpark
function placeCityBarriers(placer, rand, cfg) {
  const { world, isFree, occupy } = placer;
  const H = world.half;
  scatter(cfg.barriers || 0, 30, () => {
    const line = STREET_LINES[randInt(rand, 0, STREET_LINES.length - 1)];
    const axis = rand() < 0.5 ? 0 : 1; // 0: Straße entlang z bei x = line; 1: entlang x bei z = line
    if (axis === 0 && Math.abs(line - RAIL.x) < 1) return false;
    const t = randRange(rand, -H + 20, H - 20);
    if (STREET_LINES.some((l) => Math.abs(l - t) < streetWidth(l) / 2 + 8)) return false; // Kreuzungen frei
    const w = streetWidth(line) / 2;
    const off = randRange(rand, -(w - 2.2), w - 2.2);
    const x = axis === 0 ? line + off : t;
    const z = axis === 0 ? t : line + off;
    if (Math.abs(z - riverZ(x)) < RIVER.half + RIVER.bank + 6) return false;
    if (x > PARK.x0 - 4 && x < PARK.x1 + 4 && z > PARK.z0 - 4 && z < PARK.z1 + 4) return false;
    const n = randInt(rand, 2, 3);
    const L = n * BREAKABLE.barrier.len;
    if (!isFree(x, z, L / 2 + 1)) return false;
    occupy(x, z, L / 2 + 1);
    breakableRow(placer, 'barrier', x, z, n, axis === 1);
    return true;
  });
  scatter(cfg.fences || 0, 30, () => {
    const x = randRange(rand, PARK.x0 + 10, PARK.x1 - 10);
    const z = randRange(rand, PARK.z0 + 10, PARK.z1 - 10);
    const n = randInt(rand, 3, 4);
    const L = n * BREAKABLE.fence.len;
    if (!isFree(x, z, L / 2 + 1.5) || world.heightAt(x, z) < WATER_LEVEL + 0.3) return false;
    occupy(x, z, L / 2 + 1.5);
    breakableRow(placer, 'fence', x, z, n, rand() < 0.5);
    return true;
  });
}

export function buildGrid(world) {
  world.grid.clear();
  for (const c of world.colliders) {
    const ex = c.t === 'b' ? c.hx : c.r;
    const ez = c.t === 'b' ? c.hz : c.r;
    const x0 = Math.floor((c.x - ex + GRID_OFFSET) / CELL);
    const x1 = Math.floor((c.x + ex + GRID_OFFSET) / CELL);
    const z0 = Math.floor((c.z - ez + GRID_OFFSET) / CELL);
    const z1 = Math.floor((c.z + ez + GRID_OFFSET) / CELL);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const k = cellKey(cx, cz);
        let list = world.grid.get(k);
        if (!list) world.grid.set(k, (list = []));
        list.push(c);
      }
    }
  }
}

// Liefert alle Hindernisse in der Nähe (wiederverwendetes Array – nicht verschachtelt nutzen!)
export function collidersNear(world, x, z, r) {
  const out = world._query;
  out.length = 0;
  const stamp = ++world._stamp;
  const x0 = Math.floor((x - r + GRID_OFFSET) / CELL);
  const x1 = Math.floor((x + r + GRID_OFFSET) / CELL);
  const z0 = Math.floor((z - r + GRID_OFFSET) / CELL);
  const z1 = Math.floor((z + r + GRID_OFFSET) / CELL);
  for (let cx = x0; cx <= x1; cx++) {
    for (let cz = z0; cz <= z1; cz++) {
      const list = world.grid.get(cellKey(cx, cz));
      if (!list) continue;
      for (const c of list) {
        if (c._s === stamp) continue;
        c._s = stamp;
        out.push(c);
      }
    }
  }
  return out;
}

export function pointInsideCollider(world, x, z, margin = 0) {
  for (const c of collidersNear(world, x, z, margin + 1)) {
    if (c.type === 'roof') continue;
    if (c.t === 'b') {
      if (Math.abs(x - c.x) <= c.hx + margin && Math.abs(z - c.z) <= c.hz + margin) return true;
    } else {
      const dx = x - c.x;
      const dz = z - c.z;
      if (dx * dx + dz * dz <= (c.r + margin) * (c.r + margin)) return true;
    }
  }
  return false;
}

// Aktuelle Körperhöhe und Augenhöhe (geduckt niedriger)
export function bodyHeight(s) {
  return s.downed ? DOWN_HEIGHT : s.crouching ? CROUCH_HEIGHT : PLAYER_HEIGHT;
}

export function eyeHeight(s) {
  return s.downed ? DOWN_EYE_HEIGHT : s.crouching ? CROUCH_EYE_HEIGHT : EYE_HEIGHT;
}

// Ist über der geduckten Figur Platz zum Aufstehen?
export function canStand(world, s) {
  for (const c of collidersNear(world, s.x, s.z, PLAYER_RADIUS)) {
    if (c.y0 <= s.y + CROUCH_HEIGHT - 0.05 || c.y0 >= s.y + PLAYER_HEIGHT) continue;
    if (c.t === 'b') {
      if (Math.abs(s.x - c.x) >= c.hx + PLAYER_RADIUS || Math.abs(s.z - c.z) >= c.hz + PLAYER_RADIUS) continue;
    } else if (Math.hypot(s.x - c.x, s.z - c.z) >= c.r + PLAYER_RADIUS) continue;
    return false;
  }
  return true;
}

export function resolveCollisions(world, s) {
  const R = PLAYER_RADIUS;
  const height = bodyHeight(s);
  for (let iter = 0; iter < 2; iter++) {
    const list = collidersNear(world, s.x, s.z, R + 0.2);
    for (const c of list) {
      const top = c.y0 + c.h;
      if (s.y >= top - STEP_HEIGHT) continue;
      if (s.y + height <= c.y0) continue;
      if (c.t === 'b') {
        const px = clamp(s.x, c.x - c.hx, c.x + c.hx);
        const pz = clamp(s.z, c.z - c.hz, c.z + c.hz);
        const dx = s.x - px;
        const dz = s.z - pz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= R * R) continue;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          const push = R - d;
          s.x += (dx / d) * push;
          s.z += (dz / d) * push;
        } else {
          const penX = c.hx - Math.abs(s.x - c.x) + R;
          const penZ = c.hz - Math.abs(s.z - c.z) + R;
          if (penX < penZ) s.x += (s.x >= c.x ? 1 : -1) * penX;
          else s.z += (s.z >= c.z ? 1 : -1) * penZ;
        }
      } else {
        const dx = s.x - c.x;
        const dz = s.z - c.z;
        const min = c.r + R;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 1e-4;
        const nx = d2 > 1e-8 ? dx / d : 1;
        const nz = d2 > 1e-8 ? dz / d : 0;
        s.x = c.x + nx * min;
        s.z = c.z + nz * min;
      }
    }
  }
}

// Kletterbar: Gebäude, Mauern, Kisten, Karren, Turmplattform und -beine; nicht Bäume, Felsen, Laternen
// und nicht die Innenwände und Möbel der großen Gebäude (dort gibt es eine Decke).
const NO_CLIMB = new Set(['inner', 'desk', 'shelf']);
function climbable(c) {
  if (c.t === 'c') return c.climbTop !== undefined;
  return !NO_CLIMB.has(c.type);
}

// Wand vor der Figur, an der sie hochklettern kann (berührt nach der Kollisionsauflösung)
export function climbWall(world, s) {
  const R = PLAYER_RADIUS + 0.06;
  let best = null;
  for (const c of collidersNear(world, s.x, s.z, R)) {
    if (!climbable(c)) continue;
    const top = c.climbTop ?? c.y0 + c.h;
    if (top - s.y <= STEP_HEIGHT || s.y + bodyHeight(s) <= c.y0) continue;
    let touching;
    if (c.t === 'b') {
      const dx = s.x - clamp(s.x, c.x - c.hx, c.x + c.hx);
      const dz = s.z - clamp(s.z, c.z - c.hz, c.z + c.hz);
      touching = dx * dx + dz * dz <= R * R;
    } else touching = Math.hypot(s.x - c.x, s.z - c.z) <= c.r + R;
    if (touching && (!best || top > best.top)) best = { c, top };
  }
  return best;
}

export function groundHeight(world, x, z, y) {
  let g = world.heightAt(x, z);
  const m = 0.25;
  for (const c of collidersNear(world, x, z, 0.5)) {
    const top = c.y0 + c.h;
    if (y < top - STEP_HEIGHT || top <= g) continue;
    let inside;
    if (c.t === 'b') inside = Math.abs(x - c.x) <= c.hx + m && Math.abs(z - c.z) <= c.hz + m;
    else {
      const dx = x - c.x;
      const dz = z - c.z;
      inside = dx * dx + dz * dz <= (c.r + m) * (c.r + m);
    }
    if (inside) g = top;
  }
  return g;
}

/**
 * Ein Bewegungsschritt. s = { x, y, z, vx, vy, vz, onGround, gliding, crouchHeld, crouching, sliding, slideT, slideCd,
 *   jumpHeld, airJumps, fallTop, fallDrop }.
 * Wird identisch auf Server (maßgeblich) und Client (Vorhersage) ausgeführt.
 *
 * Ducken (KEY.CROUCH halten): langsamer, niedriger (Deckung hinter halbhohen Hindernissen), ruhiger zielen.
 * Slide: Ducken im Sprint startet eine Rutschpartie mit Schwung, die abbremst, bergab länger trägt und
 * sich leicht lenken lässt. Springen aus dem Slide behält den Schwung.
 *
 * Doppelsprung: in der Luft (nicht im Gleitflug) springt ein neuer Tastendruck noch einmal (AIR_JUMPS),
 * die Richtung lässt sich dabei neu wählen. Boden und Klettern geben den Sprung zurück.
 * Fallschaden: s.fallTop merkt sich den höchsten Punkt in der Luft; bei der Landung steht die Fallhöhe
 * in s.fallDrop (nur in diesem Schritt > 0). Den Schaden rechnet der Server aus (fallDamage).
 *
 * Absprung (s.gliding): mit s.chute === false fällt man frei (schnell, wenig seitliche Strecke, Sprint =
 * Kopf voraus). Ein neuer Druck auf die Sprungtaste oder CHUTE_AUTO_HEIGHT über dem Boden öffnet den
 * Fallschirm (s.chute = true): sanft abbremsen, dann weit und langsam gleiten. Gelandet wird immer sicher.
 * Fallschirm im Spiel: ist der Doppelsprung verbraucht, öffnet die Sprungtaste in der Luft den Schirm, wenn
 * man mindestens CHUTE_MIN_HEIGHT über dem Boden ist (s.gliding + s.chute, dazu s.jumpChute: kein Absprungschutz).
 * Klettern: vorwärts gegen die Wand drücken UND die Sprungtaste halten (am Boden springt man dabei hoch und
 * greift die Wand). Sprungtaste loslassen = loslassen und fallen. Oben angekommen springt die gehaltene Taste
 * nicht gleich wieder (s.climbHold, bis sie losgelassen wird).
 * Höchstens CLIMB_MAX_HEIGHT über dem Boden am Anfang (s.climbBase); danach ist die Kraft
 * verbraucht (s.climbSpent), man rutscht an der Wand herunter und klettert erst nach der Landung wieder.
 */
export function stepPlayer(world, s, keys, yaw, dt) {
  // Niedergeschlagen: nur kriechen (kein Springen, Sprinten, Klettern oder Slide)
  if (s.downed) keys = (keys & (KEY.FWD | KEY.BACK | KEY.LEFT | KEY.RIGHT)) | KEY.CROUCH;
  let f = 0;
  let r = 0;
  if (keys & KEY.FWD) f += 1;
  if (keys & KEY.BACK) f -= 1;
  if (keys & KEY.RIGHT) r += 1;
  if (keys & KEY.LEFT) r -= 1;
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  let mx = -sin * f + cos * r;
  let mz = -cos * f - sin * r;
  const len = Math.hypot(mx, mz);

  // Sprungtaste: der Doppelsprung braucht einen neuen Tastendruck (gehalten springt man nur am Boden erneut)
  const jumpKey = (keys & KEY.JUMP) !== 0;
  const jumpEdge = jumpKey && !s.jumpHeld;
  s.jumpHeld = jumpKey;
  if (!jumpKey) s.climbHold = false;
  s.fallDrop = 0;

  // Freier Fall: Schirm öffnen (Sprungtaste neu gedrückt oder zu nah am Boden)
  if (s.gliding && s.chute === false
    && (jumpEdge || s.y - groundHeight(world, s.x, s.z, s.y) <= CHUTE_AUTO_HEIGHT)) s.chute = true;
  const freefall = s.gliding && s.chute === false;

  // Ducken und Slide-Beginn (nur am Boden; ein neuer Slide braucht einen neuen Tastendruck)
  const crouchKey = (keys & KEY.CROUCH) !== 0 && !s.gliding;
  const crouchEdge = crouchKey && !s.crouchHeld;
  s.crouchHeld = crouchKey;
  if (s.slideCd > 0) s.slideCd = Math.max(0, s.slideCd - dt);
  const vx = s.vx ?? 0, vz = s.vz ?? 0;
  const ground = Math.hypot(vx, vz);
  if (crouchEdge && s.onGround && !s.sliding && !s.downed && !(s.slideCd > 0) && ground >= SLIDE_MIN_SPEED) {
    s.sliding = true;
    s.slideT = 0;
    const k = Math.max(ground, SLIDE_BOOST_SPEED) / ground;
    s.vx = vx * k;
    s.vz = vz * k;
  }
  if (s.sliding || (crouchKey && s.onGround)) s.crouching = true;
  else if (s.crouching) s.crouching = s.onGround && !canStand(world, s);

  const sprint = !s.gliding && !s.crouching && (keys & KEY.SPRINT) !== 0 && f > 0;
  // Figuren-Attribute (shared/characters.js): fehlen sie, gelten die Standardwerte
  const st = s.stats;
  const run = st ? st.speed : 1;
  const speed = s.gliding ? (freefall ? FREEFALL_MOVE_SPEED : GLIDE_SPEED) * (st ? st.glide : 1) : s.downed ? DOWN_SPEED : (s.crouching ? CROUCH_SPEED : sprint ? SPRINT_SPEED : WALK_SPEED) * run;
  const climbSpeed = CLIMB_SPEED * (st ? st.climb : 1);
  if (len > 0) {
    mx = (mx / len) * speed;
    mz = (mz / len) * speed;
  }
  s.moving = len > 0;
  s.sprinting = sprint && len > 0;
  const water = s.onGround && s.y < WATER_LEVEL;
  const drag = water ? Math.exp(-2.8 * dt) : 1;

  if (s.sliding) {
    slideVelocity(world, s, mx, mz, len, dt, drag);
    if (!crouchKey || s.slideT > SLIDE_MAX_TIME || Math.hypot(s.vx, s.vz) < SLIDE_END_SPEED) endSlide(s);
  } else {
    // Beschleunigung in m/s² als Vektorbetrag begrenzen. Beim Absprung
    // bleibt der Schwung erhalten, in der Luft ist nur eine Korrektur möglich.
    const ux = s.vx ?? 0, uz = s.vz ?? 0;
    const dx = mx - ux, dz = mz - uz;
    const braking = !len || ux * mx + uz * mz < 0;
    const acceleration = freefall ? 14 : s.gliding ? 24 : s.onGround ? (braking ? 74 : 52) : (len ? AIR_ACCELERATION : 1.8);
    const fraction = Math.min(1, acceleration * dt / Math.max(1e-8, Math.hypot(dx, dz)));
    s.vx = (ux + dx * fraction) * drag;
    s.vz = (uz + dz * fraction) * drag;
  }
  const prevY = s.y;
  s.x += s.vx * dt;
  s.z += s.vz * dt;
  const freeX = s.x, freeZ = s.z;

  if (freefall) {
    // Freier Fall: beschleunigen bis zur Endgeschwindigkeit, mit Sprint Kopf voraus noch schneller
    const maxFall = (keys & KEY.SPRINT) ? FREEFALL_DIVE_SPEED : FREEFALL_SPEED;
    s.vy = s.vy < -maxFall ? Math.min(-maxFall, s.vy + GRAVITY * dt) : Math.max(s.vy - GRAVITY * dt, -maxFall);
  } else if (s.gliding) {
    // Shift beim Gleiten: schneller sinken (Sturzflug)
    const maxFall = (keys & KEY.SPRINT) ? GLIDE_FALL_SPEED * 2.6 : GLIDE_FALL_SPEED;
    // Gerade geöffnet: der Schirm bremst den freien Fall gleichmäßig ab (kein Ruck)
    s.vy = s.vy < -maxFall ? Math.min(-maxFall, s.vy + CHUTE_BRAKE * dt) : Math.max(s.vy - GRAVITY * 0.5 * dt, -maxFall);
  } else if (s.climbing) {
    // Klettern: gleichmäßig nach oben, solange vorwärts gedrückt und die Sprungtaste gehalten wird.
    // Ist die Kraft verbraucht (Klettergrenze), rutscht man langsam herunter.
    s.vy = f > 0 && jumpKey ? (s.climbSpent ? -CLIMB_SLIDE_SPEED : climbSpeed) : Math.max(s.vy - GRAVITY * dt, -45);
  } else {
    // Springen: aus dem Slide mit vollem Schwung, geduckt nur, wenn über einem Platz ist
    if (jumpKey && !s.climbHold && s.onGround && (!s.crouching || s.sliding || canStand(world, s))) {
      s.vy = JUMP_SPEED * (st ? st.jump : 1);
      s.onGround = false;
      if (s.sliding) endSlide(s);
      s.crouching = false;
    } else if (jumpEdge && !s.onGround && (s.airJumps ?? 0) < AIR_JUMPS) {
      // Doppelsprung: neuer Schub nach oben, Richtung folgt der Eingabe (Tempo bleibt erhalten)
      s.airJumps = (s.airJumps ?? 0) + 1;
      s.vy = AIR_JUMP_SPEED * (st ? st.jump : 1);
      if (len > 0) {
        const h = Math.max(Math.hypot(s.vx, s.vz), WALK_SPEED * run);
        s.vx = (mx / speed) * h;
        s.vz = (mz / speed) * h;
      }
    } else if (jumpEdge && canOpenChute(world, s)) {
      // Doppelsprung verbraucht: Fallschirm öffnen (bremst im nächsten Schritt sanft ab)
      s.gliding = true;
      s.chute = true;
      s.jumpChute = true;
      s.fallTop = null;
    }
    s.vy = Math.max(s.vy - GRAVITY * dt, -45);
  }
  s.y += s.vy * dt;

  // Unter dem Dach bleibt ein Sprung im Raum, auch von einem Regal aus.
  // Beim Klettern zählt nur die eigentliche Dachfläche (außen an der Wand geht es am Dachrand vorbei).
  if (s.vy > 0) {
    const reach = s.climbing ? 0 : PLAYER_RADIUS;
    for (const c of collidersNear(world, s.x, s.z, PLAYER_RADIUS)) {
      if (c.type !== 'roof' || prevY + bodyHeight(s) > c.y0) continue;
      if (Math.abs(s.x-c.x) > c.hx+reach || Math.abs(s.z-c.z) > c.hz+reach) continue;
      if (s.y + bodyHeight(s) > c.y0) {
        s.y = c.y0 - bodyHeight(s);
        s.vy = 0;
      }
    }
  }
  resolveCollisions(world, s);
  const lim = (world.half ?? ARENA_HALF) - PLAYER_RADIUS;
  s.x = clamp(s.x, -lim, lim);
  s.z = clamp(s.z, -lim, lim);

  // Nur die Geschwindigkeitskomponente in die Wand entfernen.
  const nx = s.x - freeX, nz = s.z - freeZ;
  const normalSq = nx * nx + nz * nz;
  if (normalSq > 1e-10) {
    const inward = Math.min(0, s.vx * nx + s.vz * nz) / normalSq;
    s.vx -= inward * nx;
    s.vz -= inward * nz;
  }
  // Klettern beginnt bzw. läuft weiter, wenn man vorwärts gegen eine kletterbare Wand drückt und die
  // Sprungtaste hält. Oben angekommen trägt der restliche Schwung über die Kante.
  const wall = !s.gliding && !s.crouching && f > 0 && jumpKey ? climbWall(world, s) : null;
  // Beginnen nur, wenn man frontal gegen die Wand läuft (nicht beim seitlichen Entlangstreifen)
  const facing = normalSq > 1e-10 && (nx * -sin + nz * -cos) / Math.sqrt(normalSq) < -0.55;
  if (wall && (s.climbing || (facing && !s.climbSpent))) {
    if (!s.climbing) s.climbBase = groundHeight(world, s.x, s.z, s.y);
    // Klettergrenze: höher als CLIMB_MAX_HEIGHT über dem Anfangsboden geht es nicht (die Kante muss bis
    // dahin erreicht sein); danach rutscht man herunter, bis man wieder steht
    if (!s.climbSpent && wall.top - s.climbBase > CLIMB_MAX_HEIGHT && s.y - s.climbBase >= CLIMB_MAX_HEIGHT - STEP_HEIGHT) {
      s.climbSpent = true;
    }
    if (s.climbSpent) {
      const g = groundHeight(world, s.x, s.z, s.y);
      if (s.y <= g + 0.02) {
        // unten angekommen: wieder stehen (kein Fallschaden)
        s.y = g;
        s.vy = 0;
        s.vx = 0;
        s.vz = 0;
        s.climbing = false;
        s.climbSpent = false;
        s.onGround = true;
        s.fallTop = null;
        s.airJumps = 0;
        return s;
      }
    }
    s.climbing = true;
    s.onGround = false;
    s.airJumps = 0; // an der Wand gibt es den Doppelsprung zurück
    s.fallTop = null; // Fallhöhe zählt ab dem Loslassen
    if (s.climbSpent) s.vy = -CLIMB_SLIDE_SPEED;
    else if (s.vy < climbSpeed) s.vy = climbSpeed;
    // an der Wand halten (kein Wegdriften), Vorwärtsdruck bleibt für das Übersteigen
    s.vx = -sin * f * 2;
    s.vz = -cos * f * 2;
    return s;
  }
  if (s.climbing && !wall) {
    s.climbing = false;
    // Taste losgelassen: Hände lösen sich, man fällt. Sonst ist die Kante erreicht.
    s.climbHold = jumpKey;
    if (f > 0 && jumpKey) {
      // Kante erreicht: kleiner Schub nach oben und vorn auf das Dach
      s.vy = Math.max(s.vy, 3.2);
      s.vx = -sin * 3;
      s.vz = -cos * 3;
    }
  }
  const g = groundHeight(world, s.x, s.z, Math.max(prevY, s.y));
  if (s.y <= g) {
    if (s.gliding) {
      // Bei der Landung einen Teil der horizontalen Geschwindigkeit abbauen.
      const k = Math.min(1, SPRINT_SPEED * run / Math.max(0.001, Math.hypot(s.vx,s.vz)));
      s.vx *= k;
      s.vz *= k;
    }
    s.y = g;
    if (s.vy < 0) s.vy = 0;
    // Fallhöhe der Landung (im Gleitflug immer sicher)
    if (!s.gliding && s.fallTop != null) s.fallDrop = Math.max(0, s.fallTop - g);
    s.fallTop = null;
    s.airJumps = 0;
    s.onGround = true;
    s.gliding = false;
    s.chute = undefined;
    s.jumpChute = false;
    s.climbSpent = false;
  } else if (s.onGround && s.vy <= 0 && s.y - g < 0.45) {
    s.y = g;
    s.vy = 0;
    s.fallTop = null;
    s.airJumps = 0;
    s.climbSpent = false;
  } else {
    // In der Luft: höchsten Punkt merken (Gleiten und Klettern zählen nicht als Fall)
    s.fallTop = s.gliding || s.climbing ? null : Math.max(s.fallTop ?? prevY, s.y);
    s.onGround = false;
    // Über eine Kante gerutscht: in der Luft endet der Slide, die Figur richtet sich auf
    if (s.sliding) endSlide(s);
    s.crouching = false;
  }
  return s;
}

// Fallschirm im Spiel möglich: in der Luft (nicht kletternd, nicht schon am Schirm), Doppelsprung verbraucht
// und mindestens CHUTE_MIN_HEIGHT über dem Boden
export function canOpenChute(world, s) {
  return !s.onGround && !s.gliding && !s.climbing && !s.downed && (s.airJumps ?? 0) >= AIR_JUMPS
    && s.y - groundHeight(world, s.x, s.z, s.y) >= CHUTE_MIN_HEIGHT;
}

// Schaden einer Landung aus `drop` Metern Höhe. Bessere Springer (stats.jump) fangen sich etwas höher ab.
export function fallDamage(drop, stats = null) {
  const safe = FALL_SAFE_HEIGHT * (stats ? stats.jump : 1);
  return drop > safe ? Math.round((drop - safe) * FALL_DAMAGE_PER_M) : 0;
}

// Rutschen: lenken (begrenzt), Hangabtrieb und Reibung
function slideVelocity(world, s, mx, mz, len, dt, drag) {
  s.slideT += dt;
  let vx = s.vx;
  let vz = s.vz;
  const sp = Math.hypot(vx, vz);
  if (len > 0 && sp > 0.01) {
    let d = Math.atan2(mx, mz) - Math.atan2(vx, vz);
    d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) < Math.PI * 0.6) {
      const turn = clamp(d, -SLIDE_STEER * dt, SLIDE_STEER * dt);
      const c = Math.cos(turn), n = Math.sin(turn);
      // Drehung um die Hochachse (Winkel gemessen wie atan2(x, z))
      const rx = vx * c + vz * n;
      const rz = -vx * n + vz * c;
      vx = rx;
      vz = rz;
    }
  }
  const e = 0.5;
  const gx = (world.heightAt(s.x + e, s.z) - world.heightAt(s.x - e, s.z)) / (2 * e);
  const gz = (world.heightAt(s.x, s.z + e) - world.heightAt(s.x, s.z - e)) / (2 * e);
  vx -= gx * GRAVITY * SLIDE_SLOPE_GRAVITY * dt;
  vz -= gz * GRAVITY * SLIDE_SLOPE_GRAVITY * dt;
  const v = Math.hypot(vx, vz);
  const k = v > 1e-6 ? Math.max(0, v - SLIDE_FRICTION * dt) / v : 0;
  s.vx = vx * k * drag;
  s.vz = vz * k * drag;
}

function endSlide(s) {
  s.sliding = false;
  s.slideT = 0;
  s.slideCd = SLIDE_COOLDOWN;
}

// ---------- Ziel- und Strahlberechnungen ----------

export function aimDirection(yaw, pitch) {
  const cp = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp };
}

// Drehpunkt der Third-Person-Kamera; der Fadenkreuzstrahl verläuft durch diesen Punkt.
export function aimPivot(s, yaw) {
  return {
    x: s.x + Math.cos(yaw) * SHOULDER_OFFSET,
    y: s.y + eyeHeight(s),
    z: s.z - Math.sin(yaw) * SHOULDER_OFFSET,
  };
}

export function rayBox(ox, oy, oz, dx, dy, dz, minx, miny, minz, maxx, maxy, maxz) {
  let tmin = 0;
  let tmax = Infinity;
  if (Math.abs(dx) < 1e-9) {
    if (ox < minx || ox > maxx) return Infinity;
  } else {
    let t1 = (minx - ox) / dx;
    let t2 = (maxx - ox) / dx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return Infinity;
  }
  if (Math.abs(dy) < 1e-9) {
    if (oy < miny || oy > maxy) return Infinity;
  } else {
    let t1 = (miny - oy) / dy;
    let t2 = (maxy - oy) / dy;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return Infinity;
  }
  if (Math.abs(dz) < 1e-9) {
    if (oz < minz || oz > maxz) return Infinity;
  } else {
    let t1 = (minz - oz) / dz;
    let t2 = (maxz - oz) / dz;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return Infinity;
  }
  return tmin;
}

export function rayCylinder(ox, oy, oz, dx, dy, dz, cx, cz, r, y0, y1) {
  const px = ox - cx;
  const pz = oz - cz;
  const a = dx * dx + dz * dz;
  let tEnter = 0;
  let tExit = Infinity;
  if (a < 1e-12) {
    if (px * px + pz * pz > r * r) return Infinity;
  } else {
    const b = 2 * (px * dx + pz * dz);
    const c = px * px + pz * pz - r * r;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return Infinity;
    const sq = Math.sqrt(disc);
    const t1 = (-b - sq) / (2 * a);
    const t2 = (-b + sq) / (2 * a);
    tEnter = Math.max(0, t1);
    tExit = t2;
    if (tExit < tEnter) return Infinity;
  }
  if (Math.abs(dy) < 1e-9) {
    if (oy < y0 || oy > y1) return Infinity;
  } else {
    let t1 = (y0 - oy) / dy;
    let t2 = (y1 - oy) / dy;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tEnter) tEnter = t1;
    if (t2 < tExit) tExit = t2;
  }
  return tEnter <= tExit ? tEnter : Infinity;
}

export function raycastTerrain(world, ox, oy, oz, dx, dy, dz, maxDist) {
  if (dy >= 0 && oy > MAX_TERRAIN) return Infinity;
  if (oy < world.heightAt(ox, oz)) return 0;
  const step = 0.8;
  const close = TERRAIN_SLOPE_LIMIT + Math.abs(dy); // so schnell kann sich der Abstand zum Boden höchstens schließen
  let prev = 0;
  let gap = oy - world.heightAt(ox, oz);
  for (let t = Math.max(step, gap / close); ; t = prev + Math.max(step, gap / close)) {
    const tt = Math.min(t, maxDist);
    const y = oy + dy * tt;
    const ground = world.heightAt(ox + dx * tt, oz + dz * tt);
    gap = y - ground;
    if (gap < 0) {
      let lo = prev;
      let hi = tt;
      // Halbieren bis auf ~1 cm (wie bisher bei 0,8 m Schritt und 6 Halbierungen)
      while (hi - lo > 0.0125) {
        const mid = (lo + hi) / 2;
        if (oy + dy * mid < world.heightAt(ox + dx * mid, oz + dz * mid)) hi = mid;
        else lo = mid;
      }
      return hi;
    }
    prev = tt;
    if (tt >= maxDist) break;
    if (dy > 0 && y > MAX_TERRAIN) break;
  }
  return Infinity;
}

// Erster Treffer gegen Gelände oder Hindernisse; Infinity, falls nichts innerhalb maxDist
export function raycastWorld(world, ox, oy, oz, dx, dy, dz, maxDist) {
  return raycastGrid(world, ox, oy, oz, dx, dy, dz, maxDist, raycastTerrain(world, ox, oy, oz, dx, dy, dz, maxDist));
}

// Nur Hindernisse (Gebäude, Mauern, Bäume …), ohne Gelände – z. B. für rollende Granaten,
// deren Bodenkontakt getrennt über groundHeight läuft
export function raycastColliders(world, ox, oy, oz, dx, dy, dz, maxDist) {
  return raycastGrid(world, ox, oy, oz, dx, dy, dz, maxDist, Infinity);
}

function raycastGrid(world, ox, oy, oz, dx, dy, dz, maxDist, best) {
  // Rasterfelder entlang des Strahls ablaufen (2D-DDA) und nur deren Hindernisse prüfen.
  // Ein Treffer bei t liegt in einem Feld, das der Strahl spätestens bei t betritt – daher exakt
  // dasselbe Ergebnis wie ein Test gegen alle Hindernisse.
  const stamp = ++world._stamp;
  world.rayHit = null; // getroffenes Hindernis (für zerstörbare Holzdeckung), null = Gelände oder nichts
  let cx = Math.floor((ox + GRID_OFFSET) / CELL);
  let cz = Math.floor((oz + GRID_OFFSET) / CELL);
  const stepX = dx > 0 ? 1 : -1;
  const stepZ = dz > 0 ? 1 : -1;
  const tDeltaX = dx !== 0 ? CELL / Math.abs(dx) : Infinity;
  const tDeltaZ = dz !== 0 ? CELL / Math.abs(dz) : Infinity;
  let tMaxX = dx !== 0 ? ((cx + (dx > 0 ? 1 : 0)) * CELL - GRID_OFFSET - ox) / dx : Infinity;
  let tMaxZ = dz !== 0 ? ((cz + (dz > 0 ? 1 : 0)) * CELL - GRID_OFFSET - oz) / dz : Infinity;
  let tCell = 0;
  while (tCell <= maxDist && tCell <= best) {
    const list = world.grid.get(cellKey(cx, cz));
    if (list) {
      for (const c of list) {
        if (c._s === stamp) continue;
        c._s = stamp;
        const t = c.t === 'b'
          ? rayBox(ox, oy, oz, dx, dy, dz, c.x - c.hx, c.y0, c.z - c.hz, c.x + c.hx, c.y0 + c.h, c.z + c.hz)
          : rayCylinder(ox, oy, oz, dx, dy, dz, c.x, c.z, c.r, c.y0, c.y0 + c.h);
        if (t < best) {
          best = t;
          world.rayHit = c;
        }
      }
    }
    if (tMaxX < tMaxZ) {
      tCell = tMaxX;
      tMaxX += tDeltaX;
      cx += stepX;
    } else {
      tCell = tMaxZ;
      tMaxZ += tDeltaZ;
      cz += stepZ;
    }
  }
  if (best > maxDist) {
    world.rayHit = null;
    return Infinity;
  }
  return best;
}

// Referenz ohne Raster (für Tests): jedes Hindernis einzeln prüfen
export function raycastWorldBrute(world, ox, oy, oz, dx, dy, dz, maxDist) {
  let best = raycastTerrain(world, ox, oy, oz, dx, dy, dz, maxDist);
  for (const c of world.colliders) {
    const t = c.t === 'b'
      ? rayBox(ox, oy, oz, dx, dy, dz, c.x - c.hx, c.y0, c.z - c.hz, c.x + c.hx, c.y0 + c.h, c.z + c.hz)
      : rayCylinder(ox, oy, oz, dx, dy, dz, c.x, c.z, c.r, c.y0, c.y0 + c.h);
    if (t < best) best = t;
  }
  return best <= maxDist ? best : Infinity;
}

export function hasLineOfSight(world, ax, ay, az, bx, by, bz) {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const d = Math.hypot(dx, dy, dz);
  if (d < 1e-6) return true;
  const t = raycastWorld(world, ax, ay, az, dx / d, dy / d, dz / d, d);
  return t === Infinity;
}

export function findOpenPoint(world, rand, maxRadius, margin = 1.2) {
  for (let i = 0; i < 60; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * maxRadius;
    const x = clamp(Math.cos(a) * r, -world.half + 4, world.half - 4);
    const z = clamp(Math.sin(a) * r, -world.half + 4, world.half - 4);
    if (!pointInsideCollider(world, x, z, margin)) return { x, z };
  }
  return { x: 0, z: 6 };
}

export function reachableLoot(world, player, item) {
  return Math.abs(player.y-item.y) <= 2.2 &&
    hasLineOfSight(world, player.x, player.y+1.25, player.z, item.x, item.y+0.7, item.z);
}
