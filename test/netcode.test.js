// Netcode (1.22.0): gesammelte Eingaben, Uhrabgleich mit anpassbarem Puffer, kurze Fortschreibung,
// Ping-Messung und schlankere Snapshots (Ausgeschiedene nur kurz).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';
import { InputBatcher, INPUT_REPEAT, INPUT_BATCH_MAX } from '../client/src/net.js';
import {
  NetClock, SNAPSHOT_INTERVAL, MIN_DELAY, MAX_DELAY, MAX_EXTRAPOLATION, TELEPORT_DISTANCE,
  blendFactor, moveFactor, pickSnapshots, perfNetText,
} from '../client/src/netclock.js';
import { sanitizeInputBatch, INPUT_BATCH_LIMIT } from '../server/game/validation.js';
import { Room, OUT_VISIBLE_SECONDS } from '../server/game/Room.js';
import { KEY, TICK_DT, PROTOCOL_VERSION } from '../shared/constants.js';

const silent = { info() {}, warn() {}, error() {} };
const inp = (s, k = 0) => ({ s, k, y: 0, p: 0, w: -1 });

// ---------- Eingaben ----------

test('Eingaben: alle eines Bilds in einer Nachricht, die letzten zur Sicherheit wiederholt', () => {
  const b = new InputBatcher();
  assert.equal(b.take(), null, 'ohne neue Eingabe wird nichts gesendet');
  b.add(inp(1));
  b.add(inp(2));
  assert.deepEqual(b.take().list.map((i) => i.s), [1, 2]);
  b.add(inp(3));
  assert.deepEqual(b.take().list.map((i) => i.s), [1, 2, 3]);
  b.add(inp(4));
  // Höchstens INPUT_REPEAT alte Eingaben werden wiederholt
  assert.deepEqual(b.take().list.map((i) => i.s), [1, 2, 3, 4].slice(-(INPUT_REPEAT + 1)));
  assert.equal(b.take(), null);
});

test('Eingaben: nach einem langen Hänger höchstens INPUT_BATCH_MAX, die neuesten', () => {
  const b = new InputBatcher();
  for (let s = 1; s <= 25; s++) b.add(inp(s));
  const out = b.take();
  assert.equal(out.list.length, INPUT_BATCH_MAX);
  assert.equal(out.list.at(-1).s, 25);
  assert.equal(out.list[0].s, 25 - INPUT_BATCH_MAX + 1);
});

test('Eingaben: mit Schuss zuverlässig, reine Bewegung darf bei Stau entfallen', () => {
  const b = new InputBatcher();
  b.add(inp(1));
  assert.equal(b.take().reliable, false);
  b.add(inp(2, KEY.FIRE));
  b.add(inp(3));
  assert.equal(b.take().reliable, true);
  // Ein früherer Schuss, der nur wiederholt wird, macht die Nachricht nicht zuverlässig
  b.add(inp(4));
  assert.equal(b.take().reliable, false);
});

test('Eingaben: reset() trägt nichts in die nächste Partie', () => {
  const b = new InputBatcher();
  b.add(inp(500));
  b.take();
  b.reset();
  b.add(inp(1));
  assert.deepEqual(b.take().list.map((i) => i.s), [1]);
});

test('Server: gesammelte Eingaben prüfen und begrenzen', () => {
  assert.deepEqual(sanitizeInputBatch(null), []);
  assert.deepEqual(sanitizeInputBatch({ s: 1 }), []);
  const mixed = sanitizeInputBatch([inp(1), { s: -3 }, 'x', inp(2, KEY.FIRE | (1 << 30))]);
  assert.deepEqual(mixed.map((i) => i.s), [1, 2]);
  assert.equal(mixed[1].k & KEY.FIRE, KEY.FIRE);
  assert.equal(mixed[1].k & (1 << 30), 0, 'unbekannte Tastenbits fallen weg');
  const many = sanitizeInputBatch(Array.from({ length: 50 }, (_, i) => inp(i + 1)));
  assert.equal(many.length, INPUT_BATCH_LIMIT);
  assert.equal(many.at(-1).s, 50, 'die neuesten bleiben');
});

test('Server: wiederholte Eingaben werden nur einmal ausgeführt', () => {
  const room = new Room({ id: 'N1', mode: 'single', code: null, maxPlayers: 2, lobbyWait: 1, transport: { toRoom() {}, toSocket() {}, leaveRoom() {} }, db: null, log: silent, seed: 7, fillBots: false });
  room.addHuman('sock-1', 'Tester', 'aiko');
  for (let i = 0; i < 200 && room.state !== 'playing'; i++) room.tick(TICK_DT);
  assert.equal(room.state, 'playing');
  const p = room.bySocket.get('sock-1');
  const b = new InputBatcher();
  const seen = [];
  const orig = room.applyInput.bind(room);
  room.applyInput = (pl, i, dt) => {
    if (pl === p && i.s !== undefined) seen.push(i.s); // ohne Nummer: Leerlauf des Servers
    return orig(pl, i, dt);
  };
  let seq = 0;
  for (let frame = 0; frame < 20; frame++) {
    // Abwechselnd ein und zwei Eingaben pro Bild (wie bei 20–30 FPS)
    for (let n = 0; n < 1 + (frame % 2); n++) b.add(inp(++seq));
    for (const i of sanitizeInputBatch(b.take().list)) room.queueInput('sock-1', i);
    room.tick(TICK_DT);
  }
  for (let i = 0; i < 20; i++) room.tick(TICK_DT);
  assert.deepEqual(seen, Array.from({ length: seq }, (_, i) => i + 1), 'jede Eingabe genau einmal, in Reihenfolge');
  room.close('test');
});

test('Echte Verbindung: bei zwei Eingaben pro Bild kommt jede an (früher nur jede zweite)', async () => {
  const http = createServer();
  const srv = new Server(http);
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const port = http.address().port;
  const got = new Set();
  let oldWay = 0;
  srv.on('connection', (s) => {
    s.on('inputs', (list) => {
      for (const i of sanitizeInputBatch(list)) got.add(i.s);
    });
    s.on('input', () => oldWay++);
  });
  const c = connect(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
  await new Promise((r) => c.on('connect', r));
  const frame = () => new Promise((r) => setTimeout(r, 20));
  // Alter Weg zum Vergleich: zwei einzelne "volatile"-Nachrichten im selben Bild
  for (let f = 0; f < 40; f++) {
    c.volatile.emit('input', inp(1));
    c.volatile.emit('input', inp(2));
    await frame();
  }
  // Neuer Weg: eine Nachricht pro Bild
  const b = new InputBatcher();
  let seq = 0;
  for (let f = 0; f < 40; f++) {
    b.add(inp(++seq));
    b.add(inp(++seq, f % 7 === 0 ? KEY.FIRE : 0));
    const out = b.take();
    if (out.reliable) c.emit('inputs', out.list);
    else c.volatile.emit('inputs', out.list);
    await frame();
  }
  await new Promise((r) => setTimeout(r, 200));
  c.close();
  srv.close();
  assert.equal(got.size, seq, `alle ${seq} Eingaben angekommen`);
  assert.ok(oldWay < 80, `alter Weg verliert Eingaben (${oldWay} von 80 angekommen)`);
});

test('Protokoll 20: gesammelte Eingaben, Ping-Messung, Granaten, Magazine, Drachenhöhe, Klettern mit Sprungtaste, Markierungen, Chat, Party', () => {
  assert.equal(PROTOCOL_VERSION, 20);
});

// ---------- Uhr und Puffer ----------

// Snapshots im Takt des Servers einspielen; late(i) = Verspätung von Paket i in Sekunden
function feed(clock, count, late = () => 0, start = 100, localStart = 5) {
  for (let i = 0; i < count; i++) {
    const t = start + i * SNAPSHOT_INTERVAL;
    clock.onSnapshot(t, localStart + i * SNAPSHOT_INTERVAL + late(i));
    clock.update(SNAPSHOT_INTERVAL);
  }
}

test('Uhr: ruhiges Netz ergibt kleinen Puffer und exakten Versatz', () => {
  const c = new NetClock();
  feed(c, 200);
  assert.ok(Math.abs(c.offset - 95) < 1e-6);
  assert.equal(c.jitter, 0);
  assert.equal(c.targetDelay, MIN_DELAY);
  assert.ok(Math.abs(c.delay - MIN_DELAY) < 0.01, `Puffer ${c.delay}`);
  assert.ok(c.delay < 0.15, 'kürzer als der alte feste Puffer');
});

test('Uhr: verspätete Pakete verschieben die Uhr nicht, der Puffer wächst', () => {
  const c = new NetClock();
  feed(c, 60);
  // Jedes fünfte Paket 90 ms zu spät
  feed(c, 60, (i) => (i % 5 === 0 ? 0.09 : 0), 100 + 60 * SNAPSHOT_INTERVAL, 5 + 60 * SNAPSHOT_INTERVAL);
  assert.ok(Math.abs(c.offset - 95) < 0.005, `Versatz ${c.offset}`);
  assert.ok(Math.abs(c.jitter - 0.09) < 1e-6);
  assert.ok(c.delay >= SNAPSHOT_INTERVAL + 0.09, `Puffer ${c.delay} deckt die Verspätung`);
  assert.ok(c.delay <= MAX_DELAY);
});

test('Uhr: Puffer wächst schnell und sinkt langsam', () => {
  const c = new NetClock();
  feed(c, 60);
  const calm = c.delay;
  feed(c, 3, (i) => (i === 1 ? 0.2 : 0), 100 + 60 * SNAPSHOT_INTERVAL, 5 + 60 * SNAPSHOT_INTERVAL);
  for (let i = 0; i < 6; i++) c.update(1 / 60);
  assert.ok(c.delay > calm + 0.15, `nach 0,1 s schon ${c.delay}`);
  const high = c.delay;
  // Nach dem Ende des Fensters wieder ruhig: Puffer sinkt, aber gemächlich
  feed(c, 60, () => 0, 100 + 63 * SNAPSHOT_INTERVAL, 5 + 63 * SNAPSHOT_INTERVAL);
  assert.ok(c.jitter < 1e-9);
  assert.ok(c.delay < high && c.delay > MIN_DELAY, `sinkt langsam: ${c.delay}`);
});

test('Uhr: Puffer nie über MAX_DELAY, großer Sprung setzt neu auf', () => {
  const c = new NetClock();
  feed(c, 60, (i) => (i % 2 ? 0.8 : 0));
  for (let i = 0; i < 120; i++) c.update(1 / 60);
  assert.equal(c.delay, MAX_DELAY);
  c.onSnapshot(500, 5);
  assert.equal(c.offset, 495);
  assert.equal(c.jitter, 0);
  c.reset();
  assert.equal(c.offset, null);
  assert.equal(c.serverNow(3), 3);
});

test('Darstellungszeit folgt der Serverzeit minus Puffer', () => {
  const c = new NetClock();
  feed(c, 100);
  const now = 5 + 99 * SNAPSHOT_INTERVAL;
  assert.ok(Math.abs(c.serverNow(now) - (100 + 99 * SNAPSHOT_INTERVAL)) < 1e-6);
  assert.ok(Math.abs(c.renderTime(now) - (c.serverNow(now) - c.delay)) < 1e-9);
});

// ---------- Überblenden und Fortschreiben ----------

test('Überblenden: zwischen zwei Snapshots 0–1, bei Verspätung kurz weiter', () => {
  assert.equal(blendFactor(1, 2, 1.5), 0.5);
  assert.equal(blendFactor(1, 2, 0.5), 0);
  assert.equal(blendFactor(1, 1, 5), 1);
  const dt = SNAPSHOT_INTERVAL;
  assert.ok(Math.abs(blendFactor(0, dt, dt + 0.05) - (1 + 0.05 / dt)) < 1e-9, 'fortgeschrieben');
  assert.ok(Math.abs(blendFactor(0, dt, dt + 1) - (1 + MAX_EXTRAPOLATION / dt)) < 1e-9, 'begrenzt');
});

test('Fortschreiben: nicht bei Sprüngen (Absprung, Wiederbeleben an anderer Stelle)', () => {
  const dt = SNAPSHOT_INTERVAL;
  assert.ok(moveFactor(0, dt, dt + 0.05, 0, 0, 0.6, 0) > 1);
  assert.equal(moveFactor(0, dt, dt + 0.05, 0, 0, TELEPORT_DISTANCE + 1, 0), 1);
  assert.equal(moveFactor(0, dt, dt / 2, 0, 0, 100, 0), 0.5, 'Überblenden bleibt unberührt');
});

test('Snapshot-Wahl: passendes Paar, am Ende die beiden neuesten', () => {
  const snaps = [{ t: 1 }, { t: 2 }, { t: 3 }];
  assert.equal(pickSnapshots([], 1), null);
  assert.deepEqual(pickSnapshots([{ t: 1 }], 5).map((s) => s.t), [1, 1]);
  assert.deepEqual(pickSnapshots(snaps, 1.5).map((s) => s.t), [1, 2]);
  assert.deepEqual(pickSnapshots(snaps, 2).map((s) => s.t), [2, 3]);
  assert.deepEqual(pickSnapshots(snaps, 3.2).map((s) => s.t), [2, 3]);
  assert.deepEqual(pickSnapshots(snaps, 0.5).map((s) => s.t), [1, 1]);
});

test('Netzanzeige: Ping, Schwankung und Puffer in ms', () => {
  assert.equal(perfNetText(null, null), 'Ping –');
  assert.equal(perfNetText(37.6, null), 'Ping 38 ms');
  assert.equal(perfNetText(20, { jitter: 0.0123, delay: 0.1 }), 'Ping 20 ms · jitter 12 ms · buffer 100 ms');
});

// ---------- Snapshots ----------

test('Snapshot: Ausgeschiedene nur kurz, man selbst immer', () => {
  const sent = [];
  const transport = { toRoom() {}, toSocket: (to, ev, ...args) => sent.push({ to, ev, args }), leaveRoom() {} };
  const room = new Room({ id: 'N2', mode: 'single', code: null, maxPlayers: 12, lobbyWait: 1, transport, db: null, log: silent, seed: 11 });
  room.addHuman('sock-1', 'Tester', 'aiko');
  for (let i = 0; i < 200 && room.state !== 'playing'; i++) room.tick(TICK_DT);
  assert.equal(room.state, 'playing');
  const me = room.bySocket.get('sock-1');
  const bot = [...room.players.values()].find((p) => p.isBot);
  room.eliminate(bot, null, 'zone');
  const lastFor = () => sent.filter((m) => m.ev === 'state' && m.to === 'sock-1').at(-1).args[0];
  room.tick(TICK_DT);
  room.tick(TICK_DT);
  assert.ok(lastFor().p.some((e) => e[0] === bot.id), 'kurz nach dem Ausscheiden noch sichtbar (Figur liegt)');
  for (let i = 0; i < (OUT_VISIBLE_SECONDS + 1) * 30 && room.state === 'playing'; i++) room.tick(TICK_DT);
  if (room.state === 'playing') {
    const snap = lastFor();
    assert.ok(!snap.p.some((e) => e[0] === bot.id), 'später nicht mehr im Snapshot');
    assert.ok(snap.r.some((e) => e[0] === bot.id && e[1] === 0), 'aber weiter in der Übersicht');
  }
  // Selbst ausgeschieden: der eigene Eintrag bleibt (Zuschauer-Kamera)
  room.eliminate(me, null, 'zone');
  for (let i = 0; i < (OUT_VISIBLE_SECONDS + 1) * 30 && room.state === 'playing'; i++) room.tick(TICK_DT);
  if (room.state === 'playing') assert.ok(lastFor().p.some((e) => e[0] === me.id));
  room.close('test');
});
