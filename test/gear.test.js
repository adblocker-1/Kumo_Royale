// Ausrüstung (1.42.0): Westen und Helme in Stufen, Heil-Items mit Benutzungszeit, Versorgungskisten und
// zerstörbare Holzdeckung (Server und gemeinsame Welt).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY, TICK_DT, LOOT_TYPES } from '../shared/constants.js';
import {
  VEST_SHIELD, HELMET_REDUCE, HEALS, HEAL_KINDS, BREAKABLE, AIRDROP, pickHeal, healUseful, vestBetter, airdropCount,
} from '../shared/gear.js';
import {
  createWorld, raycastWorld, raycastWorldBrute, breakBreakable, collidersNear, pointInsideCollider, addCollider, removeCollider,
} from '../shared/world.js';
import { createVehicle, stepVehicle } from '../shared/vehicles.js';
import { weaponStats } from '../shared/weapons.js';
import { MAPS } from '../shared/maps.js';
import { sanitizeInput } from '../server/game/validation.js';
import { Room } from '../server/game/Room.js';

const silent = { info() {}, warn() {}, error() {} };

function fakeTransport() {
  const sent = [];
  return {
    sent,
    toRoom: (room, ev, ...args) => sent.push({ to: room, ev, args }),
    toSocket: (sid, ev, ...args) => sent.push({ to: sid, ev, args }),
    leaveRoom: () => {},
  };
}

// Partie mit eingefrorenen Bots am Kartenrand; die Zone tut nichts
function startRoom({ map = 'bergtal', players = 6, seed = 11 } = {}) {
  const transport = fakeTransport();
  const room = new Room({ id: 'GEAR', mode: 'single', code: null, maxPlayers: players, lobbyWait: 30, transport, db: null, log: silent, seed, map });
  const human = room.addHuman('sock-1', 'Tester', 'kaito');
  for (let i = 0; i < 4 * 30 && room.state !== 'playing'; i++) room.tick(TICK_DT);
  assert.equal(room.state, 'playing');
  room.zone.update = () => {};
  room.zone.isOutside = () => false;
  for (const p of room.players.values()) {
    p.riding = false;
    p.gliding = false;
    p.onGround = true;
    if (p !== human) {
      p.brain.think = () => ({ k: 0, y: p.yaw, p: 0, w: -1 });
      p.x = (p.id % 2 ? -1 : 1) * (room.world.half - 15);
      p.z = room.world.half - 15 - p.id * 2;
      p.y = room.world.heightAt(p.x, p.z);
    }
  }
  return { room, human, transport };
}

// Freie, ebene Stelle (ohne Hindernisse im Umkreis)
function openSpot(world, near = { x: 0, z: 0 }) {
  for (let r = 20; r < 300; r += 7) {
    for (let a = 0; a < 6.28; a += 0.4) {
      const x = near.x + Math.cos(a) * r;
      const z = near.z + Math.sin(a) * r;
      if (pointInsideCollider(world, x, z, 4)) continue;
      const h = world.heightAt(x, z);
      if (h < -2) continue;
      if (Math.abs(world.heightAt(x + 3, z) - h) > 0.5 || Math.abs(world.heightAt(x, z + 3) - h) > 0.5) continue;
      return { x, z, y: h };
    }
  }
  throw new Error('keine freie Stelle');
}

function place(room, p, x, z) {
  p.x = x;
  p.z = z;
  p.y = room.world.heightAt(x, z);
  p.vx = p.vz = p.vy = 0;
  p.onGround = true;
}

let seq = 10;
const input = (k = 0, extra = {}) => sanitizeInput({ s: seq++, k, y: 0, p: 0, w: -1, ...extra });

// Holzteil auf möglichst ebenem Boden, frei vor beiden Seiten
function flatBreakable(world, type) {
  let best = null;
  let bestScore = Infinity;
  for (const b of world.breakables) {
    if (b.type !== type || b.broken) continue;
    const nx = b.alongX ? 0 : 1;
    const nz = b.alongX ? 1 : 0;
    let score = 0;
    for (const s of [-8, -4, 4, 8]) score += Math.abs(world.heightAt(b.x + nx * s, b.z + nz * s) - world.heightAt(b.x, b.z));
    if (pointInsideCollider(world, b.x + nx * 6, b.z + nz * 6, 1) || pointInsideCollider(world, b.x + nx * 9, b.z + nz * 9, 1.5)) continue;
    if (score < bestScore) {
      bestScore = score;
      best = b;
    }
  }
  return best;
}

test('Beute-Arten und Werte der Ausrüstung', () => {
  for (const t of ['vest', 'helmet', 'bandage', 'medkit', 'potion']) assert.ok(LOOT_TYPES.includes(t), t);
  assert.ok(!LOOT_TYPES.includes('armor'), 'alte Schild-Beute ist weg');
  assert.deepEqual([...VEST_SHIELD], [0, 50, 75, 100]);
  assert.deepEqual([...HELMET_REDUCE], [0, 0.2, 0.3, 0.4]);
  assert.deepEqual([...HEAL_KINDS], ['bandage', 'medkit', 'potion']);
  for (const k of HEAL_KINDS) assert.ok(HEALS[k].time > 0 && HEALS[k].max >= HEALS[k].pickup);
  // Bessere Westen immer, gleiche Stufe nur mit mehr Schild
  assert.ok(vestBetter(0, 0, 1, 50));
  assert.ok(vestBetter(1, 50, 2, 10));
  assert.ok(!vestBetter(2, 75, 1, 50));
  assert.ok(vestBetter(2, 20, 2, 75));
  assert.ok(!vestBetter(2, 75, 2, 75));
  assert.equal(airdropCount(MAPS.kirschhof), 2);
  assert.equal(airdropCount(MAPS.bergtal), 3);
  assert.equal(airdropCount(MAPS.tokio), 4);
});

test('Automatische Heilwahl (Taste Q)', () => {
  const s = (hp, armor, vest, heals) => ({ hp, maxHp: 100, armor, vest, heals });
  assert.equal(pickHeal(s(100, 0, 0, [3, 1, 2])), -1, 'nichts zu heilen ohne Weste');
  assert.equal(pickHeal(s(100, 20, 2, [3, 1, 2])), 2, 'Schildtrank bei vollem Leben');
  assert.equal(pickHeal(s(85, 75, 2, [3, 1, 2])), 0, 'Verband bei wenig Schaden');
  assert.equal(pickHeal(s(30, 75, 2, [3, 1, 2])), 1, 'Medikit bei viel Schaden');
  assert.equal(pickHeal(s(30, 75, 2, [3, 0, 2])), 0, 'ohne Medikit Verband');
  assert.equal(pickHeal(s(90, 75, 2, [0, 1, 0])), 1, 'nur Medikit vorhanden');
  assert.ok(!healUseful(2, s(100, 75, 2, [0, 0, 1])), 'voller Schild');
  assert.ok(!healUseful(2, s(100, 0, 0, [0, 0, 1])), 'ohne Weste kein Schild');
});

test('Holzdeckung: auf allen Karten, deterministisch, Strahl trifft und geht nach dem Zerbrechen durch', () => {
  for (const map of ['bergtal', 'kirschhof', 'tokio']) {
    const a = createWorld(321, map);
    const b = createWorld(321, map);
    assert.ok(a.breakables.length > 50, `${map}: ${a.breakables.length} Holzteile`);
    assert.deepEqual(a.breakables.map((o) => [o.type, o.x, o.z]), b.breakables.map((o) => [o.type, o.x, o.z]));
    for (const o of a.breakables) {
      assert.ok(BREAKABLE[o.type], o.type);
      assert.equal(o.c.brk, o.id);
      assert.ok(a.colliders.includes(o.c));
    }
    // Beute liegt nicht in Holzteilen
    for (const s of a.lootSpots) assert.ok(!pointInsideCollider(a, s.x, s.z, 0.5));
  }
  const w = createWorld(321, 'bergtal');
  const b = flatBreakable(w, 'planks');
  assert.ok(b, 'Bretterwand gefunden');
  const ox = b.x + (b.alongX ? 0 : 5);
  const oz = b.z + (b.alongX ? 5 : 0);
  const oy = b.y0 + 0.35 + 1;
  const dx = b.alongX ? 0 : -1;
  const dz = b.alongX ? -1 : 0;
  const t = raycastWorld(w, ox, oy, oz, dx, 0, dz, 20);
  assert.ok(t < 5.5 && t > 4.5, `Treffer bei ${t}`);
  assert.equal(w.rayHit, b.c, 'getroffenes Hindernis ist die Wand');
  assert.equal(raycastWorldBrute(w, ox, oy, oz, dx, 0, dz, 20), t);
  assert.ok(breakBreakable(w, b.id));
  assert.ok(!breakBreakable(w, b.id), 'nur einmal');
  assert.ok(!w.colliders.includes(b.c));
  assert.ok(!collidersNear(w, b.x, b.z, 2).includes(b.c), 'aus dem Raster entfernt');
  const t2 = raycastWorld(w, ox, oy, oz, dx, 0, dz, 20);
  assert.ok(t2 > 6, 'Strahl geht durch');
  // Hinzufügen und Entfernen eines Hindernisses während der Partie
  const c = addCollider(w, { t: 'b', x: ox, z: oz, hx: 0.75, hz: 0.75, h: 1.5, y0: oy - 1.5, type: 'crate' });
  assert.ok(pointInsideCollider(w, ox, oz));
  assert.ok(removeCollider(w, c));
  assert.ok(!pointInsideCollider(w, ox, oz));
});

test('Server: Schüsse zerbrechen eine Bretterwand, danach treffen sie dahinter', () => {
  const { room, human } = startRoom();
  const b = flatBreakable(room.world, 'planks');
  const W = weaponStats('rifle', 0);
  const piv = { x: b.x + (b.alongX ? 0 : 6), y: b.y0 + 0.35 + 1.2, z: b.z + (b.alongX ? 6 : 0) };
  const dx = b.alongX ? 0 : -1;
  const dz = b.alongX ? -1 : 0;
  room.brokenNow = [];
  room.fx = [];
  let shots = 0;
  while (!b.broken && shots < 40) {
    room.hitscan(human, piv, dx, 0, dz, W);
    shots++;
  }
  assert.ok(b.broken, 'Wand zerbrochen');
  assert.equal(shots, Math.ceil(BREAKABLE.planks.hp / W.damage), `nach ${shots} Schüssen`);
  assert.deepEqual(room.brokenNow, [b.id]);
  assert.ok(room.fx.some((f) => f.k === 't' && f.h === 4), 'Treffer auf Holz als eigene Art');
  // Snapshot meldet die zerbrochene Wand
  const sent = room.transport.sent;
  sent.length = 0;
  room.sendSnapshot();
  const state = sent.find((m) => m.ev === 'state');
  assert.deepEqual(state.args[0].bk, [b.id]);
  assert.equal(room.brokenNow.length, 0);
});

test('Server: Explosion und Klinge beschädigen Holz', () => {
  const { room, human } = startRoom();
  const f = flatBreakable(room.world, 'fence');
  room.splash(human, human.team, f.x, f.y0 + 0.8, f.z, { radius: 6, damage: 80, self: 0.5, vehicle: 100, factor: (d) => 1 - d / 6 }, 'frag');
  assert.ok(f.broken, 'Zaun durch Granate zerbrochen');
  const p = flatBreakable(room.world, 'planks');
  place(room, human, p.x + (p.alongX ? 0 : 1.2), p.z + (p.alongX ? 1.2 : 0));
  human.yaw = p.alongX ? 0 : Math.PI / 2; // Blick zur Wand (-z bzw. -x)
  const hp = p.hp;
  room.fx = [];
  room.melee(human, weaponStats('blade', 0));
  assert.ok(p.hp < hp, 'Klinge trifft die Wand');
  assert.ok(room.fx.some((x) => x.k === 'wh'));
});

test('Fahrzeuge brechen ab Mindesttempo durch Holz, langsam nicht', () => {
  const w = createWorld(321, 'bergtal');
  const fast = flatBreakable(w, 'fence');
  // Motorrad 8 m vor dem Zaun, fährt darauf zu (Fahrtrichtung -z bzw. -x)
  const start = (b, d) => {
    const x = b.x + (b.alongX ? 0 : d);
    const z = b.z + (b.alongX ? d : 0);
    return createVehicle(1, 'moto', x, w.heightAt(x, z), z, b.alongX ? 0 : Math.PI / 2);
  };
  const v = start(fast, 8);
  v.speed = 12;
  let broke = [];
  for (let i = 0; i < 60; i++) {
    stepVehicle(w, v, KEY.FWD, TICK_DT);
    if (v.broke?.length) broke = broke.concat(v.broke.splice(0));
  }
  assert.ok(fast.broken, 'Zaun zerbrochen');
  assert.deepEqual(broke, [fast.id]);
  const across = fast.alongX ? v.z - fast.z : v.x - fast.x;
  assert.ok(across < -2, `durchgefahren (${across.toFixed(1)} m)`);

  const slowB = flatBreakable(w, 'fence');
  const s = start(slowB, 2.2);
  s.speed = 2.5;
  for (let i = 0; i < 60; i++) stepVehicle(w, s, 0, TICK_DT);
  assert.ok(!slowB.broken, 'langsam bleibt der Zaun heil');
});

test('Server: Westen und Helme aufnehmen, tauschen, Kopfschutz', () => {
  const { room, human } = startRoom();
  const spot = openSpot(room.world);
  place(room, human, spot.x, spot.z);
  room.loot.clear();
  room.addLoot({ t: 'vest', r: 1, x: human.x, z: human.z });
  room.autoPickups();
  assert.equal(human.vest, 1);
  assert.equal(human.armor, VEST_SHIELD[1], 'neue Weste ist voll');
  room.addLoot({ t: 'vest', r: 2, x: human.x, z: human.z });
  room.autoPickups();
  assert.equal(human.vest, 2);
  assert.equal(human.armor, VEST_SHIELD[2]);
  const dropped = [...room.loot.values()].filter((it) => it.t === 'vest');
  assert.equal(dropped.length, 1, 'alte Weste liegt am Boden');
  assert.equal(dropped[0].r, 1);
  assert.equal(dropped[0].a, VEST_SHIELD[1]);
  // Schwächere Weste bleibt liegen, auch nach erneutem Durchlauf
  room.autoPickups();
  assert.equal(human.vest, 2);
  // Gleiche Stufe mit mehr Schild wird getauscht
  human.armor = 20;
  room.loot.clear();
  room.addLoot({ t: 'vest', r: 2, a: 60, x: human.x, z: human.z });
  room.autoPickups();
  assert.equal(human.armor, 60);
  const swapped = [...room.loot.values()].find((it) => it.t === 'vest');
  assert.equal(swapped.a, 20, 'abgelegte Weste behält ihren Rest-Schild');
  room.autoPickups();
  assert.equal(human.armor, 60, 'kein Hin-und-her-Tauschen');
  // Helm
  room.loot.clear();
  room.addLoot({ t: 'helmet', r: 2, x: human.x, z: human.z });
  room.addLoot({ t: 'helmet', r: 1, x: human.x + 0.5, z: human.z });
  room.autoPickups();
  assert.equal(human.helmet, 2);
  assert.ok([...room.loot.values()].some((it) => it.t === 'helmet' && it.r === 1), 'schwächerer Helm bleibt liegen');
  const enemy = [...room.players.values()].find((p) => p !== human);
  human.armor = 0;
  human.hp = human.maxHp;
  room.applyDamage(human, 50, enemy, 'rifle', true);
  assert.equal(human.maxHp - human.hp, Math.round(50 * (1 - HELMET_REDUCE[2])), 'Kopftreffer gedämpft');
  human.hp = human.maxHp;
  room.applyDamage(human, 50, enemy, 'rifle', false);
  assert.equal(human.maxHp - human.hp, 50, 'Körpertreffer unverändert');
});

test('Server: Heil-Items benutzen, abbrechen, nur wenn sinnvoll', () => {
  const { room, human } = startRoom();
  const spot = openSpot(room.world);
  place(room, human, spot.x, spot.z);
  room.loot.clear();
  room.addLoot({ t: 'bandage', x: human.x, z: human.z });
  room.addLoot({ t: 'medkit', x: human.x, z: human.z });
  room.addLoot({ t: 'potion', x: human.x, z: human.z });
  room.autoPickups();
  assert.deepEqual(human.heals, [HEALS.bandage.pickup, HEALS.medkit.pickup, HEALS.potion.pickup]);
  const steps = (s) => Math.ceil(s / TICK_DT) + 1;
  // Verband: +20 nach der Benutzungszeit
  human.hp = 50;
  room.applyInput(human, input(0, { h: 1 }), TICK_DT);
  assert.ok(human.heal, 'Heilen läuft');
  for (let i = 0; i < steps(HEALS.bandage.time) - 3; i++) room.applyInput(human, input(KEY.FWD), TICK_DT);
  assert.equal(human.hp, 50, 'noch nicht fertig (Laufen geht)');
  for (let i = 0; i < 4; i++) room.applyInput(human, input(), TICK_DT);
  assert.equal(human.hp, 70);
  assert.equal(human.heals[0], HEALS.bandage.pickup - 1);
  assert.equal(human.heal, null);
  // Sprinten bricht ab, nichts wird verbraucht
  room.applyInput(human, input(0, { h: 1 }), TICK_DT);
  room.applyInput(human, input(KEY.SPRINT | KEY.FWD), TICK_DT);
  assert.equal(human.heal, null);
  assert.equal(human.heals[0], HEALS.bandage.pickup - 1);
  // Gleiche Taste noch einmal bricht ab
  room.applyInput(human, input(0, { h: 1 }), TICK_DT);
  room.applyInput(human, input(0, { h: 1 }), TICK_DT);
  assert.equal(human.heal, null);
  // Medikit: volle LP
  room.applyInput(human, input(0, { h: 2 }), TICK_DT);
  for (let i = 0; i < steps(HEALS.medkit.time); i++) room.applyInput(human, input(), TICK_DT);
  assert.equal(human.hp, human.maxHp);
  assert.equal(human.heals[1], 0);
  // Volle LP: Verband startet nicht; Schildtrank ohne Weste auch nicht
  room.applyInput(human, input(0, { h: 1 }), TICK_DT);
  assert.equal(human.heal, null);
  human.vest = 0;
  human.armor = 0;
  room.applyInput(human, input(0, { h: 3 }), TICK_DT);
  assert.equal(human.heal, null);
  // Mit Weste Stufe 1: Schild bis 50
  human.vest = 1;
  human.armor = 10;
  room.applyInput(human, input(0, { h: 3 }), TICK_DT);
  for (let i = 0; i < steps(HEALS.potion.time); i++) room.applyInput(human, input(), TICK_DT);
  assert.equal(human.armor, VEST_SHIELD[1], 'Schild nur bis zur Westengrenze');
  // Snapshot zeigt Ausrüstung und Heilen
  human.armor = 0;
  room.applyInput(human, input(0, { h: 3 }), TICK_DT);
  const sent = room.transport.sent;
  sent.length = 0;
  room.sendSnapshot();
  const me = sent.find((m) => m.ev === 'state' && m.to === 'sock-1').args[1];
  assert.deepEqual(me.eq, [1, 0]);
  assert.deepEqual(me.hi, human.heals);
  assert.equal(me.hl[0], 2);
  assert.equal(me.hl[2], HEALS.potion.time);
  const entry = sent.find((m) => m.ev === 'state').args[0].p.find((e) => e[0] === human.id);
  assert.equal(entry[12], 1 * 4 + 0, 'Weste/Helm im Spielereintrag');
  assert.equal(entry[13], 3, 'heilt gerade (Schildtrank)');
});

test('Server: Ausgeschiedene lassen Weste, Helm und Heil-Items fallen', () => {
  const { room, human } = startRoom();
  const victim = [...room.players.values()].find((p) => p !== human);
  Object.assign(victim, { vest: 2, armor: 30, helmet: 1, heals: [2, 1, 0] });
  room.loot.clear();
  room.eliminate(victim, human, 'rifle');
  const items = [...room.loot.values()];
  const vest = items.find((it) => it.t === 'vest');
  assert.equal(vest.r, 2);
  assert.equal(vest.a, 30);
  assert.equal(items.find((it) => it.t === 'helmet').r, 1);
  assert.equal(items.find((it) => it.t === 'bandage').a, 2);
  assert.equal(items.find((it) => it.t === 'medkit').a, 1);
  assert.ok(!items.some((it) => it.t === 'potion'));
  assert.deepEqual([victim.vest, victim.helmet, victim.armor], [0, 0, 0]);
});

test('Server: Versorgungskiste fällt in die Zone, landet als Hindernis und lässt sich öffnen', () => {
  const { room, human } = startRoom();
  const spot = openSpot(room.world);
  place(room, human, spot.x, spot.z);
  assert.equal(room.airdropsLeft, airdropCount(room.map));
  assert.equal(room.airdrops.length, 0);
  room.time = room.nextAirdropAt;
  room.tick(TICK_DT);
  assert.equal(room.airdrops.length, 1, 'Kiste angekündigt');
  const d = room.airdrops[0];
  assert.equal(d.state, 0);
  assert.ok(Math.hypot(d.x - room.zone.to.cx, d.z - room.zone.to.cz) <= room.zone.to.r + 1, 'in der nächsten Zone');
  // Snapshot enthält die Kiste
  const sent = room.transport.sent;
  sent.length = 0;
  room.sendSnapshot();
  const ad = sent.find((m) => m.ev === 'state').args[0].ad;
  assert.equal(ad.length, 1);
  assert.equal(ad[0][0], d.id);
  // Landung
  room.time = d.land;
  room.tick(TICK_DT);
  assert.equal(d.state, 1);
  assert.ok(pointInsideCollider(room.world, d.x, d.z), 'gelandete Kiste ist ein Hindernis');
  // Öffnen mit E
  place(room, human, d.x + AIRDROP.half + 1.2, d.z);
  room.loot.clear();
  human.prevKeys = 0;
  room.applyInput(human, input(KEY.USE), TICK_DT);
  assert.equal(d.state, 2, 'geöffnet');
  const items = [...room.loot.values()];
  const weapons = items.filter((it) => it.t === 'weapon');
  assert.ok(weapons.length >= 1 && weapons.every((it) => it.r === 3), 'legendäre Waffen');
  assert.ok(items.some((it) => it.t === 'vest' && it.r === 3));
  assert.ok(items.some((it) => it.t === 'helmet' && it.r === 3));
  assert.ok(items.some((it) => it.t === 'medkit'));
  assert.ok(items.some((it) => it.t === 'potion'));
  // Zweimal öffnen geht nicht (E nimmt dann höchstens eine Waffe auf)
  const n = [...room.loot.values()].filter((it) => it.t !== 'weapon').length;
  room.applyInput(human, input(0), TICK_DT);
  room.applyInput(human, input(KEY.USE), TICK_DT);
  assert.equal([...room.loot.values()].filter((it) => it.t !== 'weapon').length, n);
  // Nächste Kiste kommt nach AIRDROP.every
  assert.ok(Math.abs(room.nextAirdropAt - (d.t0 + AIRDROP.every)) < 1e-6);
});

test('Server: Versorgungskisten in allen Karten finden einen Platz', () => {
  for (const map of ['bergtal', 'kirschhof', 'tokio']) {
    for (const seed of [1, 2, 3]) {
      const { room } = startRoom({ map, seed });
      for (let i = 0; i < airdropCount(room.map); i++) {
        const d = room.spawnAirdrop();
        assert.ok(d, `${map}/${seed}: Kiste ${i + 1}`);
        assert.ok(!pointInsideCollider(room.world, d.x, d.z, 2), 'frei');
        assert.ok(d.y > -2.6, 'nicht im Wasser');
      }
      assert.equal(room.airdropsLeft, 0);
    }
  }
});

test('KI: heilt in Ruhe, sammelt Ausrüstung und läuft zur Versorgungskiste', () => {
  const { room, human } = startRoom({ players: 3 });
  const bot = [...room.players.values()].find((p) => p !== human);
  const { BotBrain } = { BotBrain: bot.brain.constructor };
  bot.brain = new BotBrain(room, bot, () => 0.3);
  place(room, human, -room.world.half + 20, -room.world.half + 20);
  const spot = openSpot(room.world);
  place(room, bot, spot.x, spot.z);
  bot.hp = 40;
  bot.heals = [2, 1, 0];
  bot.brain.calm = 5;
  const out = bot.brain.think(TICK_DT);
  assert.equal(out.h, 2, 'Medikit bei wenig LP');
  assert.equal(out.k & KEY.SPRINT, 0, 'nicht sprinten beim Heilen');
  // Ausrüstung als Ziel
  room.loot.clear();
  const v = room.addLoot({ t: 'vest', r: 2, x: bot.x + 10, z: bot.z });
  bot.brain.goal = null;
  bot.brain.planLoot();
  assert.equal(bot.brain.goalItem, v);
  // Gelandete Kiste in der Nähe
  room.airdrops = [{ id: 1, x: bot.x + 30, y: bot.y, z: bot.z, t0: 0, land: 0, state: 1, openT: 0 }];
  bot.brain.dropInterest.set(1, true);
  bot.brain.goal = null;
  assert.ok(bot.brain.planAirdrop());
  assert.equal(bot.brain.goalDrop.id, 1);
});

test('Eingabe: Heil-Item h wird geprüft', () => {
  assert.equal(sanitizeInput({ s: 1, k: 0, y: 0, p: 0, h: 2 }).h, 2);
  assert.equal(sanitizeInput({ s: 1, k: 0, y: 0, p: 0, h: 9 }).h, 0);
  assert.equal(sanitizeInput({ s: 1, k: 0, y: 0, p: 0, h: '1' }).h, 0);
  assert.equal(sanitizeInput({ s: 1, k: 0, y: 0, p: 0 }).h, 0);
});
