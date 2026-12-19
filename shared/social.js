// Teamspiel und Soziales (gemeinsam für Server und Client): Markierungen (Pings), Chat, Party,
// Freundesliste und private Lobbys.
import { sanitizeTeamSize } from './teams.js';

// ---------- Markierungen (Pings) ----------

// Arten: Ort („hierhin“), Gegner, Beute, Fahrzeug
export const PING_KINDS = ['go', 'enemy', 'loot', 'vehicle'];
// Wie lange eine Markierung zu sehen ist (Sekunden). Gegner kürzer: Die Stelle veraltet schnell.
export const PING_SECONDS = { go: 15, enemy: 8, loot: 20, vehicle: 15 };
export const PING_RANGE = 600; // m: so weit reicht der Markierungsstrahl
export const PING_BURST = 3; // so viele Markierungen auf einmal …
export const PING_REFILL = 0.8; // … danach eine neue je 0,8 s (gegen Dauerklicken)

// ---------- Chat ----------

export const CHAT_MAX = 120; // Zeichen je Nachricht
export const CHAT_BURST = 4; // Nachrichten auf einmal …
export const CHAT_REFILL = 1.5; // … danach eine neue je 1,5 s

// Chattext säubern: Steuerzeichen und unsichtbare Zeichen raus, Leerraum zusammenfassen, kürzen.
// Liefert null, wenn nichts übrig bleibt.
export function sanitizeChat(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CHAT_MAX)
    .trim();
  return text ? text : null;
}

// Einfacher Eimer gegen Fluten: take() ist true, solange noch ein Platz frei ist
export class TokenBucket {
  constructor(burst, refillSeconds, now = () => Date.now()) {
    this.burst = burst;
    this.refillMs = refillSeconds * 1000;
    this.now = now;
    this.tokens = burst;
    this.last = now();
  }

  take() {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + (t - this.last) / this.refillMs);
    this.last = t;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

// ---------- Party ----------

export const PARTY_MAX = 4; // so groß wie ein Squad
// Code ohne leicht verwechselbare Zeichen (0/O, 1/I/L)
export const PARTY_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PARTY_CODE_LENGTH = 6;

export function sanitizePartyCode(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== PARTY_CODE_LENGTH) return null;
  for (const c of code) if (!PARTY_CODE_ALPHABET.includes(c)) return null;
  return code;
}

// Zufälliger Code aus dem Alphabet; rand() liefert Zahlen in [0, 1)
export function randomCode(rand = Math.random, length = PARTY_CODE_LENGTH) {
  let out = '';
  for (let i = 0; i < length; i++) out += PARTY_CODE_ALPHABET[Math.floor(rand() * PARTY_CODE_ALPHABET.length)];
  return out;
}

// Passt eine Party in diesen Modus? Solo: alle in dieselbe Partie, aber jede Person für sich.
export function partyFitsMode(partySize, teamSize) {
  const size = sanitizeTeamSize(teamSize);
  return size === 1 || partySize <= size;
}

// ---------- Teams mit Partys ----------

/**
 * Team-Nummern (ab 1) für die Menschen in Beitrittsreihenfolge. Mitglieder derselben Party (gleicher
 * Schlüssel in party, null = allein) kommen in dasselbe Team. Jede Gruppe kommt in das erste Team mit genug
 * freien Plätzen. Ohne Partys entspricht das teamForIndex (Team = Index / Teamgröße).
 * Liefert ein Array gleicher Länge oder null, wenn die Gruppen nicht in teamCount Teams passen.
 */
export function arrangeTeams(humans, teamSize, teamCount = Infinity) {
  const size = sanitizeTeamSize(teamSize);
  const result = new Array(humans.length).fill(0);
  if (size === 1) {
    if (humans.length > teamCount) return null;
    return result.map((_, i) => i + 1);
  }
  // Gruppen in Reihenfolge des ersten Mitglieds
  const groups = [];
  const byKey = new Map();
  humans.forEach((h, i) => {
    const key = h && h.party != null ? h.party : null;
    if (key === null) {
      groups.push([i]);
      return;
    }
    let g = byKey.get(key);
    if (!g) {
      g = [];
      byKey.set(key, g);
      groups.push(g);
    }
    g.push(i);
  });
  const free = []; // freie Plätze je Team (Index 0 = Team 1)
  for (const g of groups) {
    if (g.length > size) return null;
    let t = free.findIndex((f) => f >= g.length);
    if (t < 0) {
      if (free.length >= teamCount) return null;
      free.push(size);
      t = free.length - 1;
    }
    free[t] -= g.length;
    for (const i of g) result[i] = t + 1;
  }
  return result;
}
