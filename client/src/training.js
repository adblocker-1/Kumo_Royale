// Trainingsplatz im Client: Trefferstatistik (aus den Treffer-Effekten des Servers) und Tasten, mit denen man
// Tageszeit und Wetter durchschaltet (nur die eigene Ansicht, ändert nichts am Spiel).
import { TIMES, WEATHERS, TIME_LABELS, WEATHER_LABELS } from '../../shared/conditions.js';

export const TRAINING_KEYS = { time: 'KeyN', weather: 'KeyB', reset: 'KeyK' };
const KEY_LABELS = { KeyN: 'N', KeyB: 'B', KeyK: 'K' };

const escape = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

export function nextOf(list, value) {
  return list[(list.indexOf(value) + 1) % list.length];
}

export class TrainingStats {
  constructor() {
    this.reset();
  }

  reset() {
    this.shots = 0; // Kugeln bzw. Schrotkugeln
    this.hits = 0;
    this.heads = 0;
    this.damage = 0;
    this.downs = 0;
    this.last = null; // { name, dist, d, hs }
    this.dirty = true;
  }

  // Effekte aus dem Snapshot: 't' = eigener Schuss (h = 1: Figur getroffen), 'h' = Schaden
  onFx(f, myId, distanceTo) {
    if (f.k === 't' && f.s === myId) {
      this.shots++;
      this.dirty = true;
    } else if (f.k === 'h' && f.a === myId && f.v !== myId) {
      this.hits++;
      if (f.hs) this.heads++;
      this.damage += f.d;
      this.last = { ...distanceTo(f.v), d: f.d, hs: !!f.hs };
      this.dirty = true;
    }
  }

  onDown() {
    this.downs++;
    this.dirty = true;
  }

  get accuracy() {
    return this.shots ? Math.round((Math.min(this.hits, this.shots) / this.shots) * 100) : 0;
  }

  html(cond) {
    const last = this.last
      ? `${escape(this.last.name)} · ${Math.round(this.last.dist)} m · ${this.last.d}${this.last.hs ? ' · head' : ''}`
      : '–';
    const k = (code) => `<kbd>${KEY_LABELS[code]}</kbd>`;
    return `<b class="tp-title">Training ground</b>
      <span class="tp-row"><small>Hits</small><b>${this.hits}/${this.shots}</b><small>${this.accuracy} %</small></span>
      <span class="tp-row"><small>Headshots</small><b>${this.heads}</b><small>Damage</small><b>${this.damage}</b></span>
      <span class="tp-row"><small>Targets down</small><b>${this.downs}</b></span>
      <span class="tp-row tp-last"><small>Last hit</small><b>${last}</b></span>
      <span class="tp-keys">${k(TRAINING_KEYS.time)} ${TIME_LABELS[cond.time]} · ${k(TRAINING_KEYS.weather)} ${WEATHER_LABELS[cond.weather]} · ${k(TRAINING_KEYS.reset)} reset stats</span>`;
  }
}

// Taste auf dem Trainingsplatz: liefert die neuen Bedingungen bzw. 'reset' oder null
export function trainingKey(code, cond) {
  if (code === TRAINING_KEYS.time) return { ...cond, time: nextOf(TIMES, cond.time) };
  if (code === TRAINING_KEYS.weather) return { ...cond, weather: nextOf(WEATHERS, cond.weather) };
  if (code === TRAINING_KEYS.reset) return 'reset';
  return null;
}
