// SQLite-Persistenz (better-sqlite3). Die Datenbank ist für das Spielen nicht
// zwingend erforderlich: Fällt sie aus, läuft das Spiel weiter und Fehler werden protokolliert.
import fs from 'node:fs';
import path from 'node:path';
import { isGenericName } from './game/validation.js';
import { createProgress, PROGRESS_SCHEMA, migrateProgress } from './progress.js';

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
`;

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
    loadout() { return null; },
    profile() { return null; },
    publicProfile() { return null; },
    setSkins() { return null; },
    rankedLeaderboard() { return { season: null, players: [] }; },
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
    db.exec(PROGRESS_SCHEMA);
    migrateProgress(db);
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
      (room_id, mode, seed, started_at, ended_at, duration_s, winner_name, winner_is_bot, participants, humans, map, ranked, team_size)
      VALUES (@roomId, @mode, @seed, @startedAt, @endedAt, @duration, @winner, @winnerIsBot, @participants, @humans, @map, @ranked, @teamSize)`),
    insertPlayer: db.prepare(`INSERT INTO match_players
      (match_id, name, character, is_bot, place, kills, damage, account_id)
      VALUES (@matchId, @name, @character, @isBot, @place, @kills, @damage, @accountId)`),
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
    selectRecent: db.prepare(`SELECT id, mode, ended_at AS endedAt, duration_s AS duration, winner_name AS winner,
      winner_is_bot AS winnerIsBot, participants, humans FROM matches ORDER BY id DESC LIMIT ?`),
  };
}

// Eine Partie samt Teilnehmern und Statistik in einer Transaktion speichern. Liefert die ID der Partie und
// je Konto die Belohnungen (XP, Level, Erfolge, Skins, Ranked), siehe progress.js.
function createRecorder(db, st, progress) {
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
      map: m.map || null,
      ranked: m.ranked ? 1 : 0,
      teamSize: m.teamSize || 1,
    });
    const matchId = info.lastInsertRowid;
    // Ranked: Elo aus den Wertungen vor der Partie
    const ranked = m.ranked ? progress.rankedResults(m) : null;
    const awards = {};
    for (const p of m.participants) {
      st.insertPlayer.run({
        matchId,
        name: p.name,
        character: p.character,
        isBot: p.isBot ? 1 : 0,
        place: p.place,
        kills: p.kills,
        damage: p.damage,
        accountId: !p.isBot && p.accountId ? p.accountId : null,
      });
      // Fortschritt vor der Statistik anlegen: Sonst zählte diese Partie als „alte“ Statistik (legacyXp)
      if (!p.isBot && p.accountId) progress.ensure(p.accountId, p.accountName || p.name);
      if (!p.isBot) recordHuman(p, m.endedAt);
      const award = !p.isBot && p.accountId ? progress.award(p, m, ranked) : null;
      if (award) awards[p.accountId] = award;
    }
    return { matchId: Number(matchId), awards };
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

const clampLimit = (limit) => Math.max(1, Math.min(50, limit | 0));

export async function openDatabase(dbPath, log = console) {
  const Database = await loadDriver(log);
  if (Database.error) return nullDb(Database.error);
  const { db, error } = openFile(Database, dbPath, log);
  if (error) return nullDb(error);
  const st = prepareStatements(db);
  const progress = createProgress(db);
  const recordTx = createRecorder(db, st, progress);
  const purgeTx = createPurger(db, st);
  const accountTx = createAccountTx(db, st);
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
    // Fortschritt (Level, Skins, Statistikseite, Ranked)
    loadout: guarded('Ausrüstung konnte nicht gelesen werden', null, (accountId, name) => progress.loadout(accountId, name)),
    profile: guarded('Profil konnte nicht gelesen werden', null, (accountId) => progress.profile(accountId)),
    publicProfile: guarded('Profil konnte nicht gelesen werden', null, (key) => progress.publicProfile(key)),
    setSkins: guarded('Skins konnten nicht gespeichert werden', null, (accountId, name, wanted) => progress.setSkins(accountId, name, wanted)),
    rankedLeaderboard: guarded('Ranked-Rangliste konnte nicht gelesen werden', { season: null, players: [] }, (limit = 10) => progress.rankedLeaderboard(clampLimit(limit))),
    close() {
      try { db.close(); } catch { /* ignorieren */ }
    },
  };
}
