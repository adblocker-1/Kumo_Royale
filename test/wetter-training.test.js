// Tageszeit, Wetter und Trainingsplatz (1.44.0)
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchConditions, sanitizeConditions, sightFactor, conditionsLabel, conditionsAnnouncement, TIMES, WEATHERS, CLEAR_DAY } from '../shared/conditions.js';
import { MAP_IDS, getMap } from '../shared/maps.js';
import { createWorld, raycastWorld, pointInsideCollider, hasLineOfSight } from '../shared/world.js';
import { RANGE_TARGETS, RANGE_SPAWN, RANGE_LANE, rackSpots, targetSpot, TARGET_RESPAWN, RACK_RESPAWN } from '../shared/training.js';
import { Room } from '../server/game/Room.js';
import { sanitizeMode } from '../server/game/validation.js';
import { RoomManager } from '../server/game/RoomManager.js';
import { KEY, TICK_DT, EYE_HEIGHT } from '../shared/constants.js';
import { atmosphere, lightningCurve } from '../client/src/scene/weather.js';
import { TrainingStats, trainingKey, nextOf } from '../client/src/training.js';
import * as THREE from 'three';

const silent = { info() {}, warn() {}, error() {} };

function trainingRoom() {
  const events = [];
  const transport = {
    toRoom: (id, ev, data) => events.push({ ev, data }),
    toSocket: (sid, ev, data) => events.push({ ev, data, sid }),
    leaveRoom() {},
  };
  const room = new Room({ id: 'T-test', mode: 'training', map: 'training', maxPlayers: 1, lobbyWait: 5, transport, db: null, log: silent, fillBots: false });
  const me = room.addHuman('s1', 'Felix', 'yuna');
  let seq = 0;
  const step = (input = {}) => {
    room.queueInput('s1', { s: ++seq, k: 0, y: me.yaw, p: 0, w: -1, ...input });
    room.tick(TICK_DT);
  };
  for (let i = 0; i < 40 && room.state !== 'playing'; i++) room.tick(TICK_DT);
  return { room, me, events, step };
}

test('Bedingungen: fest aus dem Seed, alle Arten kommen vor, Anteile ungefähr wie geplant', () => {
  assert.deepEqual(matchConditions(1234, 'bergtal'), matchConditions(1234, 'bergtal'));
  const n = 4000;
  const count = {};
  for (let s = 0; s < n; s++) {
    const c = matchConditions(s * 7919 + 13, 'tokio');
    assert.ok(TIMES.includes(c.time) && WEATHERS.includes(c.weather));
    count[c.time] = (count[c.time] || 0) + 1;
    count[c.weather] = (count[c.weather] || 0) + 1;
  }
  const share = (k) => count[k] / n;
  assert.ok(Math.abs(share('day') - 0.45) < 0.04, `Tag ${share('day')}`);
  assert.ok(Math.abs(share('night') - 0.2) < 0.04, `Nacht ${share('night')}`);
  assert.ok(Math.abs(share('clear') - 0.55) < 0.04, `klar ${share('clear')}`);
  assert.ok(Math.abs(share('fog') - 0.2) < 0.04, `Nebel ${share('fog')}`);
  assert.deepEqual(matchConditions(5, 'training'), CLEAR_DAY, 'Trainingsplatz startet bei Tag und klarem Himmel');
});

test('Bedingungen: unbekannte Werte fallen auf Tag/klar zurück, Texte und KI-Sicht', () => {
  assert.deepEqual(sanitizeConditions(null), { time: 'day', weather: 'clear' });
  assert.deepEqual(sanitizeConditions({ time: '__proto__', weather: 'snow' }), { time: 'day', weather: 'clear' });
  assert.equal(conditionsLabel({ time: 'night', weather: 'rain' }), 'Night · Rain');
  assert.equal(conditionsLabel({ time: 'day', weather: 'clear' }), 'Day');
  assert.equal(conditionsAnnouncement({ time: 'day', weather: 'fog' }), 'Thick fog, short sight');
  assert.equal(conditionsAnnouncement({ time: 'night', weather: 'clear' }), 'Night, moonlight only');
  assert.equal(sightFactor({ time: 'day', weather: 'clear' }), 1);
  assert.ok(sightFactor({ time: 'night', weather: 'clear' }) < 1);
  assert.ok(sightFactor({ time: 'day', weather: 'fog' }) < sightFactor({ time: 'day', weather: 'rain' }));
  assert.ok(sightFactor({ time: 'night', weather: 'fog' }) > 0.4, 'auch im Nebel bei Nacht sieht die KI noch etwas');
});

test('Partiestart schickt Tageszeit und Wetter mit, die KI-Sicht folgt ihnen', () => {
  const events = [];
  const transport = { toRoom() {}, toSocket: (sid, ev, data) => events.push({ ev, data }), leaveRoom() {} };
  // Einen Seed mit Nebel suchen
  let seed = 1;
  while (matchConditions(seed, 'kirschhof').weather !== 'fog') seed++;
  const room = new Room({ id: 'S-1', mode: 'single', map: 'kirschhof', maxPlayers: 8, lobbyWait: 5, transport, db: null, log: silent, seed });
  room.addHuman('s1', 'Felix', 'yuna');
  for (let i = 0; i < 120 && room.state !== 'playing'; i++) room.tick(TICK_DT);
  const start = events.find((e) => e.ev === 'matchStart').data;
  assert.deepEqual(start.cond, matchConditions(seed, 'kirschhof'));
  assert.equal(room.sight, sightFactor(start.cond));
  assert.ok(room.sight < 1);
  assert.ok(start.dragon, 'normale Partien starten weiter auf dem Drachen');
});

test('Trainingskarte: nicht in der Kartenwahl, flache Bahn, alle Ziele vom Start aus sichtbar', () => {
  assert.deepEqual(MAP_IDS, ['bergtal', 'kirschhof', 'tokio']);
  assert.equal(getMap('training').id, 'training');
  assert.equal(sanitizeMode('training'), 'training');
  assert.equal(sanitizeMode('anything'), 'single');
  const w = createWorld(42, 'training');
  const w2 = createWorld(42, 'training');
  assert.equal(w.colliders.length, w2.colliders.length);
  for (let z = RANGE_LANE.z - RANGE_LANE.hz; z <= RANGE_LANE.z + RANGE_LANE.hz; z += 8) {
    for (let x = -RANGE_LANE.hx; x <= RANGE_LANE.hx; x += 6.5) assert.ok(Math.abs(w.heightAt(x, z)) < 1e-9, `eben bei ${x}/${z}`);
  }
  const eye = w.heightAt(RANGE_SPAWN.x, RANGE_SPAWN.z) + EYE_HEIGHT;
  assert.ok(!pointInsideCollider(w, RANGE_SPAWN.x, RANGE_SPAWN.z, 0.6), 'Startpunkt frei');
  for (const t of RANGE_TARGETS) {
    const at = targetSpot(t);
    assert.ok(!pointInsideCollider(w, at.x, at.z, 0.6), `${t.name} steht frei`);
    const xs = t.move ? [at.x - t.move.amp, at.x, at.x + t.move.amp] : [at.x];
    for (const x of xs) {
      assert.ok(hasLineOfSight(w, RANGE_SPAWN.x, eye, RANGE_SPAWN.z, x, w.heightAt(x, at.z) + 1.3, at.z), `${t.name} vom Start aus sichtbar (x ${x})`);
    }
  }
  for (const s of rackSpots()) assert.ok(!pointInsideCollider(w, s.x, s.z, 0.5), `Waffenständer ${s.w} frei`);
  // Der Kletterturm ist da
  assert.ok(w.decor.some((d) => d.type === 'tower'));
});

test('Trainingsplatz: kein Drache, keine KI-Gegner, Zielfiguren und Waffenständer', () => {
  const { room, me, events } = trainingRoom();
  assert.equal(room.state, 'playing');
  const start = events.find((e) => e.ev === 'matchStart').data;
  assert.equal(start.mode, 'training');
  assert.equal(start.map, 'training');
  assert.equal(start.dragon, null);
  assert.deepEqual(start.cond, CLEAR_DAY);
  assert.equal(room.players.size, 1 + RANGE_TARGETS.length);
  assert.ok([...room.players.values()].every((p) => !p.brain), 'keine KI mit eigenem Willen');
  assert.ok(!me.riding && !me.gliding && me.onGround);
  assert.equal(me.z, RANGE_SPAWN.z);
  assert.equal(room.loot.size, rackSpots().length);
  assert.ok(rackSpots().some((s) => s.w === 'sniper' && s.r === 3));
  assert.ok(!rackSpots().some((s) => s.w === 'rocket' && s.r < 3), 'Panzerfaust nur legendär');
});

test('Trainingsplatz: Ziele fallen um und stehen wieder auf, Munition geht nie aus, die Partie endet nicht', () => {
  const { room, me, events, step } = trainingRoom();
  const target = [...room.players.values()].find((p) => p.name === '25 m');
  me.slots[1] = { w: 'rifle', r: 3, ammo: 30, mag: 30 };
  me.active = 1;
  const eye = me.y + EYE_HEIGHT;
  const aim = () => {
    const dx = target.x - me.x;
    const dz = target.z - me.z;
    return { y: Math.atan2(-dx, -dz), p: Math.atan2(target.y + 1.2 - eye, Math.hypot(dx, dz)) };
  };
  let t = 0;
  while (target.alive && t++ < 300) {
    const a = aim();
    step({ k: KEY.FIRE, y: a.y, p: a.p, w: 1 });
  }
  assert.equal(target.alive, false, 'Ziel fällt um');
  assert.equal(me.kills, 1);
  const feed = events.find((e) => e.ev === 'feed');
  assert.equal(feed.data.training, 1);
  assert.equal(feed.data.victim, '25 m');
  assert.ok(me.slots[1].ammo >= 900, 'Munition wird aufgefüllt');
  for (let i = 0; i < Math.ceil(TARGET_RESPAWN / TICK_DT) + 2; i++) step();
  assert.equal(target.alive, true, 'Ziel steht wieder');
  assert.equal(target.hp, target.maxHp);
  assert.equal(target.z, targetSpot(RANGE_TARGETS.find((d) => d.name === '25 m')).z);
  // Lange laufen lassen: keine Siegeszeitlupe, kein Ende
  for (let i = 0; i < 30 * 60; i++) step();
  assert.equal(room.state, 'playing');
  assert.equal(room.finale, null);
  assert.ok(!events.some((e) => e.ev === 'matchEnd' || e.ev === 'finale'));
});

test('Trainingsplatz: man selbst scheidet nicht aus, Lebenspunkte kommen zurück, laufende Ziele bewegen sich', () => {
  const { room, me, step } = trainingRoom();
  room.applyDamage(me, 5000, null, 'fall', false, 1);
  assert.equal(me.alive, true);
  assert.equal(me.hp, me.maxHp);
  room.applyDamage(me, 30, null, 'fall', false, 1);
  assert.ok(me.hp < me.maxHp);
  for (let i = 0; i < 4 * 30; i++) step();
  assert.equal(me.hp, me.maxHp, 'erholt sich nach kurzer Zeit');
  const mover = [...room.players.values()].find((p) => p.name === 'Moving 60 m');
  const xs = [];
  for (let i = 0; i < 18 * 30; i++) {
    step();
    xs.push(mover.x);
  }
  const span = Math.max(...xs) - Math.min(...xs);
  assert.ok(span > 20 && span <= 30.01, `läuft quer zur Bahn (${span.toFixed(1)} m)`);
  // Granaten sind immer voll
  assert.ok(me.gren[0] > 0 && me.gren[1] > 0);
});

test('Trainingsplatz: genommene Waffen liegen nach kurzer Zeit wieder im Ständer', () => {
  const { room, me, step } = trainingRoom();
  const spot = room.racks.find((s) => s.w === 'smg' && s.r === 0);
  const id = spot.id;
  me.x = spot.x;
  me.z = spot.z;
  step();
  assert.ok(!room.loot.has(id), 'beim Darüberlaufen aufgenommen');
  assert.ok(me.slots.some((s) => s && s.w === 'smg'));
  me.x = 0;
  me.z = 30;
  for (let i = 0; i < Math.ceil(RACK_RESPAWN / TICK_DT) + 3; i++) step();
  assert.ok(room.loot.has(spot.id) && spot.id !== id, 'wieder da');
  assert.equal(room.loot.get(spot.id).w, 'smg');
});

test('Trainingsplatz über den RoomManager: eigener Raum, allein, nicht im Matchmaking', () => {
  const sockets = [];
  const io = { to: () => ({ emit() {} }) };
  const transport = { toRoom() {}, toSocket() {}, leaveRoom() {} };
  const mgr = new RoomManager({ io, transport, db: null, log: silent, config: { maxRooms: 10, maxRoomsPerIp: 5, lobbyWaitSeconds: 5 } });
  const socket = (id) => {
    const s = { id, data: { ip: '1.2.3.4', guestName: `G${id}` }, join() {}, leave() {} };
    sockets.push(s);
    return s;
  };
  const a = mgr.join(socket('a'), { mode: 'training', map: 'tokio', team: 4 });
  assert.equal(a.ok, true);
  assert.equal(a.mode, 'training');
  assert.equal(a.map, 'training');
  assert.equal(a.team, 1);
  assert.equal(a.lobby.max, 1);
  assert.equal(a.lobby.bots, 0);
  const b = mgr.join(socket('b'), { mode: 'multi', map: 'kirschhof' });
  assert.notEqual(b.room, a.room, 'Mehrspieler landet nie auf dem Trainingsplatz');
});

test('Atmosphäre: jede Kombination ergibt gültige Werte, Nacht ist dunkler, Nebel dichter', () => {
  const base = {
    fog: new THREE.Color('#d9eaf3'), density: 0.00272, sun: new THREE.Color('#fff6e4'), sunI: 3.27,
    hemi: new THREE.Color('#e9f3ff'), hemiGround: new THREE.Color('#d8c7a4'), hemiI: 1.575,
    bounce: new THREE.Color('#bed9ff'), bounceI: 0.45, skyTop: new THREE.Color('#5fa8e8'), skyBottom: new THREE.Color('#cfe8f7'),
  };
  const all = [];
  for (const time of TIMES) for (const weather of WEATHERS) for (const smoky of [false, true]) {
    const A = atmosphere(base, { time, weather }, smoky);
    all.push(A);
    for (const k of ['sunI', 'hemiI', 'density', 'disc', 'moon', 'stars', 'haze', 'rangeK', 'mountainsK']) assert.ok(Number.isFinite(A[k]) && A[k] >= 0, `${time}/${weather}: ${k}`);
    for (const k of ['fog', 'sun', 'hemi', 'skyTop', 'skyBottom', 'hazeCol', 'waterLow', 'waterHigh']) {
      for (const v of [A[k].r, A[k].g, A[k].b]) assert.ok(Number.isFinite(v) && v >= 0 && v <= 1.5, `${time}/${weather}: ${k}`);
    }
    assert.ok(A.sunDir.y > 0, 'Sonne bzw. Mond steht über dem Horizont (Schatten)');
  }
  const day = atmosphere(base, { time: 'day', weather: 'clear' });
  const night = atmosphere(base, { time: 'night', weather: 'clear' });
  const fog = atmosphere(base, { time: 'day', weather: 'fog' });
  const rain = atmosphere(base, { time: 'day', weather: 'rain' });
  // Klarer Tag = bisheriges Bild
  assert.equal(day.sunI, base.sunI);
  assert.equal(day.density, base.density);
  assert.ok(day.fog.equals(base.fog));
  assert.ok(night.sunI < day.sunI * 0.5 && night.hemiI < day.hemiI);
  assert.equal(night.stars, 1);
  assert.equal(night.moon, 1);
  assert.ok(fog.density > day.density * 3);
  assert.ok(fog.rangeK < 1 && fog.mountainsK === 0);
  assert.equal(rain.rain, 1);
  assert.equal(day.rain, 0);
  // Halbe Sicht im Nebel zwischen 60 und 120 m
  const half = Math.sqrt(Math.log(2)) / fog.density;
  assert.ok(half > 60 && half < 120, `Nebel: halbe Sicht bei ${half.toFixed(0)} m`);
});

test('Blitz: kurz, hell, klingt ab', () => {
  assert.equal(lightningCurve(-0.1), 0);
  assert.ok(lightningCurve(0) > 0.9);
  assert.ok(lightningCurve(0.2) > 0.3, 'zweites Zucken');
  assert.ok(lightningCurve(0.6) < 0.1);
  assert.equal(lightningCurve(1), 0);
});

test('Trainingsplatz im Client: Tasten schalten Tageszeit und Wetter durch, Statistik zählt Treffer', () => {
  let c = { time: 'day', weather: 'clear' };
  const seen = new Set();
  for (let i = 0; i < TIMES.length; i++) {
    c = trainingKey('KeyN', c);
    seen.add(c.time);
  }
  assert.equal(seen.size, TIMES.length);
  assert.equal(c.time, 'day', 'einmal rum');
  assert.equal(trainingKey('KeyB', c).weather, 'rain');
  assert.equal(nextOf(WEATHERS, 'fog'), 'clear');
  assert.equal(trainingKey('KeyK', c), 'reset');
  assert.equal(trainingKey('KeyW', c), null);
  const st = new TrainingStats();
  const where = () => ({ name: '50 m', dist: 50.4 });
  st.onFx({ k: 't', s: 7, h: 1 }, 7, where);
  st.onFx({ k: 't', s: 7, h: 0 }, 7, where);
  st.onFx({ k: 't', s: 8, h: 1 }, 7, where); // fremder Schuss zählt nicht
  st.onFx({ k: 'h', a: 7, v: 3, d: 41, hs: 1 }, 7, where);
  assert.equal(st.shots, 2);
  assert.equal(st.hits, 1);
  assert.equal(st.heads, 1);
  assert.equal(st.damage, 41);
  assert.equal(st.accuracy, 50);
  assert.match(st.html({ time: 'night', weather: 'fog' }), /50 m · 41 · head/);
  assert.match(st.html({ time: 'night', weather: 'fog' }), /Night/);
  st.reset();
  assert.equal(st.shots + st.hits + st.damage, 0);
});
