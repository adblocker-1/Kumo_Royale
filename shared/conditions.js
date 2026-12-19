// Tageszeit und Wetter je Partie: zufällig, aber fest aus dem Seed der Partie. Server und Client rechnen
// dasselbe aus (der Server schickt es zusätzlich in matchStart mit). Eigener Zufallsstrom, Welt, Beute und
// Zone eines Seeds bleiben dadurch unverändert.
import { mulberry32, pickWeighted } from './rng.js';

export const TIMES = ['day', 'morning', 'evening', 'night'];
export const WEATHERS = ['clear', 'rain', 'fog'];

// Anteile (Annahme): meistens Tag und klar, Nacht in gut jeder fünften Partie
const TIME_WEIGHTS = [['day', 45], ['morning', 15], ['evening', 20], ['night', 20]];
const WEATHER_WEIGHTS = [['clear', 55], ['rain', 25], ['fog', 20]];

export const TIME_LABELS = { day: 'Day', morning: 'Morning', evening: 'Sunset', night: 'Night' };
export const WEATHER_LABELS = { clear: 'Clear', rain: 'Rain', fog: 'Fog' };

// Wie weit die KI-Gegner sehen (Anteil der normalen Sichtweite). Spieler sehen dasselbe Bild, die KI soll
// im Nebel und in der Nacht nicht weiter schauen als ein Mensch.
const TIME_SIGHT = { day: 1, morning: 1, evening: 0.95, night: 0.8 };
const WEATHER_SIGHT = { clear: 1, rain: 0.9, fog: 0.65 };

export const CLEAR_DAY = Object.freeze({ time: 'day', weather: 'clear' });

export function matchConditions(seed, mapId = null) {
  if (mapId === 'training') return CLEAR_DAY; // Trainingsplatz: im Spiel per Taste umschaltbar
  const rand = mulberry32((seed >>> 0) ^ 0x3a7e11c5);
  return { time: pickWeighted(rand, TIME_WEIGHTS), weather: pickWeighted(rand, WEATHER_WEIGHTS) };
}

// Unbekannte Werte (z. B. von einem älteren Server) fallen auf Tag und klar zurück
export function sanitizeConditions(c) {
  return {
    time: TIMES.includes(c?.time) ? c.time : 'day',
    weather: WEATHERS.includes(c?.weather) ? c.weather : 'clear',
  };
}

export function conditionsLabel(c) {
  const s = sanitizeConditions(c);
  return s.weather === 'clear' ? TIME_LABELS[s.time] : `${TIME_LABELS[s.time]} · ${WEATHER_LABELS[s.weather]}`;
}

export function sightFactor(c) {
  const s = sanitizeConditions(c);
  return TIME_SIGHT[s.time] * WEATHER_SIGHT[s.weather];
}

// Ansage zu Beginn der Partie (nicht bei Tag und klarem Himmel)
const TIME_NOTES = { morning: 'Early morning, low sun', evening: 'Sunset, long shadows', night: 'Night, moonlight only' };
const WEATHER_NOTES = { rain: 'rain and thunder', fog: 'thick fog, short sight' };
export function conditionsAnnouncement(c) {
  const s = sanitizeConditions(c);
  const parts = [];
  if (s.time !== 'day') parts.push(TIME_NOTES[s.time]);
  if (s.weather !== 'clear') parts.push(parts.length ? WEATHER_NOTES[s.weather] : WEATHER_NOTES[s.weather][0].toUpperCase() + WEATHER_NOTES[s.weather].slice(1));
  return parts.join(' · ');
}
