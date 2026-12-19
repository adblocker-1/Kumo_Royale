// Level, XP, Erfolge, Skins, Statistikseite, Ranked (Elo, Saisons) und Killcam-Daten (1.43.0)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { levelFromXp, xpToNext, xpForLevel, matchXp, newAchievements, ACHIEVEMENTS, LEVEL_CAP, legacyXp } from '../shared/progression.js';
import { CHARACTER_SKINS, WEAPON_SKINS, sanitizeSkins, skinUnlocked, skinnedCharacter, newlyUnlocked, randomBotSkins, characterSkin, weaponSkin } from '../shared/skins.js';
import { eloResults, seasonAt, seasonStartRating, tierFor, SEASON_EPOCH, SEASON_DAYS, START_RATING, K_PLACEMENT, K_NORMAL } from '../shared/ranked.js';
import { getCharacter } from '../shared/characters.js';
import { openDatabase } from '../server/db.js';
import { nameKey } from '../server/auth.js';
import { Room } from '../server/game/Room.js';
import { RoomManager } from '../server/game/RoomManager.js';
import { TICK_DT } from '../shared/constants.js';

const silent = { info() {}, warn() {}, error() {} };

function tempDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kumo-progress-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'test.db');
}

// ---------- Level und XP ----------

test('Level aus XP: Grenzen, Fortschritt im Level und Obergrenze', () => {
  assert.deepEqual(levelFromXp(0), { level: 1, into: 0, need: 400, max: false });
  assert.equal(levelFromXp(399).level, 1);
  assert.equal(levelFromXp(400).level, 2);
  assert.equal(levelFromXp(400).need, 500);
  for (const l of [2, 5, 10, 21, 50, 99]) {
    assert.equal(levelFromXp(xpForLevel(l)).level, l, `genau Level ${l}`);
    assert.equal(levelFromXp(xpForLevel(l) - 1).level, l - 1);
  }
  assert.equal(xpToNext(30), 2500, 'ab Level 21 gleichbleibend');
  const top = levelFromXp(1e9);
  assert.equal(top.level, LEVEL_CAP);
  assert.equal(top.max, true);
  assert.equal(levelFromXp(-5).level, 1);
  assert.equal(levelFromXp('kaputt').level, 1);
});

test('XP einer Partie: Aufschlüsselung, Sieg, Ranked-Bonus', () => {
  const mid = matchXp({ place: 10, total: 19, kills: 2, damage: 255, revives: 1, seconds: 300, ranked: false });
  const byLabel = Object.fromEntries(mid.parts.map((p) => [p.label, p.xp]));
  assert.equal(byLabel['Match played'], 50);
  assert.equal(byLabel['Eliminations ×2'], 100);
  assert.equal(byLabel.Damage, 25);
  assert.equal(byLabel['Revives ×1'], 40);
  assert.equal(byLabel.Survival, 30);
  assert.equal(byLabel['Placement #10'], 100);
  assert.equal(mid.total, mid.parts.reduce((s, p) => s + p.xp, 0));
  const win = matchXp({ place: 1, total: 50, kills: 0, damage: 0, seconds: 0 });
  assert.equal(win.total, 50 + 200 + 300);
  const last = matchXp({ place: 50, total: 50, kills: 0, damage: 0, seconds: 0 });
  assert.equal(last.total, 50, 'letzter Platz: nur fürs Mitspielen');
  const ranked = matchXp({ place: 1, total: 50, kills: 0, damage: 0, seconds: 0, ranked: true });
  assert.equal(ranked.total, Math.round(550 * 1.25));
});

test('Erfolge: Bedingungen und keine doppelte Vergabe', () => {
  const totals = { matches: 1, wins: 1, kills: 3, damage: 400, headshots: 0, revives: 0, longestKill: 160, weaponKills: { blade: 1 }, mapWins: { tokio: 1 }, duoWins: 0, squadWins: 0, rankedTier: -1, level: 2 };
  const got = newAchievements([], totals, { kills: 3, place: 1, won: true, damage: 400 });
  assert.deepEqual(got.sort(), ['first-blood', 'first-win', 'hat-trick', 'long-shot'].sort());
  assert.deepEqual(newAchievements(got, totals, { kills: 3, place: 1, won: true, damage: 400 }), []);
  // Ohne Partie (Nachholen aus der Statistik) zählen nur Summen
  assert.ok(!newAchievements([], totals, null).includes('hat-trick'));
  assert.ok(newAchievements([], { ...totals, kills: 0, wins: 1 }, { kills: 0, won: true }).includes('pacifist'));
  assert.ok(newAchievements([], { ...totals, mapWins: { bergtal: 1, kirschhof: 2, tokio: 1 } }).includes('globetrotter'));
  assert.equal(new Set(ACHIEVEMENTS.map((a) => a.id)).size, ACHIEVEMENTS.length, 'IDs eindeutig');
});

// ---------- Skins ----------

test('Skins: Freischaltung über Level und Erfolge, unbekannte oder gesperrte = Standard', () => {
  const ids = [...CHARACTER_SKINS, ...WEAPON_SKINS].map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'Skin-IDs eindeutig');
  for (const s of [...CHARACTER_SKINS, ...WEAPON_SKINS]) {
    if (s.achievement) assert.ok(ACHIEVEMENTS.some((a) => a.id === s.achievement), `${s.id}: Erfolg ${s.achievement} fehlt`);
    else assert.ok(s.level >= 1 && s.level <= LEVEL_CAP);
  }
  assert.deepEqual(sanitizeSkins({ character: 'c-sakura', weapon: 'w-gold' }, 3, []), { character: 'c-sakura', weapon: 'w-default' });
  assert.deepEqual(sanitizeSkins({ character: 'c-sakura', weapon: 'w-gold' }, 2, ['ranked-gold']), { character: 'c-default', weapon: 'w-gold' });
  assert.deepEqual(sanitizeSkins({ character: 'w-camo', weapon: 'c-sakura' }, 99, []), { character: 'c-default', weapon: 'w-default' }, 'Art muss passen');
  assert.deepEqual(sanitizeSkins(null, 1, []), { character: 'c-default', weapon: 'w-default' });
  assert.ok(skinUnlocked(characterSkin('c-default'), 1, []));
  assert.deepEqual(newlyUnlocked(2, 4, [], []).sort(), ['c-sakura', 'w-camo']);
  assert.deepEqual(newlyUnlocked(4, 4, [], ['champion']), ['c-champion']);
  assert.equal(weaponSkin('gibt-es-nicht').id, 'w-default');
});

test('Figur mit Skin: nur Kleidung ändert sich, Original bleibt unverändert', () => {
  const def = getCharacter('kaito');
  const before = JSON.stringify(def);
  const s = skinnedCharacter(def, 'c-midnight');
  assert.equal(s.colors.top, '#1d2335');
  assert.equal(s.colors.skin, def.colors.skin);
  assert.equal(s.colors.hair, def.colors.hair);
  assert.equal(JSON.stringify(def), before);
  assert.equal(skinnedCharacter(def, 'c-default'), def);
});

test('KI-Skins nur aus Level-Skins bis 40', () => {
  let i = 0;
  const seq = [0.1, 0, 0.1, 0.99];
  const r = randomBotSkins(() => seq[i++ % seq.length]);
  assert.equal(r.character, CHARACTER_SKINS.filter((s) => !s.achievement && s.level > 1 && s.level <= 40)[0].id);
  for (let k = 0; k < 200; k++) {
    const b = randomBotSkins(Math.random);
    assert.ok(!characterSkin(b.character).achievement && !weaponSkin(b.weapon).achievement);
  }
});

// ---------- Ranked ----------

test('Elo: besser platziert gewinnt Punkte, Teams zählen nicht gegeneinander, KI bleibt fest', () => {
  const players = [
    { key: 'a', rating: 1000, place: 1, team: null, games: 10 },
    { key: 'b', rating: 1000, place: 2, team: null, games: 10 },
    { key: 'c', rating: 1000, place: 3, team: null, games: 10 },
    { key: 'bot', rating: null, place: 4, team: null },
  ];
  const r = eloResults(players);
  assert.equal(r.has('bot'), false);
  assert.ok(r.get('a').delta > 0);
  assert.ok(r.get('c').delta < r.get('a').delta);
  assert.equal(r.get('a').delta, Math.round(K_NORMAL * 1.5 / 3));
  // Platzierungsspiele zählen stärker
  const early = eloResults([{ key: 'x', rating: 1000, place: 1, games: 0 }, { key: 'y', rating: null, place: 2 }]);
  assert.equal(early.get('x').delta, K_PLACEMENT / 2);
  // Gegen viel stärkere Gegner verliert man beim Verlieren kaum
  const upset = eloResults([{ key: 'lo', rating: 800, place: 2, games: 10 }, { key: 'hi', rating: 1400, place: 1, games: 10 }]);
  assert.ok(Math.abs(upset.get('lo').delta) <= 2);
  // Im Team: Mitglieder vergleichen sich nur mit anderen Teams
  const teams = eloResults([
    { key: 'm1', rating: 1000, place: 1, team: 1, games: 10 },
    { key: 'm2', rating: 1000, place: 1, team: 1, games: 10 },
    { key: 'e', rating: 1000, place: 2, team: 2, games: 10 },
  ]);
  assert.equal(teams.get('m1').delta, K_NORMAL / 2);
  assert.equal(teams.get('m2').delta, K_NORMAL / 2);
});

test('Saisons und Stufen', () => {
  assert.equal(seasonAt(SEASON_EPOCH).number, 1);
  assert.equal(seasonAt(SEASON_EPOCH - 1000).number, 1, 'vor dem Start: Saison 1');
  const day = 86400000;
  assert.equal(seasonAt(SEASON_EPOCH + SEASON_DAYS * day - 1).number, 1);
  assert.equal(seasonAt(SEASON_EPOCH + SEASON_DAYS * day).number, 2);
  assert.equal(seasonStartRating(null), START_RATING);
  assert.equal(seasonStartRating(1400), 1200);
  assert.equal(seasonStartRating(800), 900);
  assert.equal(tierFor(1000).id, 'silver');
  assert.equal(tierFor(1100).id, 'gold');
  assert.equal(tierFor(1700).id, 'master');
  assert.equal(tierFor(0).id, 'bronze');
});

// ---------- Datenbank ----------

function match(participants, extra = {}) {
  return {
    roomId: 'R', mode: 'multi', seed: 1, startedAt: 'a', endedAt: new Date().toISOString(), duration: 300,
    winner: participants[0].name, winnerIsBot: false, map: 'tokio', teamSize: 1, teamCount: participants.length,
    participants, ...extra,
  };
}

test('Partie speichern: XP, Level, Erfolge, Lieblingswaffe und Profil', async (t) => {
  const db = await openDatabase(tempDb(t), silent);
  t.after(() => db.close());
  const acc = db.createAccount('Felix', nameKey('Felix'), 'scrypt$x');
  const res = db.recordMatch(match([
    { id: 1, name: 'Felix', character: 'aiko', isBot: false, place: 1, kills: 4, damage: 620, accountId: acc.id, accountName: 'Felix',
      headshots: 7, revives: 0, longestKill: 171.4, seconds: 400, weaponKills: { sniper: 3, smg: 1, zone: 2 } },
    { id: 2, name: 'Gast', character: 'ren', isBot: false, place: 2, kills: 0, damage: 10, accountId: null },
    { id: 3, name: 'Haruto', character: 'ren', isBot: true, place: 3, kills: 1, damage: 50 },
  ]));
  assert.ok(res.matchId > 0);
  const aw = res.awards[acc.id];
  assert.ok(aw, 'Belohnung für das Konto');
  assert.deepEqual(Object.keys(res.awards), [String(acc.id)], 'nur Konten');
  assert.ok(aw.xp.total > 500);
  assert.deepEqual(aw.achievements.sort(), ['first-blood', 'first-win', 'hat-trick', 'long-shot'].sort());
  assert.equal(aw.xpAfter, aw.xpBefore + aw.xp.total + aw.achievementXp);
  assert.equal(aw.achievementXp, 100 + 300 + 150 + 250);
  assert.ok(aw.level.level >= 3);
  assert.ok(aw.skins.includes('c-sakura'), 'Level 3: Sakura freigeschaltet');
  assert.equal(aw.ranked, null);

  const prof = db.profile(acc.id);
  assert.equal(prof.name, 'Felix');
  assert.equal(prof.xp, aw.xpAfter);
  assert.equal(prof.stats.matches, 1);
  assert.equal(prof.stats.wins, 1);
  assert.equal(prof.stats.kills, 4);
  assert.equal(prof.stats.kd, 4, 'ohne Tod: K/D = Abschüsse');
  assert.equal(prof.stats.headshots, 7);
  assert.equal(prof.stats.longestKill, 171);
  assert.equal(prof.favoriteWeapon.weapon, 'sniper');
  assert.equal(prof.favoriteWeapon.kills, 3);
  assert.ok(!prof.weaponKills.some((w) => w.weapon === 'zone'), 'keine Waffe: nicht gezählt');
  assert.equal(prof.achievements.length, 4);
  assert.equal(prof.recent.length, 1);
  assert.equal(prof.recent[0].place, 1);
  assert.equal(prof.recent[0].map, 'tokio');
  // Öffentliches Profil über den Namen (Groß-/Kleinschreibung egal)
  assert.equal(db.publicProfile(nameKey('FELIX')).stats.kills, 4);
  assert.equal(db.publicProfile(nameKey('niemand')), null);
});

test('Skins speichern: nur freigeschaltete, Beitritt bekommt geprüfte Skins', async (t) => {
  const db = await openDatabase(tempDb(t), silent);
  t.after(() => db.close());
  const acc = db.createAccount('Mika', nameKey('Mika'), 'scrypt$x');
  assert.deepEqual(db.setSkins(acc.id, 'Mika', { character: 'c-sakura', weapon: 'w-gold' }), { character: 'c-default', weapon: 'w-default' });
  db.recordMatch(match([{ id: 1, name: 'Mika', character: 'kaito', isBot: false, place: 1, kills: 3, damage: 500, accountId: acc.id, accountName: 'Mika', seconds: 300, weaponKills: {} }]));
  assert.deepEqual(db.setSkins(acc.id, 'Mika', { character: 'c-sakura' }), { character: 'c-sakura', weapon: 'w-default' });
  // Nur eine Art ändern: die andere bleibt
  assert.deepEqual(db.setSkins(acc.id, 'Mika', { weapon: 'w-default' }), { character: 'c-sakura', weapon: 'w-default' });
  const lo = db.loadout(acc.id, 'Mika');
  assert.deepEqual(lo.skins, { character: 'c-sakura', weapon: 'w-default' });
  assert.ok(lo.level >= 3);
  const prof = db.profile(acc.id);
  assert.ok(prof.skins.unlocked.includes('c-sakura'));
  assert.ok(!prof.skins.unlocked.includes('w-gold'));
});

test('Wer vor 1.43.0 gespielt hat, bekommt XP und Erfolge aus der bisherigen Statistik', async (t) => {
  const file = tempDb(t);
  const db = await openDatabase(file, silent);
  const acc = db.createAccount('Alt', nameKey('Alt'), 'scrypt$x');
  db.close();
  const Database = (await import('better-sqlite3')).default;
  const raw = new Database(file);
  raw.prepare("INSERT INTO player_stats (name, matches, wins, kills, deaths, damage, best_place) VALUES ('Alt', 20, 3, 40, 17, 9000, 1)").run();
  raw.close();
  const db2 = await openDatabase(file, silent);
  t.after(() => db2.close());
  const prof = db2.profile(acc.id);
  assert.equal(prof.xp, legacyXp({ matches: 20, wins: 3, kills: 40, damage: 9000 }));
  assert.deepEqual(prof.achievements.map((a) => a.id).sort(), ['first-blood', 'first-win']);
});

test('Ranked: Wertung je Saison, Rangliste, Erfolg ab Gold', async (t) => {
  const db = await openDatabase(tempDb(t), silent);
  t.after(() => db.close());
  const a = db.createAccount('Aoi', nameKey('Aoi'), 'scrypt$x');
  const b = db.createAccount('Bo', nameKey('Bo'), 'scrypt$x');
  const bots = Array.from({ length: 8 }, (_, i) => ({ id: 10 + i, name: `Bot${i}`, character: 'ren', isBot: true, place: 3 + i, kills: 0, damage: 0 }));
  const play = () => db.recordMatch(match([
    { id: 1, name: 'Aoi', character: 'aiko', isBot: false, place: 1, kills: 5, damage: 700, accountId: a.id, accountName: 'Aoi', seconds: 500, weaponKills: {} },
    ...bots,
    { id: 2, name: 'Bo', character: 'ren', isBot: false, place: 11, kills: 0, damage: 0, accountId: b.id, accountName: 'Bo', seconds: 30, weaponKills: {} },
  ], { ranked: true }));
  const first = play();
  const ra = first.awards[a.id].ranked;
  const rb = first.awards[b.id].ranked;
  assert.equal(ra.before, 1000);
  assert.ok(ra.delta > 0 && rb.delta < 0);
  assert.equal(ra.season, seasonAt().number);
  for (let i = 0; i < 6; i++) play();
  const prof = db.profile(a.id);
  assert.equal(prof.ranked.games, 7);
  assert.equal(prof.ranked.wins, 7);
  assert.ok(prof.ranked.rating >= 1100, `Gold erreicht (${prof.ranked.rating})`);
  assert.ok(prof.achievements.some((x) => x.id === 'ranked-gold'));
  assert.ok(prof.skins.unlocked.includes('w-gold'));
  const board = db.rankedLeaderboard(10);
  assert.deepEqual(board.players.map((p) => p.name), ['Aoi', 'Bo']);
  assert.equal(board.players[0].tier, tierFor(prof.ranked.rating).id);
  // Unranked-Partien ändern die Wertung nicht
  const before = db.profile(a.id).ranked.rating;
  db.recordMatch(match([{ id: 1, name: 'Aoi', character: 'aiko', isBot: false, place: 9, kills: 0, damage: 0, accountId: a.id, accountName: 'Aoi', seconds: 10, weaponKills: {} }, ...bots]));
  assert.equal(db.profile(a.id).ranked.rating, before);
});

// ---------- Spielraum ----------

function fakeTransport() {
  const sent = [];
  return {
    sent,
    toRoom: (room, ev, ...args) => sent.push({ to: room, ev, args }),
    toSocket: (sid, ev, ...args) => sent.push({ to: sid, ev, args }),
    leaveRoom: () => {},
  };
}

function startedRoom(opts = {}) {
  const transport = fakeTransport();
  const room = new Room({ id: 'P-1', mode: 'single', code: null, maxPlayers: 4, lobbyWait: 30, transport, db: opts.db || null, log: silent, seed: 5, ranked: opts.ranked });
  const human = room.addHuman('sock-1', 'Tester', 'aiko', opts.account || null, opts.loadout || null);
  for (let i = 0; i < 4 * 30 && room.state !== 'playing'; i++) room.tick(TICK_DT);
  assert.equal(room.state, 'playing');
  return { room, human, transport };
}

test('Kader enthält Skins und Level, KI trägt nur Level-Skins', () => {
  const { transport } = startedRoom({ account: { id: 9, name: 'Tester' }, loadout: { level: 12, skins: { character: 'c-forest', weapon: 'w-sakura' } } });
  const start = transport.sent.find((m) => m.ev === 'matchStart').args[0];
  const me = start.players.find((p) => p.id === start.you);
  assert.deepEqual(me.skin, ['c-forest', 'w-sakura']);
  assert.equal(me.lvl, 12);
  for (const p of start.players.filter((x) => x.bot)) {
    assert.ok(!characterSkin(p.skin[0]).achievement && !weaponSkin(p.skin[1]).achievement);
  }
  assert.equal(start.ranked, false);
});

test('Ausscheiden: Killcam-Daten, Abschüsse je Waffe, weitester Abschuss, Fortschritt am Ende', () => {
  const { room, human, transport } = startedRoom();
  const bots = [...room.players.values()].filter((p) => p.isBot);
  for (const p of room.players.values()) {
    p.riding = false;
    p.gliding = false;
  }
  const killer = bots[0];
  killer.x = human.x + 30;
  killer.z = human.z + 40;
  killer.y = human.y;
  killer.hp = 61.2;
  // Kopftreffer zählen für den Schützen
  room.applyDamage(human, 10, killer, 'sniper', true);
  assert.equal(killer.headshots, 1);
  room.applyDamage(human, 999, killer, 'sniper', false);
  assert.equal(human.alive, false);
  assert.equal(killer.weaponKills.sniper, 1);
  assert.equal(Math.round(killer.longestKill), 50);
  const el = transport.sent.find((m) => m.ev === 'eliminated').args[0];
  assert.equal(el.killer.id, killer.id);
  assert.equal(el.killer.name, killer.name);
  assert.equal(el.killer.hp, 62);
  assert.equal(el.killer.weapon, 'sniper');
  assert.equal(el.killer.dist, 50);
  assert.equal(typeof el.t, 'number');
  // Zone: kein Killer
  room.eliminate(bots[1], null, 'zone');
  assert.equal(bots[1].killer, null);
  // Partie zu Ende: Gast bekommt die XP-Vorschau
  room.eliminate(bots[2], killer, 'smg');
  for (let i = 0; i < 30 * 10 && room.state === 'playing'; i++) room.tick(TICK_DT);
  const prog = transport.sent.find((m) => m.ev === 'progress');
  assert.ok(prog, 'Fortschritt gesendet');
  assert.equal(prog.to, 'sock-1');
  assert.equal(prog.args[0].guest, true);
  assert.ok(prog.args[0].xp.total >= 50);
});

test('Fortschritt am Ende mit Datenbank: Konto bekommt gespeicherte Belohnung', async (t) => {
  const db = await openDatabase(tempDb(t), silent);
  t.after(() => db.close());
  const acc = db.createAccount('Tester', nameKey('Tester'), 'scrypt$x');
  const { room, human, transport } = startedRoom({ db, account: { id: acc.id, name: 'Tester' }, loadout: db.loadout(acc.id, 'Tester') });
  for (const p of room.players.values()) if (p.isBot) room.eliminate(p, human, 'pistol');
  for (let i = 0; i < 30 * 10 && room.state === 'playing'; i++) room.tick(TICK_DT);
  const prog = transport.sent.find((m) => m.ev === 'progress').args[0];
  assert.equal(prog.guest, false);
  assert.ok(prog.achievements.includes('first-win'));
  assert.ok(prog.achievements.includes('hat-trick'));
  const prof = db.profile(acc.id);
  assert.equal(prof.stats.wins, 1);
  assert.equal(prof.favoriteWeapon.weapon, 'pistol');
  assert.equal(prof.favoriteWeapon.kills, 3);
});

test('Ranked-Beitritt: nur mit Konto, ohne Raumcode, eigene Räume', () => {
  const sessions = new Map([['h1', { id: 1, name: 'Aoi' }], ['h2', { id: 2, name: 'Bo' }]]);
  const db = {
    available: true,
    sessionAccount: (h) => sessions.get(h) || null,
    loadout: () => ({ level: 4, skins: { character: 'c-sakura', weapon: 'w-camo' } }),
  };
  const manager = new RoomManager({ io: null, db, log: silent, config: { lobbyWaitSeconds: 30, maxRooms: 10 } });
  const sock = (id, sessionHash) => ({ id, data: { sessionHash, guestName: 'Player1234' }, join() {}, leave() {} });
  const guest = manager.join(sock('g', null), { mode: 'multi', ranked: true });
  assert.equal(guest.ok, false);
  assert.match(guest.error, /account/i);
  const withCode = manager.join(sock('a0', 'h1'), { mode: 'multi', ranked: true, code: 'ABCD' });
  assert.equal(withCode.ok, false);
  const a = manager.join(sock('a', 'h1'), { mode: 'multi', ranked: true, map: 'kirschhof' });
  assert.equal(a.ok, true);
  assert.equal(a.ranked, true);
  const b = manager.join(sock('b', 'h2'), { mode: 'multi', ranked: true, map: 'kirschhof' });
  assert.equal(b.room, a.room, 'Ranked-Spieler landen im selben Raum');
  const c = manager.join(sock('c', null), { mode: 'multi', map: 'kirschhof' });
  assert.notEqual(c.room, a.room, 'normale Partie getrennt von Ranked');
  const room = manager.rooms.get(a.room);
  assert.equal(room.ranked, true);
  assert.deepEqual(room.players.get(a.playerId).skins, { character: 'c-sakura', weapon: 'w-camo' });
  // Einzelspieler ist nie Ranked
  const single = manager.join(sock('d', 'h1'), { mode: 'single', ranked: true });
  assert.equal(manager.rooms.get(single.room).ranked, false);
});
