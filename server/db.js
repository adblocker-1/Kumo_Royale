// SQLite-Persistenz (better-sqlite3). Die Datenbank ist für das Spielen nicht
// zwingend erforderlich: Fällt sie aus, läuft das Spiel weiter und Fehler werden protokolliert.
import fs from 'node:fs';
import path from 'node:path';
import { isGenericName } from './game/validation.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  seed INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  duration_s INTEGER NOT NULL,
  winner_name TEXT,
  winner_is_bot INTEGER NOT NULL DEFAULT 0,
  participants INTEGER NOT NULL,
  humans INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS match_players (
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  character TEXT NOT NULL,
  is_bot INTEGER NOT NULL,
  place INTEGER NOT NULL,
  kills INTEGER NOT NULL,
  damage INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_match_players_match ON match_players(match_id);
-- Alte Namensbindung an Geräte (vor 1.23.0); wird nicht mehr befüllt
CREATE TABLE IF NOT EXISTS name_owners (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  key_hash TEXT NOT NULL,
  claimed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_login TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id);
CREATE TABLE IF NOT EXISTS player_stats (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  matches INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0,
  damage INTEGER NOT NULL DEFAULT 0,
  best_place INTEGER,
  last_played TEXT
);
-- Freundesliste (1.41.0): offene Anfragen und bestätigte Freundschaften (a_id < b_id, je Paar eine Zeile)
CREATE TABLE IF NOT EXISTS friend_requests (
  from_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  to_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS idx_friend_requests_to ON friend_requests(to_id);
CREATE TABLE IF NOT EXISTS friendships (
  a_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  b_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (a_id, b_id),
  CHECK (a_id < b_id)
);
CREATE INDEX IF NOT EXISTS idx_friendships_b ON friendships(b_id);
`;

// Obergrenzen der Freundesliste je Konto
export const FRIENDS_MAX = 200;
export const FRIEND_REQUESTS_MAX = 50;

function nullDb(reason) {
  return {
    available: false,
    reason,
    recordMatch() {},
    leaderboard() { return []; },
    playerStats() { return null; },
    recentMatches() { return []; },
    purgeGenericNames() { return 0; },
    createAccount() { return { error: 'unavailable' }; },
    accountByName() { return null; },
    touchLogin() {},
    createSession() { return false; },
    sessionAccount() { return null; },
    deleteSession() {},
    purgeExpiredSessions() { return 0; },
    friendsOf() { return []; },
    friendRequests() { return { incoming: [], outgoing: [] }; },
    requestFriend() { return 'unavailable'; },
    acceptFriend() { return 'unavailable'; },
    declineFriend() { return false; },
    removeFriend() { return false; },
    close() {},
  };
}

// Treiber laden; null, wenn better-sqlite3 nicht verfügbar ist
async function loadDriver(log) {
  try {
    return (await import('better-sqlite3')).default;
  } catch (err) {
    log.error(`[DB] better-sqlite3 konnte nicht geladen werden (${err.message}). `
      + 'Statistiken werden NICHT gespeichert. Abhilfe: better-sqlite3 selbst kompilieren (siehe README, Abschnitt Systempakete).');
    return { error: err.message };
  }
}

// Datei öffnen und Tabellen anlegen
function openFile(Database, dbPath, log) {
  let db;
  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 2000');
    db.exec(SCHEMA);
    return { db };
  } catch (err) {
    log.error(`[DB] Datenbank ${dbPath} konnte nicht geöffnet werden: ${err.message}. Statistiken werden NICHT gespeichert.`);
    try { db?.close(); } catch { /* ignorieren */ }
    return { error: err.message };
  }
}

function prepareStatements(db) {
  const columns = 'name, matches, wins, kills, deaths, damage, best_place AS bestPlace, last_played AS lastPlayed';
  return {
    insertMatch: db.prepare(`INSERT INTO matches
      (room_id, mode, seed, started_at, ended_at, duration_s, winner_name, winner_is_bot, participants, humans)
      VALUES (@roomId, @mode, @seed, @startedAt, @endedAt, @duration, @winner, @winnerIsBot, @participants, @humans)`),
    insertPlayer: db.prepare(`INSERT INTO match_players
      (match_id, name, character, is_bot, place, kills, damage)
      VALUES (@matchId, @name, @character, @isBot, @place, @kills, @damage)`),
    upsertStats: db.prepare(`INSERT INTO player_stats (name, matches, wins, kills, deaths, damage, best_place, last_played)
      VALUES (@name, 1, @win, @kills, @death, @damage, @place, @now)
      ON CONFLICT(name) DO UPDATE SET
        matches = matches + 1,
        wins = wins + excluded.wins,
        kills = kills + excluded.kills,
        deaths = deaths + excluded.deaths,
        damage = damage + excluded.damage,
        best_place = MIN(COALESCE(best_place, excluded.best_place), excluded.best_place),
        last_played = excluded.last_played`),
    selectLeaderboard: db.prepare(`SELECT ${columns} FROM player_stats ORDER BY wins DESC, kills DESC, matches ASC LIMIT ?`),
    selectPlayer: db.prepare(`SELECT ${columns} FROM player_stats WHERE name = ?`),
    insertAccount: db.prepare('INSERT INTO accounts (name, name_key, pass_hash, created_at) VALUES (?, ?, ?, ?)'),
    selectAccountByKey: db.prepare('SELECT id, name, pass_hash AS passHash FROM accounts WHERE name_key = ?'),
    updateLogin: db.prepare('UPDATE accounts SET last_login = ? WHERE id = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    selectSession: db.prepare(`SELECT a.id, a.name FROM sessions s JOIN accounts a ON a.id = s.account_id
      WHERE s.token_hash = ? AND s.expires_at > ?`),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    // Kandidaten für die Bereinigung; das genaue Muster prüft isGenericName()
    selectSpielerNames: db.prepare("SELECT name FROM player_stats WHERE name LIKE 'spieler%' OR name LIKE 'player%' UNION SELECT name FROM name_owners WHERE name LIKE 'spieler%' OR name LIKE 'player%'"),
    deleteStats: db.prepare('DELETE FROM player_stats WHERE name = ?'),
    deleteOwner: db.prepare('DELETE FROM name_owners WHERE name = ?'),
    selectFriends: db.prepare(`SELECT a.id, a.name FROM friendships f
      JOIN accounts a ON a.id = CASE WHEN f.a_id = @me THEN f.b_id ELSE f.a_id END
      WHERE f.a_id = @me OR f.b_id = @me ORDER BY a.name COLLATE NOCASE`),
    countFriends: db.prepare('SELECT COUNT(*) AS n FROM friendships WHERE a_id = @me OR b_id = @me'),
    selectFriendship: db.prepare('SELECT 1 FROM friendships WHERE a_id = ? AND b_id = ?'),
    insertFriendship: db.prepare('INSERT OR IGNORE INTO friendships (a_id, b_id, created_at) VALUES (?, ?, ?)'),
    deleteFriendship: db.prepare('DELETE FROM friendships WHERE a_id = ? AND b_id = ?'),
    selectIncoming: db.prepare(`SELECT a.id, a.name FROM friend_requests r JOIN accounts a ON a.id = r.from_id
      WHERE r.to_id = ? ORDER BY r.created_at`),
    selectOutgoing: db.prepare(`SELECT a.id, a.name FROM friend_requests r JOIN accounts a ON a.id = r.to_id
      WHERE r.from_id = ? ORDER BY r.created_at`),
    countOutgoing: db.prepare('SELECT COUNT(*) AS n FROM friend_requests WHERE from_id = ?'),
    selectRequest: db.prepare('SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?'),
    insertRequest: db.prepare('INSERT OR IGNORE INTO friend_requests (from_id, to_id, created_at) VALUES (?, ?, ?)'),
    deleteRequest: db.prepare('DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?'),
    selectRecent: db.prepare(`SELECT id, mode, ended_at AS endedAt, duration_s AS duration, winner_name AS winner,
      winner_is_bot AS winnerIsBot, participants, humans FROM matches ORDER BY id DESC LIMIT ?`),
  };
}

// Eine Partie samt Teilnehmern und Statistik in einer Transaktion speichern
function createRecorder(db, st) {
  const recordHuman = (p, endedAt) => {
    // In die Rangliste kommen nur angemeldete Spieler (Konto); Gäste werden nicht gewertet
    if (!p.accountId) return;
    st.upsertStats.run({
      // Kontoname, auch wenn der Raum den Anzeigenamen wegen Doppelung angepasst hat
      name: p.accountName || p.name,
      win: p.place === 1 ? 1 : 0,
      kills: p.kills,
      death: p.place === 1 ? 0 : 1,
      damage: p.damage,
      place: p.place,
      now: endedAt,
    });
  };
  return db.transaction((m) => {
    const info = st.insertMatch.run({
      roomId: m.roomId,
      mode: m.mode,
      seed: m.seed,
      startedAt: m.startedAt,
      endedAt: m.endedAt,
      duration: m.duration,
      winner: m.winner,
      winnerIsBot: m.winnerIsBot ? 1 : 0,
      participants: m.participants.length,
      humans: m.participants.filter((p) => !p.isBot).length,
    });
    const matchId = info.lastInsertRowid;
    for (const p of m.participants) {
      st.insertPlayer.run({
        matchId,
        name: p.name,
        character: p.character,
        isBot: p.isBot ? 1 : 0,
        place: p.place,
        kills: p.kills,
        damage: p.damage,
      });
      if (!p.isBot) recordHuman(p, m.endedAt);
    }
    return matchId;
  });
}

// Rangliste von automatisch vergebenen Namen (Spieler1234) bereinigen. Entfernt deren
// Ranglistenwerte und die Namensbindung; die Partienhistorie bleibt unverändert.
function createPurger(db, st) {
  return db.transaction(() => {
    const names = st.selectSpielerNames.all().map((r) => r.name).filter(isGenericName);
    for (const name of names) {
      st.deleteStats.run(name);
      st.deleteOwner.run(name);
    }
    return names.length;
  });
}

// Konto anlegen. Alte Ranglistenwerte unter demselben Namen (aus der Zeit vor den Konten)
// gehören nicht dem neuen Konto und werden dabei entfernt.
function createAccountTx(db, st) {
  return db.transaction((name, key, passHash, now) => {
    if (st.selectAccountByKey.get(key)) return { error: 'taken' };
    const info = st.insertAccount.run(name, key, passHash, now);
    st.deleteStats.run(name);
    st.deleteOwner.run(name);
    return { id: Number(info.lastInsertRowid), name };
  });
}

// Freundschaften: je Paar eine Zeile mit der kleineren ID zuerst
const pair = (x, y) => (x < y ? [x, y] : [y, x]);

function createFriendTx(db, st) {
  const isFriend = (x, y) => !!st.selectFriendship.get(...pair(x, y));
  const full = (id) => st.countFriends.get({ me: id }).n >= FRIENDS_MAX;
  const befriend = (x, y) => {
    st.deleteRequest.run(x, y);
    st.deleteRequest.run(y, x);
    st.insertFriendship.run(...pair(x, y), new Date().toISOString());
  };
  // Anfrage senden. Liegt schon eine Anfrage der anderen Person vor, sind beide sofort befreundet.
  const request = db.transaction((from, to) => {
    if (from === to) return 'self';
    if (isFriend(from, to)) return 'already';
    if (st.selectRequest.get(to, from)) {
      if (full(from) || full(to)) return 'limit';
      befriend(from, to);
      return 'accepted';
    }
    if (st.selectRequest.get(from, to)) return 'pending';
    if (full(from) || st.countOutgoing.get(from).n >= FRIEND_REQUESTS_MAX) return 'limit';
    st.insertRequest.run(from, to, new Date().toISOString());
    return 'sent';
  });
  // Anfrage von other annehmen
  const accept = db.transaction((me, other) => {
    if (!st.selectRequest.get(other, me)) return isFriend(me, other) ? 'already' : 'missing';
    if (full(me) || full(other)) return 'limit';
    befriend(me, other);
    return 'accepted';
  });
  return { request, accept };
}

const clampLimit = (limit) => Math.max(1, Math.min(50, limit | 0));

export async function openDatabase(dbPath, log = console) {
  const Database = await loadDriver(log);
  if (Database.error) return nullDb(Database.error);
  const { db, error } = openFile(Database, dbPath, log);
  if (error) return nullDb(error);
  const st = prepareStatements(db);
  const recordTx = createRecorder(db, st);
  const purgeTx = createPurger(db, st);
  const accountTx = createAccountTx(db, st);
  const friendTx = createFriendTx(db, st);
  log.info(`[DB] SQLite-Datenbank geöffnet: ${path.resolve(dbPath)}`);

  // Datenbankfehler protokollieren statt das Spiel zu stören
  const guarded = (what, fallback, fn) => (...args) => {
    try {
      return fn(...args);
    } catch (err) {
      log.error(`[DB] ${what}: ${err.message}`);
      return fallback;
    }
  };

  return {
    available: true,
    recordMatch: guarded('Partie konnte nicht gespeichert werden', null, (m) => recordTx(m)),
    leaderboard: guarded('Rangliste konnte nicht gelesen werden', [], (limit = 10) => st.selectLeaderboard.all(clampLimit(limit))),
    playerStats: guarded('Statistik konnte nicht gelesen werden', null, (name) => st.selectPlayer.get(name) || null),
    recentMatches: guarded('Partien konnten nicht gelesen werden', [], (limit = 10) => st.selectRecent.all(clampLimit(limit))),
    purgeGenericNames: guarded('Rangliste konnte nicht bereinigt werden', 0, () => purgeTx()),
    // Konten und Sitzungen (key = nameKey() aus auth.js)
    createAccount: guarded('Konto konnte nicht angelegt werden', { error: 'db' }, (name, key, passHash) => {
      try {
        return accountTx(name, key, passHash, new Date().toISOString());
      } catch (err) {
        if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') return { error: 'taken' };
        throw err;
      }
    }),
    accountByName: guarded('Konto konnte nicht gelesen werden', null, (key) => st.selectAccountByKey.get(key) || null),
    touchLogin: guarded('Anmeldezeit konnte nicht gespeichert werden', null, (id) => { st.updateLogin.run(new Date().toISOString(), id); }),
    createSession: guarded('Sitzung konnte nicht gespeichert werden', false, (tokenHash, accountId, expiresAt) => {
      st.insertSession.run(tokenHash, accountId, new Date().toISOString(), expiresAt);
      return true;
    }),
    sessionAccount: guarded('Sitzung konnte nicht gelesen werden', null, (tokenHash) => (tokenHash ? st.selectSession.get(tokenHash, Date.now()) || null : null)),
    deleteSession: guarded('Sitzung konnte nicht gelöscht werden', null, (tokenHash) => { if (tokenHash) st.deleteSession.run(tokenHash); }),
    purgeExpiredSessions: guarded('Alte Sitzungen konnten nicht gelöscht werden', 0, () => st.deleteExpiredSessions.run(Date.now()).changes),
    // Freundesliste (Konto-IDs)
    friendsOf: guarded('Freunde konnten nicht gelesen werden', [], (id) => st.selectFriends.all({ me: id })),
    friendRequests: guarded('Freundschaftsanfragen konnten nicht gelesen werden', { incoming: [], outgoing: [] }, (id) => ({
      incoming: st.selectIncoming.all(id),
      outgoing: st.selectOutgoing.all(id),
    })),
    // 'sent' | 'accepted' | 'already' | 'pending' | 'self' | 'limit'
    requestFriend: guarded('Freundschaftsanfrage konnte nicht gespeichert werden', 'error', (from, to) => friendTx.request(from, to)),
    // 'accepted' | 'already' | 'missing' | 'limit'
    acceptFriend: guarded('Freundschaft konnte nicht gespeichert werden', 'error', (me, other) => friendTx.accept(me, other)),
    // Eingehende Anfrage ablehnen oder eigene zurückziehen
    declineFriend: guarded('Anfrage konnte nicht gelöscht werden', false, (me, other) => (
      st.deleteRequest.run(other, me).changes + st.deleteRequest.run(me, other).changes > 0
    )),
    removeFriend: guarded('Freundschaft konnte nicht gelöscht werden', false, (me, other) => st.deleteFriendship.run(...pair(me, other)).changes > 0),
    close() {
      try { db.close(); } catch { /* ignorieren */ }
    },
  };
}
