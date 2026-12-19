// Ranked-Modus: Elo-Wertung je Saison. Eine Battle-Royale-Partie zählt als viele Duelle: Jede Person
// vergleicht ihre Platzierung mit allen anderen Teilnehmenden (außer dem eigenen Team). Besser platziert = Sieg,
// gleich = Remis, schlechter = Niederlage. Die Summe wird auf die Zahl der Gegner normiert, sodass eine Partie
// höchstens ±K Punkte bringt. KI-Gegner haben eine feste Wertung (BOT_RATING), sie selbst ändert sich nicht.

export const START_RATING = 1000;
export const BOT_RATING = 1000;
export const PLACEMENT_GAMES = 5; // die ersten Partien einer Saison zählen stärker
export const K_PLACEMENT = 64;
export const K_NORMAL = 40;
export const MIN_RATING = 0;

// Saisons: feste Länge ab dem Start der ersten Saison (UTC)
export const SEASON_EPOCH = Date.UTC(2026, 11, 19); // 19.12.2026
export const SEASON_DAYS = 56; // 8 Wochen
const DAY = 86400000;

export function seasonAt(now = Date.now()) {
  const n = Math.max(0, Math.floor((now - SEASON_EPOCH) / (SEASON_DAYS * DAY)));
  const start = SEASON_EPOCH + n * SEASON_DAYS * DAY;
  return { number: n + 1, start, end: start + SEASON_DAYS * DAY };
}

// Wertung zum Start einer neuen Saison: halber Weg zurück zum Startwert
export function seasonStartRating(previous) {
  if (previous == null) return START_RATING;
  return Math.round(START_RATING + (previous - START_RATING) / 2);
}

export const TIERS = [
  { id: 'bronze', name: 'Bronze', min: 0, color: '#b0743f' },
  { id: 'silver', name: 'Silver', min: 950, color: '#a9b4c2' },
  { id: 'gold', name: 'Gold', min: 1100, color: '#e6b53c' },
  { id: 'platinum', name: 'Platinum', min: 1250, color: '#4fc1c0' },
  { id: 'diamond', name: 'Diamond', min: 1400, color: '#7fb8ff' },
  { id: 'master', name: 'Master', min: 1600, color: '#c06bff' },
];

export function tierIndex(rating) {
  let i = 0;
  for (let k = 0; k < TIERS.length; k++) if (rating >= TIERS[k].min) i = k;
  return i;
}

export function tierFor(rating) {
  return TIERS[tierIndex(rating)];
}

// Erwartetes Ergebnis von a gegen b (0…1)
export function expected(a, b) {
  return 1 / (1 + 10 ** ((b - a) / 400));
}

/**
 * Neue Wertungen nach einer Partie.
 * players: [{ key, rating (null = KI), place, team, games (bisherige Partien der Saison) }]
 * Liefert Map key → { before, after, delta } nur für gewertete Personen (rating != null).
 */
export function eloResults(players) {
  const out = new Map();
  for (const p of players) {
    if (p.rating == null) continue;
    let sum = 0;
    let n = 0;
    for (const o of players) {
      if (o === p || (o.team != null && o.team === p.team)) continue;
      const actual = p.place < o.place ? 1 : p.place === o.place ? 0.5 : 0;
      sum += actual - expected(p.rating, o.rating ?? BOT_RATING);
      n++;
    }
    const k = (p.games || 0) < PLACEMENT_GAMES ? K_PLACEMENT : K_NORMAL;
    const delta = n ? Math.round((k * sum) / n) : 0;
    const after = Math.max(MIN_RATING, p.rating + delta);
    out.set(p.key, { before: p.rating, after, delta: after - p.rating });
  }
  return out;
}
