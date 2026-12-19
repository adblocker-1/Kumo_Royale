// Prüfung und Begrenzung aller vom Client gelieferten Werte.
import { CHARACTER_IDS, MAX_WEAPON_SLOTS } from '../../shared/characters.js';
import { KEY_MASK, MAX_PITCH } from '../../shared/constants.js';
import { MAP_IDS, DEFAULT_MAP } from '../../shared/maps.js';
import { sanitizeTeamSize } from '../../shared/teams.js';
import { HEAL_KINDS } from '../../shared/gear.js';

// Teamgröße aus dem Menü: 1 (Solo), 2 (Duo) oder 4 (Squad); alles andere = Solo
export const sanitizeTeam = sanitizeTeamSize;

const NAME_ALLOWED = /[^\p{L}\p{N} _.\-]/gu;

export function sanitizeName(raw) {
  if (typeof raw !== 'string') return defaultName();
  const cleaned = raw
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(NAME_ALLOWED, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
  return cleaned.length >= 2 ? cleaned : defaultName();
}

export function defaultName() {
  return `Player${Math.floor(1000 + Math.random() * 9000)}`;
}

// Generischer Name wie ihn defaultName() vergibt: „Player“ + nur Ziffern (z. B. Player4821), bis 1.36.0
// „Spieler“ + Ziffern (Spieler12312). Groß-/Kleinschreibung egal, weil die Rangliste Namen ohne Beachtung der
// Schreibung vergleicht. Bewusst eng: „Spieler“, „Player 7“ oder „SpielerX1“ zählen nicht.
const GENERIC_NAME = /^(spieler|player)[0-9]+$/i;

export function isGenericName(name) {
  return typeof name === 'string' && GENERIC_NAME.test(name);
}

export function sanitizeCharacter(raw) {
  return typeof raw === 'string' && CHARACTER_IDS.includes(raw) ? raw : CHARACTER_IDS[0];
}

export function sanitizeMap(raw) {
  return typeof raw === 'string' && MAP_IDS.includes(raw) ? raw : DEFAULT_MAP;
}

export function sanitizeMode(raw) {
  return raw === 'multi' ? 'multi' : 'single';
}

// Raumcodes: 4–8 Zeichen A–Z/0–9, sonst kein Code (öffentliches Matchmaking)
export function sanitizeRoomCode(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return code.length >= 4 ? code : null;
}

function finiteOr(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

// Eingabepaket { s: seq, k: Tastenbits, y: yaw, p: pitch, w: Waffenslot, v: Ansichtszeit, h: Heil-Item }
// h = 1 Verband, 2 Medikit, 3 Schildtrank (einmalige Anfrage wie w), sonst 0
// v = Serverzeit, zu der der Client die Gegner gerade darstellt (für den Lag-Ausgleich; der Raum begrenzt sie)
export function sanitizeInput(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = finiteOr(raw.s, NaN);
  if (!Number.isInteger(s) || s < 0 || s > 2 ** 31) return null;
  const k = Number.isInteger(raw.k) ? raw.k & KEY_MASK : 0;
  let y = finiteOr(raw.y, 0);
  y = ((y % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const p = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, finiteOr(raw.p, 0)));
  const w = Number.isInteger(raw.w) && raw.w >= 0 && raw.w <= MAX_WEAPON_SLOTS ? raw.w : -1;
  const v = typeof raw.v === 'number' && Number.isFinite(raw.v) && raw.v >= 0 ? raw.v : null;
  const h = Number.isInteger(raw.h) && raw.h >= 1 && raw.h <= HEAL_KINDS.length ? raw.h : 0;
  return { s, k, y, p, w, v, h };
}

// Gesammelte Eingaben (eine Nachricht pro Bild): höchstens INPUT_BATCH_LIMIT, ungültige fallen weg
export const INPUT_BATCH_LIMIT = 10;
export function sanitizeInputBatch(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(-INPUT_BATCH_LIMIT)) {
    const inp = sanitizeInput(item);
    if (inp) out.push(inp);
  }
  return out;
}
