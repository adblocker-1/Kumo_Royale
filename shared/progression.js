// Level, Erfahrungspunkte (XP) und Erfolge. Gilt auf Server (Vergabe) und Client (Anzeige).
// Nur angemeldete Spieler sammeln dauerhaft XP; Gäste sehen nach der Partie, was sie verdient hätten.

export const LEVEL_CAP = 100;

// XP von Level n auf n + 1: am Anfang schnell, später langsamer, ab Level 21 gleichbleibend
export function xpToNext(level) {
  return Math.min(2500, 400 + 100 * (Math.max(1, level) - 1));
}

// Gesamt-XP → { level, into (XP im aktuellen Level), need (XP bis zum nächsten), max }
export function levelFromXp(xp) {
  let left = Math.max(0, Math.floor(Number(xp) || 0));
  let level = 1;
  while (level < LEVEL_CAP && left >= xpToNext(level)) {
    left -= xpToNext(level);
    level++;
  }
  const max = level >= LEVEL_CAP;
  return { level, into: max ? 0 : left, need: max ? 0 : xpToNext(level), max };
}

// Gesamt-XP, ab der ein Level erreicht ist
export function xpForLevel(level) {
  let xp = 0;
  for (let l = 1; l < Math.min(level, LEVEL_CAP); l++) xp += xpToNext(l);
  return xp;
}

export const XP = {
  match: 50, // fürs Mitspielen
  kill: 50,
  damagePer: 10, // 1 XP je 10 Schaden
  revive: 40,
  survivalPer: 10, // 1 XP je 10 s im Spiel
  placementMax: 200, // anteilig nach Platzierung (Platz 1 = voll)
  win: 300,
  rankedBonus: 0.25, // Ranked: +25 % auf alles
};

// XP einer Partie mit Aufschlüsselung. m = { place, total (Teams), kills, damage, revives, seconds, ranked }
export function matchXp(m) {
  const place = Math.max(1, m.place | 0);
  const total = Math.max(1, m.total | 0);
  const parts = [['Match played', XP.match]];
  if (m.kills > 0) parts.push([`Eliminations ×${m.kills}`, m.kills * XP.kill]);
  const dmg = Math.floor((m.damage || 0) / XP.damagePer);
  if (dmg > 0) parts.push(['Damage', dmg]);
  if (m.revives > 0) parts.push([`Revives ×${m.revives}`, m.revives * XP.revive]);
  const surv = Math.floor(Math.min(1800, m.seconds || 0) / XP.survivalPer);
  if (surv > 0) parts.push(['Survival', surv]);
  const placement = total > 1 ? Math.round(XP.placementMax * (total - place) / (total - 1)) : XP.placementMax;
  if (placement > 0) parts.push([`Placement #${place}`, placement]);
  if (place === 1) parts.push(['Victory', XP.win]);
  let sum = parts.reduce((s, [, v]) => s + v, 0);
  if (m.ranked) {
    const bonus = Math.round(sum * XP.rankedBonus);
    parts.push(['Ranked bonus', bonus]);
    sum += bonus;
  }
  return { total: sum, parts: parts.map(([label, xp]) => ({ label, xp })) };
}

// XP für Partien vor 1.43.0 (beim ersten Laden des Profils aus der bisherigen Statistik)
export function legacyXp(stats) {
  if (!stats) return 0;
  return (stats.matches || 0) * (XP.match + 60) + (stats.kills || 0) * XP.kill + (stats.wins || 0) * (XP.win + XP.placementMax)
    + Math.floor((stats.damage || 0) / XP.damagePer);
}

// Erfolge. check(t, m): t = Summen nach der Partie, m = diese Partie (oder null beim Nachholen aus der Statistik).
// t: { matches, wins, kills, damage, headshots, revives, longestKill, weaponKills: { id: n }, mapWins: { id: n },
//      squadWins, duoWins, rankedTier (0…5), level }
// m: { kills, place, won, damage, team, map, weaponKills, longestKill, ranked }
export const ACHIEVEMENTS = [
  { id: 'first-blood', name: 'First Blood', desc: 'Eliminate your first opponent.', xp: 100, check: (t) => t.kills >= 1 },
  { id: 'first-win', name: 'Last One Standing', desc: 'Win a match.', xp: 300, check: (t) => t.wins >= 1 },
  { id: 'hat-trick', name: 'Hat Trick', desc: 'Get 3 eliminations in one match.', xp: 150, check: (t, m) => !!m && m.kills >= 3 },
  { id: 'rampage', name: 'Rampage', desc: 'Get 10 eliminations in one match.', xp: 500, check: (t, m) => !!m && m.kills >= 10 },
  { id: 'pacifist', name: 'Pacifist', desc: 'Win a match without a single elimination.', xp: 300, check: (t, m) => !!m && m.won && m.kills === 0 },
  { id: 'heavy-hitter', name: 'Heavy Hitter', desc: 'Deal 1,000 damage in one match.', xp: 300, check: (t, m) => !!m && m.damage >= 1000 },
  { id: 'long-shot', name: 'Long Shot', desc: 'Eliminate someone from 150 m or more.', xp: 250, check: (t) => t.longestKill >= 150 },
  { id: 'headhunter', name: 'Headhunter', desc: 'Land 100 headshots.', xp: 300, skin: 'w-obsidian', check: (t) => t.headshots >= 100 },
  { id: 'medic', name: 'Field Medic', desc: 'Revive 10 teammates.', xp: 250, check: (t) => t.revives >= 10 },
  { id: 'demolition', name: 'Demolition', desc: 'Get 10 eliminations with grenades or rockets.', xp: 250, check: (t) => (t.weaponKills.frag || 0) + (t.weaponKills.rocket || 0) >= 10 },
  { id: 'blade-master', name: 'Blade Master', desc: 'Get 25 eliminations with the Energy Blade.', xp: 300, skin: 'c-ronin', check: (t) => (t.weaponKills.blade || 0) >= 25 },
  { id: 'squad-goals', name: 'Squad Goals', desc: 'Win a Squad match.', xp: 300, check: (t) => t.squadWins >= 1 },
  { id: 'dynamic-duo', name: 'Dynamic Duo', desc: 'Win a Duo match.', xp: 300, check: (t) => t.duoWins >= 1 },
  { id: 'globetrotter', name: 'Globetrotter', desc: 'Win on every map.', xp: 500, skin: 'w-jade', check: (t) => ['bergtal', 'kirschhof', 'tokio'].every((id) => (t.mapWins[id] || 0) >= 1) },
  { id: 'veteran', name: 'Veteran', desc: 'Play 50 matches.', xp: 400, check: (t) => t.matches >= 50 },
  { id: 'centurion', name: 'Centurion', desc: 'Get 100 eliminations.', xp: 500, skin: 'c-shadow', check: (t) => t.kills >= 100 },
  { id: 'champion', name: 'Champion', desc: 'Win 10 matches.', xp: 750, skin: 'c-champion', check: (t) => t.wins >= 10 },
  { id: 'ranked-gold', name: 'Gold Standard', desc: 'Reach Gold in Ranked.', xp: 400, skin: 'w-gold', check: (t) => t.rankedTier >= 2 },
  { id: 'ranked-diamond', name: 'Diamond Mind', desc: 'Reach Diamond in Ranked.', xp: 800, skin: 'w-diamond', check: (t) => t.rankedTier >= 4 },
];

export const ACHIEVEMENT_IDS = ACHIEVEMENTS.map((a) => a.id);

export function achievementById(id) {
  return ACHIEVEMENTS.find((a) => a.id === id) || null;
}

// Neu freigeschaltete Erfolge (noch nicht in have)
export function newAchievements(have, totals, match = null) {
  const owned = have instanceof Set ? have : new Set(have || []);
  return ACHIEVEMENTS.filter((a) => !owned.has(a.id) && a.check(totals, match)).map((a) => a.id);
}
