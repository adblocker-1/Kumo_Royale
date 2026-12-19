// Fortschritt angemeldeter Spieler: XP und Level, Erfolge, Skins, erweiterte Statistik und Ranked-Wertung.
// Läuft innerhalb der Datenbank-Transaktion, die eine Partie speichert (siehe db.js createRecorder).
import { levelFromXp, matchXp, legacyXp, newAchievements, achievementById, ACHIEVEMENT_IDS } from '../shared/progression.js';
import { sanitizeSkins, newlyUnlocked, unlockedSkins, DEFAULT_CHARACTER_SKIN, DEFAULT_WEAPON_SKIN } from '../shared/skins.js';
import { seasonAt, seasonStartRating, eloResults, tierIndex, tierFor, START_RATING } from '../shared/ranked.js';
import { BASE_WEAPONS } from '../shared/weapons.js';

export const PROGRESS_SCHEMA = `
CREATE TABLE IF NOT EXISTS account_progress (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  xp INTEGER NOT NULL DEFAULT 0,
  skin_character TEXT NOT NULL DEFAULT '${DEFAULT_CHARACTER_SKIN}',
  skin_weapon TEXT NOT NULL DEFAULT '${DEFAULT_WEAPON_SKIN}',
  headshots INTEGER NOT NULL DEFAULT 0,
  revives INTEGER NOT NULL DEFAULT 0,
  longest_kill REAL NOT NULL DEFAULT 0,
  play_seconds INTEGER NOT NULL DEFAULT 0,
  top10 INTEGER NOT NULL DEFAULT 0,
  duo_wins INTEGER NOT NULL DEFAULT 0,
  squad_wins INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS account_weapon_kills (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  weapon TEXT NOT NULL,
  kills INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, weapon)
);
CREATE TABLE IF NOT EXISTS account_map_wins (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  map TEXT NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, map)
);
CREATE TABLE IF NOT EXISTS account_achievements (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  achievement TEXT NOT NULL,
  unlocked_at TEXT NOT NULL,
  PRIMARY KEY (account_id, achievement)
);
CREATE TABLE IF NOT EXISTS ranked_ratings (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  season INTEGER NOT NULL,
  rating INTEGER NOT NULL,
  peak INTEGER NOT NULL,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT,
  PRIMARY KEY (account_id, season)
);
CREATE INDEX IF NOT EXISTS idx_ranked_season ON ranked_ratings(season, rating DESC);
`;

// Spalten, die ältere Datenbanken noch nicht haben
export function migrateProgress(db) {
  const has = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  if (!has('match_players', 'account_id')) db.exec('ALTER TABLE match_players ADD COLUMN account_id INTEGER');
  if (!has('matches', 'map')) db.exec('ALTER TABLE matches ADD COLUMN map TEXT');
  if (!has('matches', 'ranked')) db.exec('ALTER TABLE matches ADD COLUMN ranked INTEGER NOT NULL DEFAULT 0');
  if (!has('matches', 'team_size')) db.exec('ALTER TABLE matches ADD COLUMN team_size INTEGER NOT NULL DEFAULT 1');
  db.exec('CREATE INDEX IF NOT EXISTS idx_match_players_account ON match_players(account_id)');
}

const KILL_WEAPONS = new Set([...Object.keys(BASE_WEAPONS), 'frag', 'crash']);

export function createProgress(db, now = () => new Date()) {
  const st = {
    progress: db.prepare(`SELECT xp, skin_character AS skinCharacter, skin_weapon AS skinWeapon, headshots, revives,
      longest_kill AS longestKill, play_seconds AS playSeconds, top10, duo_wins AS duoWins, squad_wins AS squadWins
      FROM account_progress WHERE account_id = ?`),
    insertProgress: db.prepare('INSERT OR IGNORE INTO account_progress (account_id, xp) VALUES (?, ?)'),
    updateProgress: db.prepare(`UPDATE account_progress SET xp = xp + @xp, headshots = headshots + @headshots,
      revives = revives + @revives, longest_kill = MAX(longest_kill, @longest), play_seconds = play_seconds + @seconds,
      top10 = top10 + @top10, duo_wins = duo_wins + @duoWin, squad_wins = squad_wins + @squadWin WHERE account_id = @id`),
    addXp: db.prepare('UPDATE account_progress SET xp = xp + ? WHERE account_id = ?'),
    setSkins: db.prepare('UPDATE account_progress SET skin_character = ?, skin_weapon = ? WHERE account_id = ?'),
    weaponKills: db.prepare('SELECT weapon, kills FROM account_weapon_kills WHERE account_id = ? ORDER BY kills DESC, weapon'),
    addWeaponKills: db.prepare(`INSERT INTO account_weapon_kills (account_id, weapon, kills) VALUES (?, ?, ?)
      ON CONFLICT(account_id, weapon) DO UPDATE SET kills = kills + excluded.kills`),
    mapWins: db.prepare('SELECT map, wins FROM account_map_wins WHERE account_id = ?'),
    addMapWin: db.prepare(`INSERT INTO account_map_wins (account_id, map, wins) VALUES (?, ?, 1)
      ON CONFLICT(account_id, map) DO UPDATE SET wins = wins + 1`),
    achievements: db.prepare('SELECT achievement AS id, unlocked_at AS at FROM account_achievements WHERE account_id = ? ORDER BY unlocked_at, achievement'),
    addAchievement: db.prepare('INSERT OR IGNORE INTO account_achievements (account_id, achievement, unlocked_at) VALUES (?, ?, ?)'),
    account: db.prepare('SELECT id, name, created_at AS createdAt FROM accounts WHERE id = ?'),
    accountByKey: db.prepare('SELECT id, name, created_at AS createdAt FROM accounts WHERE name_key = ?'),
    stats: db.prepare(`SELECT matches, wins, kills, deaths, damage, best_place AS bestPlace, last_played AS lastPlayed
      FROM player_stats WHERE name = ?`),
    rating: db.prepare('SELECT season, rating, peak, games, wins, kills FROM ranked_ratings WHERE account_id = ? AND season = ?'),
    lastRating: db.prepare('SELECT season, rating, peak FROM ranked_ratings WHERE account_id = ? AND season < ? ORDER BY season DESC LIMIT 1'),
    ratings: db.prepare('SELECT season, rating, peak, games, wins, kills FROM ranked_ratings WHERE account_id = ? ORDER BY season DESC'),
    bestPeak: db.prepare('SELECT MAX(peak) AS peak FROM ranked_ratings WHERE account_id = ?'),
    insertRating: db.prepare('INSERT OR IGNORE INTO ranked_ratings (account_id, season, rating, peak, updated_at) VALUES (?, ?, ?, ?, ?)'),
    updateRating: db.prepare(`UPDATE ranked_ratings SET rating = @rating, peak = MAX(peak, @rating), games = games + 1,
      wins = wins + @win, kills = kills + @kills, updated_at = @now WHERE account_id = @id AND season = @season`),
    rankedTop: db.prepare(`SELECT a.name, r.rating, r.peak, r.games, r.wins FROM ranked_ratings r JOIN accounts a ON a.id = r.account_id
      WHERE r.season = ? AND r.games > 0 ORDER BY r.rating DESC, r.games DESC LIMIT ?`),
    recent: db.prepare(`SELECT m.id, m.ended_at AS endedAt, m.duration_s AS duration, m.mode, m.map, m.ranked, m.team_size AS team,
      m.participants, mp.place, mp.kills, mp.damage, mp.character
      FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.account_id = ? ORDER BY m.id DESC LIMIT ?`),
  };

  // Fortschrittszeile anlegen. Wer schon vor 1.43.0 gespielt hat, bekommt XP und Erfolge aus der bisherigen Statistik.
  // Liefert null, wenn es das Konto nicht (mehr) gibt (z. B. während der Partie gelöscht).
  function ensure(accountId, name) {
    let row = st.progress.get(accountId);
    if (row) return row;
    if (!st.account.get(accountId)) return null;
    const stats = name ? st.stats.get(name) : null;
    st.insertProgress.run(accountId, legacyXp(stats));
    if (stats) {
      const totals = totalsFor(accountId, name);
      const at = now().toISOString();
      for (const id of newAchievements([], totals, null)) st.addAchievement.run(accountId, id, at);
    }
    row = st.progress.get(accountId);
    return row;
  }

  function ownedAchievements(accountId) {
    return st.achievements.all(accountId).map((a) => a.id).filter((id) => ACHIEVEMENT_IDS.includes(id));
  }

  // Summen für die Erfolge
  function totalsFor(accountId, name) {
    const s = (name && st.stats.get(name)) || {};
    const pr = st.progress.get(accountId) || {};
    const weaponKills = Object.fromEntries(st.weaponKills.all(accountId).map((r) => [r.weapon, r.kills]));
    const mapWins = Object.fromEntries(st.mapWins.all(accountId).map((r) => [r.map, r.wins]));
    const peak = st.bestPeak.get(accountId)?.peak;
    return {
      matches: s.matches || 0, wins: s.wins || 0, kills: s.kills || 0, damage: s.damage || 0,
      headshots: pr.headshots || 0, revives: pr.revives || 0, longestKill: pr.longestKill || 0,
      weaponKills, mapWins, duoWins: pr.duoWins || 0, squadWins: pr.squadWins || 0,
      rankedTier: peak != null ? tierIndex(peak) : -1,
      level: levelFromXp(pr.xp || 0).level,
    };
  }

  // Wertung der laufenden Saison (beim ersten Ranked-Spiel der Saison mit weichem Rücksetzen angelegt)
  function seasonRating(accountId, season) {
    let r = st.rating.get(accountId, season);
    if (!r) {
      const prev = st.lastRating.get(accountId, season);
      const start = seasonStartRating(prev ? prev.rating : null);
      st.insertRating.run(accountId, season, start, start, now().toISOString());
      r = st.rating.get(accountId, season);
    }
    return r;
  }

  // Elo-Ergebnisse einer Ranked-Partie (vor dem Speichern der einzelnen Personen berechnet)
  function rankedResults(m) {
    const season = seasonAt(now().getTime()).number;
    const players = m.participants.map((p) => {
      const rated = !p.isBot && p.accountId && st.account.get(p.accountId);
      const r = rated ? seasonRating(p.accountId, season) : null;
      return { key: rated ? p.accountId : `bot${p.id}`, rating: r ? r.rating : null, games: r ? r.games : 0, place: p.place, team: m.teamSize > 1 ? p.team : null };
    });
    return { season, results: eloResults(players) };
  }

  // Eine Person nach der Partie: XP, Statistik, Erfolge, Skins, Ranked. Liefert die Belohnungen für die Anzeige.
  function award(p, m, ranked) {
    const id = p.accountId;
    const name = p.accountName || p.name;
    const before = ensure(id, name);
    if (!before) return null;
    const achievedBefore = ownedAchievements(id);
    const levelBefore = levelFromXp(before.xp).level;
    const total = m.teamCount || m.participants.length;
    const won = p.place === 1;
    const gained = matchXp({ place: p.place, total, kills: p.kills, damage: p.damage, revives: p.revives || 0, seconds: p.seconds || 0, ranked: !!m.ranked });
    st.updateProgress.run({
      id, xp: gained.total, headshots: p.headshots || 0, revives: p.revives || 0, longest: Math.round(p.longestKill || 0),
      seconds: Math.round(p.seconds || 0), top10: p.place <= 10 ? 1 : 0,
      duoWin: won && m.teamSize === 2 ? 1 : 0, squadWin: won && m.teamSize === 4 ? 1 : 0,
    });
    for (const [weapon, n] of Object.entries(p.weaponKills || {})) {
      if (KILL_WEAPONS.has(weapon) && n > 0) st.addWeaponKills.run(id, weapon, n | 0);
    }
    if (won && m.map) st.addMapWin.run(id, m.map);

    let rankedInfo = null;
    const res = ranked?.results.get(id);
    if (res) {
      st.updateRating.run({ id, season: ranked.season, rating: res.after, win: won ? 1 : 0, kills: p.kills, now: now().toISOString() });
      rankedInfo = { season: ranked.season, before: res.before, after: res.after, delta: res.delta, tierBefore: tierFor(res.before).id, tierAfter: tierFor(res.after).id };
    }

    const totals = totalsFor(id, name);
    const unlocked = newAchievements(achievedBefore, totals, {
      kills: p.kills, place: p.place, won, damage: p.damage, team: m.teamSize, map: m.map, longestKill: p.longestKill || 0, ranked: !!m.ranked,
    });
    const at = now().toISOString();
    let bonus = 0;
    for (const a of unlocked) {
      st.addAchievement.run(id, a, at);
      bonus += achievementById(a)?.xp || 0;
    }
    if (bonus) st.addXp.run(bonus, id);
    const xpAfter = before.xp + gained.total + bonus;
    const lv = levelFromXp(xpAfter);
    return {
      xp: gained,
      achievementXp: bonus,
      xpBefore: before.xp,
      xpAfter,
      levelBefore,
      level: lv,
      achievements: unlocked,
      skins: newlyUnlocked(levelBefore, lv.level, achievedBefore, [...achievedBefore, ...unlocked]),
      ranked: rankedInfo,
    };
  }

  // Ausrüstung beim Beitritt: geprüfte Skins und Level
  function loadout(accountId, name) {
    const row = ensure(accountId, name);
    if (!row) return null;
    const level = levelFromXp(row.xp).level;
    const skins = sanitizeSkins({ character: row.skinCharacter, weapon: row.skinWeapon }, level, ownedAchievements(accountId));
    return { level, skins };
  }

  function setSkins(accountId, name, wanted) {
    const row = ensure(accountId, name);
    if (!row) return null;
    const level = levelFromXp(row.xp).level;
    const owned = ownedAchievements(accountId);
    const current = { character: row.skinCharacter, weapon: row.skinWeapon };
    const skins = sanitizeSkins({ ...current, ...wanted }, level, owned);
    st.setSkins.run(skins.character, skins.weapon, accountId);
    return skins;
  }

  function buildProfile(account) {
    const row = ensure(account.id, account.name);
    const stats = st.stats.get(account.name) || { matches: 0, wins: 0, kills: 0, deaths: 0, damage: 0, bestPlace: null, lastPlayed: null };
    const weaponKills = st.weaponKills.all(account.id);
    const achievements = st.achievements.all(account.id).filter((a) => ACHIEVEMENT_IDS.includes(a.id));
    const owned = achievements.map((a) => a.id);
    const lv = levelFromXp(row.xp);
    const season = seasonAt(now().getTime());
    const ratings = st.ratings.all(account.id);
    const current = ratings.find((r) => r.season === season.number) || null;
    const prevSeason = ratings.find((r) => r.season < season.number);
    const rating = current ? current.rating : seasonStartRating(prevSeason ? prevSeason.rating : null);
    return {
      name: account.name,
      since: account.createdAt,
      xp: row.xp,
      level: lv,
      stats: {
        ...stats,
        kd: stats.deaths ? Math.round((stats.kills / stats.deaths) * 100) / 100 : stats.kills,
        winRate: stats.matches ? Math.round((stats.wins / stats.matches) * 1000) / 10 : 0,
        avgDamage: stats.matches ? Math.round(stats.damage / stats.matches) : 0,
        headshots: row.headshots, revives: row.revives, longestKill: row.longestKill, playSeconds: row.playSeconds,
        top10: row.top10, duoWins: row.duoWins, squadWins: row.squadWins,
      },
      favoriteWeapon: weaponKills.find((w) => w.weapon !== 'crash') || null,
      weaponKills,
      achievements,
      ranked: {
        season: season.number, seasonStart: season.start, seasonEnd: season.end,
        rating, tier: tierFor(rating).id,
        peak: current ? current.peak : rating, games: current ? current.games : 0, wins: current ? current.wins : 0, kills: current ? current.kills : 0,
        history: ratings.filter((r) => r.season !== season.number).map((r) => ({ ...r, tier: tierFor(r.peak).id })),
      },
      recent: st.recent.all(account.id, 10),
      skins: {
        equipped: sanitizeSkins({ character: row.skinCharacter, weapon: row.skinWeapon }, lv.level, owned),
        unlocked: unlockedSkins(lv.level, owned),
      },
    };
  }

  return {
    ensure,
    award,
    rankedResults,
    loadout,
    setSkins,
    profile: (accountId) => {
      const account = st.account.get(accountId);
      return account ? buildProfile(account) : null;
    },
    publicProfile: (nameKey) => {
      const account = st.accountByKey.get(nameKey);
      return account ? buildProfile(account) : null;
    },
    rankedLeaderboard: (limit = 10) => {
      const season = seasonAt(now().getTime()).number;
      return { season, players: st.rankedTop.all(season, limit).map((r) => ({ ...r, tier: tierFor(r.rating).id })) };
    },
    START_RATING,
  };
}
