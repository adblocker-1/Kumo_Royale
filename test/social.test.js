// Teamspiel und Soziales (1.41.0): Teams mit Partys, Chat, Markierungen, private Lobbys, Party, Freundesliste.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TICK_DT } from '../shared/constants.js';
import { teamForIndex } from '../shared/teams.js';
import {
  arrangeTeams, sanitizeChat, sanitizePartyCode, randomCode, partyFitsMode, TokenBucket,
  CHAT_MAX, CHAT_BURST, PING_BURST, PARTY_MAX, PARTY_CODE_ALPHABET,
} from '../shared/social.js';
import { Room, PRIVATE_LOBBY_SECONDS } from '../server/game/Room.js';
import { RoomManager } from '../server/game/RoomManager.js';
import { Social } from '../server/social.js';
import { openDatabase, FRIEND_REQUESTS_MAX } from '../server/db.js';
import { nameKey } from '../server/auth.js';
import { rayOffset, pickPingTarget, lootName } from '../client/src/pings.js';
import { createWorld } from '../shared/world.js';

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

const sock = (id, extra = {}) => ({ id, data: { ip: '10.9.0.1', guestName: `Guest${id}`, ...extra }, join() {}, leave() {}, emit() {} });

function tempDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kumo-sozial-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'test.sqlite');
}

function makeRoom(opts = {}) {
  const transport = fakeTransport();
  const room = new Room({
    id: 'R-1', mode: 'multi', code: null, maxPlayers: 16, lobbyWait: 30, teamSize: 4, transport,
    db: { recordMatch() {} }, log: silent, seed: 5, map: 'kirschhof', ...opts,
  });
  return { room, transport };
}

function runUntilPlaying(room) {
  for (let i = 0; i < 30 * 60 && room.state !== 'playing'; i++) room.tick(TICK_DT);
  assert.equal(room.state, 'playing');
}

// ---------- Teams mit Partys ----------

test('Teams ohne Partys: wie bisher in Beitrittsreihenfolge', () => {
  const humans = Array.from({ length: 9 }, () => ({ party: null }));
  for (const size of [1, 2, 4]) {
    assert.deepEqual(arrangeTeams(humans, size), humans.map((_, i) => teamForIndex(i, size)));
  }
});

test('Party bleibt zusammen: drei Freunde nach zwei Einzelnen im Squad', () => {
  const h = [{ party: null }, { party: null }, { party: 'A' }, { party: 'A' }, { party: 'A' }, { party: null }, { party: null }];
  const teams = arrangeTeams(h, 4);
  assert.deepEqual(teams.slice(2, 5), [2, 2, 2], 'die Party teilt sich nicht auf');
  assert.deepEqual([teams[0], teams[1], teams[5], teams[6]], [1, 1, 1, 1], 'Einzelne füllen die Lücke in Team 1');
  // Zu wenige Teams oder zu große Party: null
  assert.equal(arrangeTeams(h, 4, 1), null);
  assert.equal(arrangeTeams([{ party: 'B' }, { party: 'B' }, { party: 'B' }], 2), null);
  // Solo: Party zählt nicht, jede Person für sich
  assert.deepEqual(arrangeTeams([{ party: 'A' }, { party: 'A' }], 1), [1, 2]);
  assert.equal(partyFitsMode(3, 2), false);
  assert.equal(partyFitsMode(3, 4), true);
  assert.equal(partyFitsMode(4, 1), true);
});

test('Raum: Party im selben Team, KI füllt alle Teams voll auf', () => {
  const { room } = makeRoom({ mode: 'single' });
  room.addHuman('s1', 'Einzel', 'aiko');
  room.addHuman('s0', 'Einzel2', 'aiko');
  room.addHuman('s2', 'Freund1', 'aiko', null, 'P');
  room.addHuman('s3', 'Freund2', 'aiko', null, 'P');
  room.addHuman('s4', 'Freund3', 'aiko', null, 'P');
  runUntilPlaying(room);
  const team = (name) => [...room.players.values()].find((p) => p.name === name).team;
  assert.equal(team('Freund1'), team('Freund2'));
  assert.equal(team('Freund1'), team('Freund3'));
  assert.notEqual(team('Einzel'), team('Freund1'));
  assert.equal(room.teamCount, 4);
  for (const members of room.teams.values()) assert.equal(members.length, 4, 'jedes Team ist voll');
  const info = room.lobbyInfo();
  assert.equal(info.players.find((p) => p.name === 'Freund1').party, 1);
  assert.equal(info.players.find((p) => p.name === 'Einzel').party, 0);
});

test('Raum: Beitritt einer Party nur, wenn ein Team genug Platz hat', () => {
  const { room } = makeRoom({ maxPlayers: 8, teamSize: 4 });
  room.addHuman('a', 'A', 'aiko');
  room.addHuman('b', 'B', 'aiko');
  room.addHuman('c', 'C', 'aiko');
  room.addHuman('d', 'D', 'aiko');
  room.addHuman('e', 'E', 'aiko');
  // Team 2 hat noch 3 Plätze: Party aus 3 passt, aus 4 nicht
  assert.equal(room.canJoin(3, 'X'), true);
  assert.equal(room.canJoin(4, 'X'), false);
  assert.equal(room.canJoin(1), true);
});

// ---------- Chat ----------

test('Chat säubern: Steuerzeichen, Leerraum, Länge', () => {
  assert.equal(sanitizeChat('  hallo \n\t welt  '), 'hallo welt');
  assert.equal(sanitizeChat('a\u202eb\u200bc'), 'a b c');
  assert.equal(sanitizeChat('   '), null);
  assert.equal(sanitizeChat(42), null);
  assert.equal(sanitizeChat('x'.repeat(500)).length, CHAT_MAX);
  assert.equal(sanitizeChat('<b>hi</b>'), '<b>hi</b>', 'HTML bleibt Text, der Client setzt nur textContent');
});

test('Chat: Lobby an alle, in der Partie nur ans eigene Team, Flutbegrenzung', () => {
  let now = 0;
  const { room, transport } = makeRoom({ mode: 'single', teamSize: 2, maxPlayers: 6, now: () => now });
  room.addHuman('s1', 'Ana', 'aiko', null, 'P');
  room.addHuman('s2', 'Ben', 'aiko', null, 'P');
  room.addHuman('s3', 'Cem', 'aiko');
  assert.equal(room.chat('s1', 'hallo lobby'), true);
  const lobbyMsgs = transport.sent.filter((m) => m.ev === 'chat');
  assert.deepEqual(lobbyMsgs.map((m) => m.to).sort(), ['s1', 's2', 's3']);
  assert.equal(lobbyMsgs[0].args[0].ch, 'lobby');
  runUntilPlaying(room);
  transport.sent.length = 0;
  room.chat('s1', 'team only');
  const teamMsgs = transport.sent.filter((m) => m.ev === 'chat');
  assert.deepEqual(teamMsgs.map((m) => m.to).sort(), ['s1', 's2'], 'Cem (anderes Team) liest nicht mit');
  assert.equal(teamMsgs[0].args[0].ch, 'team');
  // Flut: nach CHAT_BURST Nachrichten kommt eine Bremse, nach Wartezeit geht es weiter
  transport.sent.length = 0;
  let ok = 0;
  for (let i = 0; i < 10; i++) ok += room.chat('s3', `spam ${i}`) ? 1 : 0;
  assert.equal(ok, CHAT_BURST);
  assert.ok(transport.sent.some((m) => m.to === 's3' && m.args[0].ch === 'sys'));
  now += 5000;
  assert.equal(room.chat('s3', 'wieder da'), true);
  assert.equal(room.chat('nobody', 'x'), false);
});

// ---------- Markierungen ----------

test('Markierung: nur ans eigene Team, Ziele an ihrer echten Stelle, Fehler werden verworfen', () => {
  let now = 0;
  const { room, transport } = makeRoom({ mode: 'single', teamSize: 2, maxPlayers: 6, now: () => now });
  room.addHuman('s1', 'Ana', 'aiko', null, 'P');
  room.addHuman('s2', 'Ben', 'aiko', null, 'P');
  room.addHuman('s3', 'Cem', 'aiko');
  runUntilPlaying(room);
  const ana = room.bySocket.get('s1');
  const ben = room.bySocket.get('s2');
  const cem = room.bySocket.get('s3');
  for (const p of [ana, ben, cem]) {
    p.riding = false;
    p.gliding = false;
  }
  ana.x = 0; ana.z = 0;
  cem.x = 20; cem.y = 3; cem.z = 5;
  transport.sent.length = 0;
  const m = room.mark('s1', { k: 'enemy', t: cem.id, x: 999, y: 0, z: 999 });
  assert.ok(m);
  assert.equal(m.x, 20, 'Gegner an seiner echten Stelle, nicht an der vom Client');
  assert.equal(m.y, 4);
  const marks = transport.sent.filter((s) => s.ev === 'mark');
  assert.deepEqual(marks.map((s) => s.to), ['s2'], 'nur Teammitglieder (ohne sich selbst)');
  // Teammitglied als „Gegner“, unbekannte Beute, Unsinn: verworfen
  assert.equal(room.mark('s1', { k: 'enemy', t: ben.id }), null);
  assert.equal(room.mark('s1', { k: 'loot', t: 999999 }), null);
  assert.equal(room.mark('s1', { k: 'nuke', x: 0, y: 0, z: 0 }), null);
  assert.equal(room.mark('s1', { k: 'go', x: 'a', y: 0, z: 0 }), null);
  assert.equal(room.mark('s1', { k: 'go', x: 1e9, y: 0, z: 0 }), null);
  // Beute: Position vom Server
  const it = [...room.loot.values()].find((l) => Math.hypot(l.x, l.z) < 500);
  const lm = room.mark('s1', { k: 'loot', t: it.id });
  assert.equal(lm.x, Math.round(it.x * 100) / 100);
  // Flutbegrenzung
  now += 10000;
  let ok = 0;
  for (let i = 0; i < 10; i++) ok += room.mark('s1', { k: 'go', x: 1, y: 1, z: 1 }) ? 1 : 0;
  assert.equal(ok, PING_BURST);
  // Ausgeschieden: keine Markierungen mehr
  now += 10000;
  ana.alive = false;
  assert.equal(room.mark('s1', { k: 'go', x: 1, y: 1, z: 1 }), null);
});

test('Markierung im Solo geht nicht über den Server', () => {
  const { room, transport } = makeRoom({ mode: 'single', teamSize: 1, maxPlayers: 4 });
  room.addHuman('s1', 'Ana', 'aiko');
  runUntilPlaying(room);
  transport.sent.length = 0;
  assert.equal(room.mark('s1', { k: 'go', x: 1, y: 1, z: 1 }), null);
  assert.equal(transport.sent.filter((s) => s.ev === 'mark').length, 0);
});

test('Ping-Ziel im Client: Gegner vor Beute vor Ort, nichts hinter Wänden', () => {
  const world = createWorld(3, 'kirschhof');
  const V = (x, y, z) => ({ x, y, z });
  assert.deepEqual(rayOffset(V(0, 0, 0), V(1, 0, 0), V(5, 2, 0)), { along: 5, off: 2 });
  const y0 = world.heightAt(0, 0) + 1.6;
  const origin = V(0, y0, 0);
  const dir = V(0, -0.2, -1);
  const len = Math.hypot(dir.x, dir.y, dir.z);
  dir.x /= len; dir.y /= len; dir.z /= len;
  const enemy = { id: 2, alive: true, inView: true, pos: V(dir.x * 8, y0 + dir.y * 8 - 0.9, dir.z * 8) };
  const players = new Map([[1, { id: 1, alive: true, inView: true, pos: V(0, 0, 0) }], [2, enemy]]);
  const loot = new Map([[7, { data: { i: 7, t: 'medkit', x: dir.x * 4, y: y0 + dir.y * 4 - 0.35, z: dir.z * 4 } }]]);
  const ctx = { world, origin, dir, players, myId: 1, mates: new Set(), loot, vehicles: new Map() };
  assert.equal(pickPingTarget(ctx)?.k, 'enemy');
  // Teammitglied wird nicht als Gegner markiert
  assert.equal(pickPingTarget({ ...ctx, mates: new Set([2]) })?.k, 'loot');
  assert.equal(lootName(loot.get(7).data), 'Medkit');
  const ground = pickPingTarget({ ...ctx, players: new Map(), loot: new Map() });
  assert.equal(ground?.k, 'go');
  assert.ok(Math.abs(ground.y - world.heightAt(ground.x, ground.z)) < 0.5, 'Ort liegt auf dem Boden');
  // In den Himmel: nichts zu markieren
  assert.equal(pickPingTarget({ ...ctx, dir: V(0, 1, 0), players: new Map(), loot: new Map() }), null);
});

// ---------- Private Lobbys ----------

test('Private Lobby: kein Startzähler, nur die gastgebende Person startet und ändert Karte/Modus', () => {
  const { room } = makeRoom({ code: 'ABC234', teamSize: 1, maxPlayers: 32 });
  room.addHuman('host', 'Host', 'aiko');
  room.addHuman('gast', 'Gast', 'aiko');
  assert.equal(room.lobbyInfo().private, true);
  for (let i = 0; i < 30 * 120; i++) room.tick(TICK_DT);
  assert.equal(room.state, 'lobby', 'wartet auch nach 2 Minuten noch');
  assert.equal(room.configure('gast', { map: 'tokio', team: 4 }).ok, false);
  assert.equal(room.configure('host', { map: 'tokio', team: 4 }).ok, true);
  assert.equal(room.map.id, 'tokio');
  assert.equal(room.teamSize, 4);
  assert.equal(room.maxPlayers, 100);
  assert.equal(room.startNow('gast'), false);
  assert.equal(room.startNow('host'), true);
  runUntilPlaying(room);
  assert.equal(room.players.size, 100);
  assert.equal(room.configure('host', { map: 'bergtal', team: 1 }).ok, false, 'nach dem Start nicht mehr');
});

test('Private Lobby schließt nach langer Wartezeit', () => {
  const { room } = makeRoom({ code: 'ABC234', teamSize: 1, maxPlayers: 32 });
  room.addHuman('host', 'Host', 'aiko');
  room.lobbyAge = PRIVATE_LOBBY_SECONDS - 0.01;
  room.tick(TICK_DT);
  assert.equal(room.state, 'closed');
});

test('Private Lobby: Modus nur wechselbar, wenn alle Partys passen', () => {
  const { room } = makeRoom({ code: 'ABC234', teamSize: 4, maxPlayers: 32 });
  room.addHuman('h', 'Host', 'aiko', null, 'P');
  room.addHuman('a', 'A', 'aiko', null, 'P');
  room.addHuman('b', 'B', 'aiko', null, 'P');
  const res = room.configure('h', { map: 'kirschhof', team: 2 });
  assert.equal(res.ok, false);
  assert.match(res.error, /party/i);
});

// ---------- Gemeinsam beitreten ----------

function manager() {
  const m = new RoomManager({ io: null, db: null, log: silent, config: { maxRooms: 50, maxRoomsPerIp: 20, lobbyWaitSeconds: 30 } });
  return m;
}

test('Party tritt gemeinsam bei: öffentliches Squad, Teams und Fehler bei zu großer Party', () => {
  const m = manager();
  const a = sock('a');
  const b = sock('b');
  const c = sock('c');
  const res = m.joinGroup([{ socket: a, character: 'aiko' }, { socket: b, character: 'ren' }, { socket: c }], { mode: 'multi', map: 'kirschhof', team: 4 }, 'P1');
  assert.ok(res.every((r) => r.ok));
  assert.equal(new Set(res.map((r) => r.room)).size, 1);
  const room = m.roomOf(a);
  assert.equal(room.humans.length, 3);
  assert.deepEqual(room.humanTeams(), [1, 1, 1]);
  // Fremder Einzelner landet im freien Platz von Team 1
  const solo = m.join(sock('d'), { mode: 'multi', map: 'kirschhof', team: 4 });
  assert.equal(solo.room, room.id);
  assert.deepEqual(room.humanTeams(), [1, 1, 1, 1]);
  // Drei Freunde im Duo: abgelehnt, niemand ist irgendwo beigetreten
  const x = sock('x');
  const y = sock('y');
  const z = sock('z');
  const bad = m.joinGroup([{ socket: x }, { socket: y }, { socket: z }], { mode: 'multi', map: 'kirschhof', team: 2 }, 'P2');
  assert.ok(bad.every((r) => !r.ok && /too many for Duo/.test(r.error)));
  assert.equal(m.roomOf(x), null);
});

test('Party: neue private Lobby mit Code, Freunde kommen per Code dazu', () => {
  const m = manager();
  const a = sock('a');
  const [res] = m.joinGroup([{ socket: a }], { mode: 'multi', map: 'bergtal', team: 2, private: true });
  assert.ok(res.ok);
  assert.match(res.code, /^[A-Z0-9]{6}$/);
  assert.equal(res.lobby.private, true);
  const other = m.join(sock('b'), { mode: 'multi', code: res.code, map: 'tokio', team: 1 });
  assert.equal(other.room, res.room, 'Code führt in dieselbe Lobby');
  assert.equal(other.map, 'bergtal', 'Karte bestimmt die Lobby');
  // Zweite neue private Lobby bekommt einen anderen Code
  const [res2] = m.joinGroup([{ socket: sock('c') }], { mode: 'multi', private: true });
  assert.notEqual(res2.code, res.code);
});

test('Party: wer noch lebend in einer Partie ist, wird nicht mitgenommen', () => {
  const m = manager();
  const busy = sock('busy');
  const r = m.join(busy, { mode: 'single', map: 'kirschhof', team: 1 });
  const room = m.rooms.get(r.room);
  runUntilPlaying(room);
  const res = m.joinGroup([{ socket: sock('lead') }, { socket: busy }], { mode: 'multi', map: 'kirschhof', team: 2 }, 'P');
  assert.ok(!res[0].ok);
  assert.match(res[0].error, /still playing/);
  assert.equal(m.statusOf(busy), 'match');
  // Ausgeschieden (Zuschauen) zählt nicht: dann geht es
  room.bySocket.get('busy').alive = false;
  assert.equal(m.statusOf(busy), 'watching');
  const ok = m.joinGroup([{ socket: sock('lead') }, { socket: busy }], { mode: 'multi', map: 'kirschhof', team: 2 }, 'P');
  assert.ok(ok.every((x) => x.ok));
  assert.equal(m.statusOf(busy), 'lobby');
});

// ---------- Party und Freundesliste (Server) ----------

async function socialSetup(t) {
  const db = await openDatabase(tempDb(t), silent);
  t.after(() => db.close());
  const accounts = {};
  for (const n of ['Felix', 'Mika', 'Ren', 'Yuna']) accounts[n] = db.createAccount(n, nameKey(n), 'scrypt$x');
  const sent = [];
  const mgr = manager();
  const social = new Social({ db, manager: mgr, log: silent, send: (sid, ev, data) => sent.push({ sid, ev, data }) });
  const connect = (id, name) => {
    const s = sock(id);
    const c = social.connect(s, name ? accounts[name] : null);
    return { s, c };
  };
  return { db, social, sent, connect, mgr, accounts };
}

test('Freundesliste: Anfrage, Annehmen, gegenseitige Anfrage, Ablehnen, Entfernen', async (t) => {
  const { db, social, sent, connect, accounts } = await socialSetup(t);
  const felix = connect('f', 'Felix');
  const mika = connect('m', 'Mika');
  const guest = connect('g', null);
  assert.equal(social.addFriend(guest.c, { name: 'Felix' }).ok, false, 'Gäste haben keine Freundesliste');
  assert.equal(social.addFriend(felix.c, { name: 'Niemand' }).ok, false);
  assert.equal(social.addFriend(felix.c, { name: 'felix' }).ok, false, 'sich selbst nicht');
  const r = social.addFriend(felix.c, { name: 'mika' });
  assert.equal(r.ok, true);
  assert.match(r.text, /sent to Mika/);
  assert.ok(sent.some((x) => x.sid === 'm' && x.ev === 'social:notice'));
  assert.deepEqual(social.friendsPayload(accounts.Mika.id).incoming, ['Felix']);
  assert.equal(social.addFriend(felix.c, { name: 'Mika' }).ok, false, 'doppelt');
  assert.equal(social.acceptFriend(mika.c, { name: 'Felix' }).ok, true);
  const list = social.friendsPayload(accounts.Felix.id);
  assert.deepEqual(list.friends, [{ name: 'Mika', status: 'menu' }]);
  // Gegenseitige Anfrage = sofort befreundet
  const ren = connect('r', 'Ren');
  social.addFriend(ren.c, { name: 'Felix' });
  assert.match(social.addFriend(felix.c, { name: 'Ren' }).text, /now friends/);
  // Ablehnen und zurückziehen
  social.addFriend(felix.c, { name: 'Yuna' });
  assert.deepEqual(social.friendsPayload(accounts.Felix.id).outgoing, ['Yuna']);
  assert.equal(social.declineFriend(felix.c, { name: 'Yuna' }).ok, true);
  assert.deepEqual(db.friendRequests(accounts.Yuna.id).incoming, []);
  // Offline-Status und Entfernen
  social.disconnect(mika.s);
  assert.equal(social.friendsPayload(accounts.Felix.id).friends.find((f) => f.name === 'Mika').status, 'offline');
  assert.equal(social.removeFriend(felix.c, { name: 'Mika' }).ok, true);
  assert.deepEqual(social.friendsPayload(accounts.Felix.id).friends.map((f) => f.name), ['Ren']);
});

test('Freundesliste: Obergrenze offener Anfragen', async (t) => {
  const db = await openDatabase(tempDb(t), silent);
  t.after(() => db.close());
  const me = db.createAccount('Viel', nameKey('Viel'), 'x');
  for (let i = 0; i < FRIEND_REQUESTS_MAX; i++) {
    const o = db.createAccount(`Ziel${i}`, nameKey(`Ziel${i}`), 'x');
    assert.equal(db.requestFriend(me.id, o.id), 'sent');
  }
  const last = db.createAccount('Zuviel', nameKey('Zuviel'), 'x');
  assert.equal(db.requestFriend(me.id, last.id), 'limit');
  // Annehmen einer eingehenden Anfrage geht trotzdem
  db.requestFriend(last.id, me.id);
  assert.equal(db.acceptFriend(me.id, last.id), 'accepted');
});

test('Party: gründen, per Code beitreten, Führung, Entfernen, voll, Chat', async (t) => {
  const { social, sent, connect } = await socialSetup(t);
  const a = connect('a', 'Felix');
  const b = connect('b', null);
  const res = social.createParty(a.c);
  assert.ok(res.ok);
  const code = res.party.code;
  for (const ch of code) assert.ok(PARTY_CODE_ALPHABET.includes(ch));
  assert.equal(social.joinParty(b.c, { code: 'XXXXX' }).ok, false);
  assert.equal(social.joinParty(b.c, { code: code.toLowerCase() }).ok, true, 'Code ohne Groß/Klein');
  let party = social.partyOf(a.s);
  assert.equal(party.members.length, 2);
  assert.equal(social.partyClients(party)[0].sid, 'a', 'Führung zuerst');
  // Nur die Führung darf entfernen oder abgeben
  assert.equal(social.kick(b.c, { id: a.c.id }).ok, false);
  assert.equal(social.promote(a.c, { id: b.c.id }).ok, true);
  assert.equal(party.leader, 'b');
  // Chat an alle Mitglieder
  sent.length = 0;
  social.partyChat(a.c, { text: ' hi ' });
  assert.deepEqual(sent.filter((x) => x.ev === 'chat').map((x) => x.sid).sort(), ['a', 'b']);
  // Voll
  for (let i = 0; i < PARTY_MAX - 2; i++) assert.ok(social.joinParty(connect(`x${i}`).c, { code }).ok);
  assert.equal(social.joinParty(connect('y').c, { code }).ok, false);
  // Führung geht: nächste Person führt; Entfernen
  social.disconnect(b.s);
  party = social.partyOf(a.s);
  assert.equal(party.leader, 'a');
  assert.equal(social.kick(a.c, { id: social.clients.get('x0').id }).ok, true);
  assert.equal(party.members.length, 2);
  social.leaveParty(a.c);
  social.leaveParty(social.clients.get('x1'));
  assert.equal(social.parties.size, 0, 'leere Party verschwindet');
  assert.ok(randomCode().length === 6 && sanitizePartyCode(randomCode()));
});

test('Einladungen: nur an Freunde, online; private Lobby muss offen sein', async (t) => {
  const { social, sent, connect, mgr } = await socialSetup(t);
  const felix = connect('f', 'Felix');
  const mika = connect('m', 'Mika');
  connect('y', 'Yuna');
  assert.equal(social.inviteToParty(felix.c, { name: 'Mika' }).ok, false, 'noch nicht befreundet');
  social.addFriend(felix.c, { name: 'Mika' });
  social.acceptFriend(mika.c, { name: 'Felix' });
  sent.length = 0;
  const r = social.inviteToParty(felix.c, { name: 'Mika' });
  assert.ok(r.ok, r.error);
  const inv = sent.find((x) => x.sid === 'm' && x.ev === 'party:invited');
  assert.equal(inv.data.from, 'Felix');
  assert.ok(social.partyOf(felix.s), 'Einladen gründet eine Party');
  assert.equal(social.joinParty(mika.c, { code: inv.data.code }).ok, true);
  // Private Lobby
  assert.equal(social.inviteToRoom(felix.c, { name: 'Mika' }).ok, false, 'ohne Lobby');
  mgr.join(felix.s, { mode: 'multi', private: true, map: 'tokio', team: 4 });
  sent.length = 0;
  assert.ok(social.inviteToRoom(felix.c, { name: 'Mika' }).ok);
  const ri = sent.find((x) => x.ev === 'room:invited');
  assert.equal(ri.data.map, 'tokio');
  assert.equal(ri.data.team, 4);
  assert.equal(ri.data.code, mgr.roomOf(felix.s).code);
});

test('Token-Eimer füllt sich mit der Zeit wieder', () => {
  let now = 0;
  const b = new TokenBucket(2, 1, () => now);
  assert.equal(b.take(), true);
  assert.equal(b.take(), true);
  assert.equal(b.take(), false);
  now = 1000;
  assert.equal(b.take(), true);
  assert.equal(b.take(), false);
});

test('KI im Team läuft zu einem markierten Ort', () => {
  const { room } = makeRoom({ mode: 'single', teamSize: 4, maxPlayers: 8, map: 'bergtal', seed: 21 });
  room.addHuman('s1', 'Ana', 'aiko');
  runUntilPlaying(room);
  const ana = room.bySocket.get('s1');
  const place = (p, x, z) => {
    p.riding = false;
    p.gliding = false;
    p.x = x;
    p.z = z;
    p.y = room.world.heightAt(x, z) + 0.02;
    p.vx = p.vz = p.vy = 0;
    p.onGround = true;
  };
  const mates = [...room.players.values()].filter((p) => p.isBot && p.team === ana.team);
  assert.equal(mates.length, 3);
  place(ana, 0, 0);
  mates.forEach((m, i) => place(m, 2 + i * 1.5, 2));
  // Gegner weit weg und eingefroren
  for (const p of room.players.values()) {
    if (p.team === ana.team) continue;
    place(p, 300, 300 + p.id * 3);
    p.brain.think = () => ({ k: 0, y: p.yaw, p: 0, w: -1 });
  }
  const target = { x: 0, z: -45 };
  const before = Math.hypot(mates[0].x - target.x, mates[0].z - target.z);
  assert.ok(room.mark('s1', { k: 'go', x: target.x, y: room.world.heightAt(target.x, target.z), z: target.z }));
  for (let i = 0; i < 30 * 8; i++) {
    room.queueInput('s1', { s: 1000 + i, k: 0, y: 0, p: 0, w: -1 });
    room.tick(TICK_DT);
  }
  const after = mates.map((m) => Math.hypot(m.x - target.x, m.z - target.z));
  assert.ok(Math.min(...after) < before - 20, `KI ist losgelaufen (vorher ${before.toFixed(1)} m, nachher ${after.map((d) => d.toFixed(1)).join(', ')} m)`);
});
