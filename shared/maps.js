// Karten: Größe, Zonenablauf, Teilnehmerzahl und Aufbau je Karte.
// Server und Client erzeugen aus Karte + Seed dieselbe Welt (shared/world.js).
import { DISTRICTS } from './districts.js';
import { ZONE_PHASES, ZONE_MOVE } from './constants.js';

// Hotspot-Arten des Tals (Reihenfolge = Verteilung auf dem Ring)
const VALLEY_HOTSPOTS = [
  { kind: 'fort', label: 'Castle Ruin' }, { kind: 'market', label: 'Market' }, { kind: 'quarry', label: 'Quarry' },
  { kind: 'camp', label: 'Camp' }, { kind: 'fort', label: 'North Watch' }, { kind: 'market', label: 'Bazaar' },
  { kind: 'quarry', label: 'Mine' }, { kind: 'camp', label: 'Rest Stop' },
];

export const MAPS = {
  // Das bisherige große Tal (unverändert)
  bergtal: {
    id: 'bergtal',
    name: 'Mountain Valley',
    tagline: 'Wide valley · 900 m · 8 minutes',
    preview: 'bergtal.png',
    kind: 'valley',
    half: 450,
    singlePlayers: 50,
    maxPlayers: 50,
    districts: DISTRICTS,
    zone: { phases: ZONE_PHASES, move: ZONE_MOVE, finalDps: 20 },
    dragon: { offset: 160 },
    // Fahrzeuge: im Tal nur Motorräder (neben Dörfern, Brunnen und Schreinen)
    vehicles: { moto: 14 },
    // Zerstörbare Holzdeckung (1.42.0): Reihen aus Lattenzäunen, Bretterwände
    breakables: { fences: 55, planks: 40 },
    valley: {
      villageRings: [0.2, 0.42, 0.64, 0.86],
      villageCounts: [4, 7, 10, 13],
      crates: 260, walls: 240, rocks: 280, trees: 940, openLoot: 280, flowers: 1600,
      towers: 12, shrines: 28, carts: 48, hills: 16, coverNests: 70,
      hotspots: VALLEY_HOTSPOTS,
      hillStart: 140, hillFull: 300,
    },
  },

  // Kleine Karte für schnelle Runden: 380 × 380 m, 16 Teilnehmende, Zone in gut drei Minuten zu,
  // alle starten mit einer Pistole, mehr und bessere Beute auf engem Raum.
  kirschhof: {
    id: 'kirschhof',
    name: 'Cherry Grove',
    tagline: 'Quick round · 380 m · 3 minutes',
    preview: 'kirschhof.webp',
    kind: 'valley',
    half: 190,
    singlePlayers: 32,
    maxPlayers: 32,
    districts: [
      { x: 0, z: -58, name: 'Cherry Hall', label: 'Hall', color: '#b0486a', style: 'atelier' },
    ],
    zone: {
      phases: [
        { wait: 25, shrink: 20, radius: 150, dps: 3 },
        { wait: 20, shrink: 16, radius: 98, dps: 5 },
        { wait: 15, shrink: 13, radius: 56, dps: 8 },
        { wait: 11, shrink: 10, radius: 26, dps: 11 },
        { wait: 8, shrink: 8, radius: 11, dps: 14 },
      ],
      move: { time: 40, hop: 6, speed: 2.6, dps: 16 },
      finalDps: 22,
    },
    dragon: { offset: 60 },
    vehicles: null, // keine Fahrzeuge auf der kleinen Karte
    fast: { startWeapon: 'pistol', richLoot: true, lootChance: 1.25 },
    breakables: { fences: 16, planks: 14 },
    valley: {
      villageRings: [0.42, 0.82],
      villageCounts: [3, 6],
      crates: 80, walls: 55, rocks: 45, trees: 150, openLoot: 120, flowers: 380,
      towers: 4, shrines: 8, carts: 12, hills: 4, coverNests: 30,
      hotspots: [
        { kind: 'fort', label: 'Castle Ruin' }, { kind: 'market', label: 'Market' },
        { kind: 'quarry', label: 'Quarry' }, { kind: 'camp', label: 'Camp' },
      ],
      hillStart: 70, hillFull: 160,
    },
  },

  // Große Stadtkarte nach dem Vorbild Tokio: Straßenraster mit Hochhäusern, Kreuzung,
  // Fernsehturm, Schreinpark, Fluss mit Brücken und Hochbahn. 1000 × 1000 m.
  tokio: {
    id: 'tokio',
    name: 'Tokyo',
    tagline: 'Big city · 1000 m · 9 minutes',
    preview: 'tokio.webp',
    kind: 'city',
    half: 500,
    singlePlayers: 100,
    maxPlayers: 100,
    districts: [
      { x: 160, z: 96, name: 'Central Station', label: 'Station', color: '#3a6c8c', style: 'school' },
      { x: -224, z: 96, name: 'Sakura Department Store', label: 'Store', color: '#b0486a', style: 'atelier' },
      { x: 96, z: -288, name: 'City Library', label: 'Library', color: '#3c4a86', style: 'archive' },
      { x: -352, z: -96, name: 'City Hall', label: 'City Hall', color: '#6b5a2e', style: 'school' },
      { x: 352, z: 352, name: 'Harbor Market', label: 'Harbor', color: '#2f6b55', style: 'atelier' },
    ],
    zone: {
      phases: [
        { wait: 75, shrink: 55, radius: 430, dps: 2 },
        { wait: 55, shrink: 45, radius: 310, dps: 3 },
        { wait: 40, shrink: 35, radius: 200, dps: 5 },
        { wait: 30, shrink: 28, radius: 110, dps: 7 },
        { wait: 20, shrink: 20, radius: 55, dps: 9 },
        { wait: 14, shrink: 16, radius: 26, dps: 12 },
      ],
      move: ZONE_MOVE,
      finalDps: 20,
    },
    dragon: { offset: 180 },
    // Fahrzeuge: Autos und Motorräder auf den Straßen
    vehicles: { car: 11, sport: 5, moto: 14 },
    // Zerstörbare Holzdeckung (1.42.0): Bauzäune auf den Straßen, Holzzäune im Schreinpark
    breakables: { barriers: 70, fences: 10 },
    // Shinkansen rast ein paar Mal pro Runde über die Hochbahn (shared/shinkansen.js)
    shinkansen: true,
  },
};

export const MAP_IDS = Object.keys(MAPS);
export const DEFAULT_MAP = 'bergtal';

export function getMap(id) {
  return MAPS[id] || MAPS[DEFAULT_MAP];
}

// Radius, bei dem die Zone die ganze Karte abdeckt
export function zoneStartRadius(map) {
  return Math.ceil(map.half * Math.SQRT2);
}
