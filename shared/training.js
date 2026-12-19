// Trainingsplatz zum Einschießen: Aufbau, den Server (Ziele, Waffenständer) und Welt (flache Schießbahn,
// Deckung, Kletterturm) gemeinsam nutzen. Blickrichtung beim Start: nach Norden (-z), wie yaw = 0.

// Startpunkt hinter der Schießlinie
export const RANGE_SPAWN = { x: 0, z: 48 };
// Flache Schießbahn (ganz eben, damit auch das 150-m-Ziel frei steht)
export const RANGE_LANE = { x: 0, z: -32, hx: 26, hz: 96 };
// Schießlinie: niedrige Mauern als Auflage/Deckung (zum Üben von Ducken und Hervorschauen)
export const RANGE_LINE_Z = 43;

// Ziele (KI-Figuren ohne Waffe, schießen nicht zurück, stehen nach TARGET_RESPAWN Sekunden wieder auf).
// d = Entfernung zum Startpunkt, move = Hin- und Herlaufen quer zur Bahn (Weite in m, Tempo in m/s).
export const RANGE_TARGETS = [
  { name: '10 m', x: -3, d: 10 },
  { name: '25 m', x: 6, d: 25 },
  { name: '50 m', x: -5, d: 50 },
  { name: '75 m', x: 9, d: 75 },
  { name: '100 m', x: -2, d: 100 },
  { name: '150 m', x: 4, d: 150 },
  { name: 'Moving 30 m', x: 0, d: 30, move: { amp: 11, speed: 3.2 } },
  { name: 'Moving 60 m', x: 0, d: 60, move: { amp: 15, speed: 5.5 } },
  { name: 'Crouching 40 m', x: 14, d: 40, crouch: true },
];
export const TARGET_RESPAWN = 3;

// Waffenständer hinter dem Startpunkt: jede Waffe einmal gewöhnlich (vordere Reihe) und einmal legendär
// (hintere Reihe). Genommene Waffen liegen nach RACK_RESPAWN Sekunden wieder da.
export const RACK_WEAPONS = ['pistol', 'revolver', 'smg', 'shotgun', 'autoshotgun', 'rifle', 'lmg', 'dmr', 'sniper', 'rocket'];
export const RACK_ROWS = [{ z: 55, r: 0 }, { z: 58.5, r: 3 }];
export const RACK_SPACING = 2.6;
export const RACK_RESPAWN = 2;

export function rackSpots() {
  const spots = [];
  const n = RACK_WEAPONS.length;
  for (const row of RACK_ROWS) {
    RACK_WEAPONS.forEach((w, i) => {
      // Panzerfaust gibt es nur legendär: nur in der hinteren Reihe
      if (w === 'rocket' && row.r < 3) return;
      spots.push({ w, r: row.r, x: (i - (n - 1) / 2) * RACK_SPACING, z: row.z });
    });
  }
  return spots;
}

export function targetSpot(t) {
  return { x: t.x, z: RANGE_SPAWN.z - t.d };
}
