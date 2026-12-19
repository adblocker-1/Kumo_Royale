// Ausrüstung (1.42.0): Westen und Helme in drei Stufen, Heil-Items im Rucksack, Versorgungskisten (Airdrops)
// und zerstörbare Holzdeckung. Gemeinsame Werte für Server, KI und Client. Alle Werte sind Startannahmen
// ohne Playtest.

// ---------- Westen und Helme ----------
// Die Weste bestimmt, wie viel Schild man tragen kann (ohne Weste: kein Schild).
export const GEAR_TIERS = 3;
export const VEST_SHIELD = Object.freeze([0, 50, 75, 100]); // Index = Stufe (0 = keine Weste)
// Der Helm senkt den Schaden von Kopftreffern um diesen Anteil.
export const HELMET_REDUCE = Object.freeze([0, 0.2, 0.3, 0.4]);
export const TIER_NAMES = Object.freeze(['', 'Level 1', 'Level 2', 'Level 3']);
// Farben je Stufe (Beute, HUD, Figur): grau-blau, blau, violett
export const TIER_COLORS = Object.freeze(['#ffffff', '#9fb3c8', '#4aa8ff', '#b36bff']);

export function vestShield(tier) {
  return VEST_SHIELD[clampTier(tier)];
}

export function helmetFactor(tier) {
  return 1 - HELMET_REDUCE[clampTier(tier)];
}

export function clampTier(t) {
  return Math.max(0, Math.min(GEAR_TIERS, Math.floor(Number(t) || 0)));
}

// Soll eine Weste vom Boden (Stufe tier, gespeicherter Schild shield) die getragene ersetzen?
// Bessere Stufe immer; gleiche Stufe nur, wenn sie mehr Schild hat (dann wird getauscht).
export function vestBetter(myTier, myShield, tier, shield) {
  if (tier > myTier) return true;
  return tier === myTier && tier > 0 && shield > myShield + 0.5;
}

// ---------- Heil-Items ----------
// Index 0 Verband, 1 Medikit, 2 Schildtrank. Die Eingabe schickt h = Index + 1.
//   heal:   Lebenspunkte (Infinity = bis zum Maximum), shield: Schildpunkte (bis zur Westengrenze)
//   time:   Sekunden bis zur Wirkung (Laufen geht, Sprinten/Schießen/Zielen/Nachladen bricht ab)
//   max:    so viele trägt man höchstens, pickup: so viele liegen in einem Fund
export const HEAL_KINDS = Object.freeze(['bandage', 'medkit', 'potion']);
export const HEALS = Object.freeze({
  bandage: { name: 'Bandage', heal: 20, shield: 0, time: 2.5, max: 8, pickup: 3, color: '#f2e6c9' },
  medkit: { name: 'Medkit', heal: Infinity, shield: 0, time: 6, max: 3, pickup: 1, color: '#ff4d6d' },
  potion: { name: 'Shield Potion', heal: 0, shield: 50, time: 3.5, max: 4, pickup: 2, color: '#4aa8ff' },
});

export function healStats(index) {
  return HEALS[HEAL_KINDS[index]] || null;
}

// Bringt das Item gerade etwas? (volle LP: kein Verband/Medikit; voller Schild oder keine Weste: kein Trank)
export function healUseful(index, s) {
  const H = healStats(index);
  if (!H) return false;
  if (H.heal > 0) return s.hp < s.maxHp - 0.5;
  return s.vest > 0 && s.armor < vestShield(s.vest) - 0.5;
}

// Automatische Wahl (Taste Q, auch für die KI): Medikit bei wenig LP, sonst Verband, sonst Schildtrank.
// s = { hp, maxHp, armor, vest, heals: [Verband, Medikit, Trank] }; liefert den Index oder -1.
export function pickHeal(s) {
  const has = (i) => (s.heals[i] || 0) > 0 && healUseful(i, s);
  const missing = s.maxHp - s.hp;
  if (missing > 0.5) {
    // Medikit lohnt sich, wenn mehr als zwei Verbände fehlen oder keine Verbände da sind
    if (has(1) && (missing > HEALS.bandage.heal * 2 || !has(0))) return 1;
    if (has(0)) return 0;
  }
  if (has(2)) return 2;
  return -1;
}

// Wirkung eines fertig benutzten Items auf s (verändert s)
export function applyHeal(index, s) {
  const H = healStats(index);
  if (!H) return;
  if (H.heal > 0) s.hp = Math.min(s.maxHp, s.hp + H.heal);
  if (H.shield > 0) s.armor = Math.min(vestShield(s.vest), s.armor + H.shield);
}

// ---------- Versorgungskisten (Airdrops) ----------
export const AIRDROP = Object.freeze({
  first: 85, // s nach Partiestart (Kirschhof: firstFast)
  firstFast: 40,
  every: 95, // s zwischen zwei Kisten
  everyFast: 45,
  height: 90, // m über dem Boden erscheint die Kiste am Fallschirm
  fallSpeed: 4.5, // m/s Sinken (≈ 20 s bis zur Landung)
  openRange: 2.8, // m zum Öffnen (Taste E)
  smokeAfter: 30, // s nach dem Öffnen verzieht sich der Rauch
  half: 0.75, // halbe Kantenlänge der Kiste (Hindernis nach der Landung)
  boxHeight: 1.1,
});

// Kisten je Karte (nach Teilnehmerzahl): Kirschhof 2, Bergtal 3, Tokio 4
export function airdropCount(map) {
  if (map.fast) return 2;
  return map.kind === 'city' ? 4 : 3;
}

// Höhe der Kiste über ihrem Landepunkt zur Partiezeit t (0 = gelandet)
export function airdropHeight(drop, t) {
  return Math.max(0, AIRDROP.height - Math.max(0, t - drop.t0) * AIRDROP.fallSpeed);
}

export function airdropLandTime(t0) {
  return t0 + AIRDROP.height / AIRDROP.fallSpeed;
}

// Waffen in der Kiste: immer legendär
export const AIRDROP_WEAPONS = Object.freeze([['sniper', 22], ['lmg', 20], ['rifle', 18], ['dmr', 18], ['autoshotgun', 12], ['smg', 10]]);
export const AIRDROP_ROCKET_CHANCE = 0.35;

// ---------- Zerstörbare Holzdeckung ----------
// fence: Lattenzaun (hüfthoch, man kann darüber schießen), planks: Bretterwand (volle Deckung),
// barrier: Bauzaun aus Holz in Tokio (brusthoch). Länge je Teilstück, Dicke, Höhe, Lebenspunkte.
export const BREAKABLE = Object.freeze({
  fence: { len: 2.4, thick: 0.14, h: 1.15, hp: 90 },
  planks: { len: 2.4, thick: 0.2, h: 2.0, hp: 220 },
  barrier: { len: 2.6, thick: 0.18, h: 1.35, hp: 140 },
});
export const BREAKABLE_TYPES = Object.freeze(Object.keys(BREAKABLE));
// Fahrzeuge brechen durch, ab diesem Tempo (m/s), ohne selbst Schaden zu nehmen
export const BREAK_VEHICLE_SPEED = 4;
// Klinge und Explosionen machen mehr Schaden an Holz
export const BREAK_MELEE_FACTOR = 2.5;
export const BREAK_SPLASH_FACTOR = 2;
