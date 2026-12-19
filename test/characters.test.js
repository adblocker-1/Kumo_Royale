// Figuren-Attribute: jede Figur hat Vor- und Nachteile, der Server wendet sie an
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHARACTERS, characterStats, characterTraits, MAX_WEAPON_SLOTS } from '../shared/characters.js';
import { KEY, TICK_DT, SPRINT_SPEED, JUMP_SPEED } from '../shared/constants.js';
import { HEALS } from '../shared/gear.js';
import { stepPlayer } from '../shared/world.js';
import { Room } from '../server/game/Room.js';
import { sanitizeInput } from '../server/game/validation.js';
import { weaponStats } from '../shared/weapons.js';

const silent = { info() {}, warn() {}, error() {} };
const transport = { toRoom() {}, toSocket() {}, leaveRoom() {} };
const flat = () => ({ heightAt: () => 0, grid: new Map(), _stamp: 0, _query: [] });

test('Jede Figur hat mindestens einen Vorteil und einen Nachteil, Werte in sinnvollen Grenzen', () => {
  for (const c of CHARACTERS) {
    const s = characterStats(c.id);
    const traits = characterTraits(c.id);
    assert.ok(traits.some((t) => t.good), `${c.id}: kein Vorteil`);
    assert.ok(traits.some((t) => !t.good), `${c.id}: kein Nachteil`);
    assert.ok(s.hp >= 80 && s.hp <= 140, `${c.id}: ${s.hp} LP`);
    assert.ok(s.speed >= 0.9 && s.speed <= 1.12, `${c.id}: Tempo ${s.speed}`);
    assert.ok(s.slots >= 2 && s.slots <= MAX_WEAPON_SLOTS, `${c.id}: ${s.slots} Plätze`);
    // Sprinten muss weiter einen Slide auslösen können
    assert.ok(SPRINT_SPEED * s.speed > 7.2, `${c.id}: zu langsam für den Slide`);
  }
  // Unbekannte Figur: Standardwerte der ersten Figur
  assert.deepEqual(characterStats('gibtsnicht'), characterStats(CHARACTERS[0].id));
});

test('Tempo und Sprungkraft wirken in der gemeinsamen Bewegungsphysik', () => {
  const run = (id, keys, n) => {
    const p = { x: 0, y: 0, z: 0, vy: 0, onGround: true, gliding: false, stats: characterStats(id) };
    for (let i = 0; i < n; i++) stepPlayer(flat(), p, keys, 0, TICK_DT);
    return p;
  };
  const kaito = run('kaito', KEY.FWD | KEY.SPRINT, 15);
  const takeshi = run('takeshi', KEY.FWD | KEY.SPRINT, 15);
  assert.ok(Math.abs(-kaito.vz - SPRINT_SPEED * 1.1) < 1e-6);
  assert.ok(Math.abs(-takeshi.vz - SPRINT_SPEED * 0.92) < 1e-6);
  // Ohne Attribute (alte Zustände) bleibt alles beim Standard
  const plain = { x: 0, y: 0, z: 0, vy: 0, onGround: true, gliding: false };
  for (let i = 0; i < 15; i++) stepPlayer(flat(), plain, KEY.FWD | KEY.SPRINT, 0, TICK_DT);
  assert.equal(plain.vz, -SPRINT_SPEED);
  const aiko = run('aiko', KEY.JUMP, 1);
  const ren = run('ren', KEY.JUMP, 1);
  assert.ok(aiko.vy > ren.vy && ren.vy > JUMP_SPEED * 0.9);
});

test('Server: Lebenspunkte, Heilung und Waffenplätze je Figur', () => {
  const room = new Room({ id: 'C-1', mode: 'single', code: null, maxPlayers: 2, lobbyWait: 30, transport, db: null, log: silent, seed: 5 });
  const yuna = room.addHuman('s', 'Yuna', 'yuna');
  for (let i = 0; i < 4 * 30; i++) room.tick(TICK_DT);
  const takeshi = room.createPlayer({ name: 'T', character: 'takeshi', isBot: true, socketId: null });
  assert.equal(takeshi.hp, 130);
  assert.equal(takeshi.maxHp, 130);
  assert.equal(yuna.slots.length, 4);
  assert.equal(takeshi.slots.length, 3);

  // Yuna nimmt drei verschiedene Waffen automatisch auf, die vierte wird nicht mehr eingesammelt
  yuna.riding = false;
  yuna.gliding = false;
  yuna.alive = true;
  yuna.y = room.world.heightAt(yuna.x, yuna.z);
  room.loot.clear();
  for (const w of ['pistol', 'smg', 'rifle', 'shotgun']) room.addLoot({ t: 'weapon', w, r: 0, x: yuna.x, z: yuna.z });
  room.autoPickups();
  assert.deepEqual(yuna.slots.slice(1).map((s) => s.w).sort(), ['pistol', 'rifle', 'smg']);
  assert.equal(room.loot.size, 1);
  // Waffenwechsel auf Feld 4 ist erlaubt
  const inp = sanitizeInput({ s: 1, k: 0, y: 0, p: 0, w: 3 });
  assert.equal(inp.w, 3);
  room.applyInput(yuna, inp, TICK_DT);
  assert.equal(yuna.active, 3);

  // Heilung endet bei den maximalen Lebenspunkten der Figur (Verband benutzen: Eingabe h = 1)
  yuna.hp = 100 - HEALS.bandage.heal / 2;
  room.addLoot({ t: 'bandage', x: yuna.x, z: yuna.z });
  room.autoPickups();
  assert.equal(yuna.heals[0], HEALS.bandage.pickup);
  let seq = 2;
  room.applyInput(yuna, sanitizeInput({ s: seq++, k: 0, y: 0, p: 0, w: -1, h: 1 }), TICK_DT);
  for (let i = 0; i < Math.ceil(HEALS.bandage.time / TICK_DT) + 1; i++) room.applyInput(yuna, sanitizeInput({ s: seq++, k: 0, y: 0, p: 0, w: -1 }), TICK_DT);
  assert.equal(yuna.hp, 100);
  assert.equal(yuna.heals[0], HEALS.bandage.pickup - 1);
});

test('Server: Ren trifft mit der Klinge härter', () => {
  const room = new Room({ id: 'C-2', mode: 'single', code: null, maxPlayers: 2, lobbyWait: 30, transport, db: null, log: silent, seed: 6 });
  room.addHuman('s', 'Start', 'kaito');
  for (let i = 0; i < 4 * 30; i++) room.tick(TICK_DT);
  let x = 0;
  const hit = (id) => {
    x += 20;
    const a = room.createPlayer({ name: id, character: id, isBot: true, socketId: null });
    const v = room.createPlayer({ name: `${id}-ziel`, character: 'kaito', isBot: true, socketId: null });
    for (const q of [a, v]) Object.assign(q, { riding: false, gliding: false, alive: true, x, z: 0, y: room.world.heightAt(x, 0) });
    v.z = -1.5; // vor dem Angreifer (Blickrichtung -z)
    v.armor = 0;
    room.melee(a, weaponStats('blade', 0));
    return v.maxHp - v.hp;
  };
  assert.equal(hit('kaito'), 34);
  assert.equal(hit('ren'), 51);
});
