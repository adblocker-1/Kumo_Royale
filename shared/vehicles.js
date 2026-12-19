// Fahrzeuge: Auto und Motorrad. Server (maßgeblich) und Client (Vorhersage des eigenen Fahrzeugs)
// verwenden dieselbe Fahrphysik. Welche Karte welche Fahrzeuge hat, steht in shared/maps.js.
//
// Steuerung mit denselben Tastenbits wie zu Fuß:
//   FWD = Gas, BACK = Bremsen bzw. Rückwärts, LEFT/RIGHT = Lenken, JUMP = Handbremse.
// Ein- und Aussteigen (KEY.VEHICLE) erledigt der Server, nicht diese Physik.
import { KEY, GRAVITY, WATER_LEVEL, PLAYER_RADIUS, ARENA_HALF } from './constants.js';
import { collidersNear, groundHeight, pointInsideCollider, rayBox, bodyHeight, breakBreakable } from './world.js';
import { BREAK_VEHICLE_SPEED } from './gear.js';
import { fireAt } from './ruins.js';

// Reihenfolge ist Teil des Protokolls (Index im Snapshot): neue Typen nur hinten anhängen
export const VEHICLE_KINDS = ['car', 'moto', 'sport'];

// Werte sind Startannahmen ohne Playtest
export const VEHICLES = {
  car: {
    id: 'car', name: 'Jeep',
    hp: 520, // hält am meisten aus (Panzerfaust: 2 Volltreffer)
    occupant: 0.5, // Anteil des Schadens, der bei Insassen ankommt (Karosserie schützt am besten)
    maxSpeed: 28, // m/s (≈ 101 km/h)
    reverse: 8,
    accel: 10, // m/s² beim Anfahren (wird bis zur Höchstgeschwindigkeit flacher)
    brake: 24,
    steer: 1.75, // rad/s Lenkrate bei mittlerem Tempo
    length: 4.4, width: 2.0, height: 2.0,
    ram: 4.5, // Schaden je m/s über 3 m/s beim Überfahren
    crash: 9, // Fahrzeugschaden je m/s Aufprall über 7 m/s
    mass: 3,
    // Sitzplätze: a = vorwärts, b = rechts (m ab Fahrzeugmitte). Platz 0 = Fahrer (Lenkrad links)
    seats: [{ a: 0.05, b: -0.42 }, { a: 0.05, b: 0.42 }, { a: -0.8, b: -0.42 }, { a: -0.8, b: 0.42 }],
  },
  moto: {
    id: 'moto', name: 'Motorbike',
    hp: 200, // hält am wenigsten aus (Panzerfaust: 1 Volltreffer)
    occupant: 1, // keine Karosserie: voller Schaden
    maxSpeed: 24, // ≈ 86 km/h (langsamstes Fahrzeug)
    reverse: 4,
    accel: 12,
    brake: 26,
    steer: 2.25,
    length: 2.0, width: 0.7, height: 1.15,
    ram: 2.8,
    crash: 7,
    mass: 1,
    // Fahrer und Sozius hintereinander
    seats: [{ a: -0.08, b: 0 }, { a: -0.5, b: 0 }],
  },
  sport: {
    id: 'sport', name: 'Sports Car',
    hp: 380, // zwischen Motorrad und Jeep (Panzerfaust: 2 Volltreffer)
    occupant: 0.75, // leichte Karosserie: schützt weniger als der Jeep
    maxSpeed: 38, // ≈ 137 km/h (schnellstes Fahrzeug)
    reverse: 8,
    accel: 15,
    brake: 30,
    steer: 1.95,
    length: 4.4, width: 1.95, height: 1.4,
    ram: 4.0,
    crash: 10,
    mass: 2.5,
    // Fahrer und Beifahrer (tief sitzend)
    seats: [{ a: -0.2, b: -0.4 }, { a: -0.2, b: 0.4 }],
  },
};

// Fahrzeuge mit Karosserie (Insassen sitzen drinnen, Mitfahrer lehnen sich zum Schießen hinaus)
export function hasCabin(type) {
  return type !== 'moto';
}

// Höhe der Trefferzone beim Hinauslehnen (über dem Fahrzeugboden) je Typ
const LEAN_HIT = { car: [1.3, 2.0], sport: [0.75, 1.5] };

export const VEHICLE_STEP = 0.5; // so hohe Hindernisse (Bordstein, Brückenrand) überfährt man
export const ENTER_RANGE = 2.0; // m Abstand zur Fahrzeugkante zum Einsteigen
export const ROLL_DRAG = 2.4; // m/s² Ausrollen ohne Gas
export const HANDBRAKE = 0.55; // Anteil der Bremskraft bei gezogener Handbremse
export const EXPLOSION_RADIUS = 6;
export const EXPLOSION_DAMAGE = 70;
export const RUNOVER_MIN_SPEED = 4; // langsamer schiebt das Fahrzeug nur
export const CRASH_MIN_SPEED = 7;
export const MAX_GROUND_VY = 18; // m/s: steiler kann ein Fahrzeug am Boden nicht hoch- oder runterfahren
export const TAKEOFF_TOLERANCE = 0.02; // m je Schritt, die der Boden unter der Flugbahn liegen darf (Federweg)
export const LAND_IMPACT_MIN = 10; // m/s senkrecht zum Boden, ab denen eine Landung hörbar aufsetzt
// Ohne Schaden: Hindernisse bis zu dieser Höhe über dem Fahrzeugboden (Schutt, Kisten, Autowracks, Mauern,
// Zäune) bremsen nur. Häuser, Ruinen, Busse usw. machen bei hohem Tempo Schaden.
export const SOFT_OBSTACLE_HEIGHT = 2;
// Landungen machen erst ab dieser Fallhöhe Schaden (Hüpfer über Kuppen, Bordsteine und Kraterränder nicht)
export const LAND_SAFE_DROP = 8;
// Mitfahrer im Auto, die zielen oder schießen, lehnen sich so lange aus dem Fenster (treffbar)
export const LEAN_OUT_SECONDS = 1;

const TWO_PI = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function approach(v, target, amount) {
  if (v < target) return Math.min(target, v + amount);
  return Math.max(target, v - amount);
}

export function vehicleStats(type) {
  return VEHICLES[type] || VEHICLES.car;
}

// Neues Fahrzeug (Server). h = Fahrtrichtung wie die Blickrichtung der Figuren: vorwärts = (−sin h, −cos h)
export function createVehicle(id, type, x, y, z, h) {
  const T = vehicleStats(type);
  return {
    id, type, x, y, z, h, speed: 0, vy: 0, vx: 0, vz: 0, onGround: true, steer: 0,
    hp: T.hp, maxHp: T.hp, driver: null, seats: T.seats.map(() => null), dead: false, crash: 0,
  };
}

// Anzahl der Sitzplätze eines Fahrzeugtyps (Platz 0 = Fahrer)
export function seatCount(type) {
  return vehicleStats(type).seats.length;
}

// Weltposition eines Sitzplatzes (Boden des Fahrzeugs, y = v.y)
export function seatPosition(v, seat) {
  const S = vehicleStats(v.type).seats[seat] || vehicleStats(v.type).seats[0];
  return vehicleWorld(v, S.a, S.b);
}

/**
 * Wo ein Mitfahrer im Auto treffbar ist, wenn er sich zum Schießen aus dem Fenster lehnt:
 * Oberkörper vor dem Fenster auf seiner Seite, außerhalb der Karosserie. Liefert { x, z, y0, y1 }.
 */
export function leanOutSpot(v, seat) {
  const T = vehicleStats(v.type);
  const S = T.seats[seat] || T.seats[0];
  const side = (S.b < 0 ? -1 : 1) * (T.width / 2 + 0.05);
  const p = vehicleWorld(v, S.a, side);
  const [y0, y1] = LEAN_HIT[v.type] || LEAN_HIT.car;
  return { x: p.x, z: p.z, y0: v.y + y0, y1: v.y + y1 };
}

// Steigung des Geländes in Fahrtrichtung (nur das Gelände, keine Bordsteine oder Brücken)
function terrainSlope(world, x, z, fx, fz) {
  const e = 0.6;
  return (world.heightAt(x + fx * e, z + fz * e) - world.heightAt(x - fx * e, z - fz * e)) / (2 * e);
}

/**
 * Ein Fahrschritt. v = { type, x, y, z, h, speed, vy, onGround }. Liefert in v.crash die Aufprallstärke
 * dieses Schritts (m/s gegen Wand oder Boden, 0 = kein Aufprall; für Geräusch und Funken) und in v.harm
 * den Teil, der Schaden macht (0 bei niedrigen Hindernissen und kleinen Sprüngen); den Schaden rechnet der Server.
 * Wird identisch auf Server und Client ausgeführt.
 */
export function stepVehicle(world, v, keys, dt) {
  const T = vehicleStats(v.type);
  const throttle = (keys & KEY.FWD ? 1 : 0) - (keys & KEY.BACK ? 1 : 0);
  const steerIn = (keys & KEY.LEFT ? 1 : 0) - (keys & KEY.RIGHT ? 1 : 0);
  const hand = (keys & KEY.JUMP) !== 0;
  v.crash = 0;
  v.harm = 0;
  v.steer = steerIn;
  // Zerstörbare Holzdeckung: ab BREAK_VEHICLE_SPEED fährt das Fahrzeug einfach hindurch. Die IDs sammeln sich in
  // v.broke, bis Server bzw. Client sie abholen (und die Liste leeren).
  if (Math.abs(v.speed) >= BREAK_VEHICLE_SPEED && world.breakables?.length) breakThrough(world, v, T, dt);
  let sp = v.speed;
  let fx = -Math.sin(v.h);
  let fz = -Math.cos(v.h);

  // Wasser: knietief bremst, tief (Fluss in Tokio) fast Schritttempo
  const depth = WATER_LEVEL - v.y;
  const wet = v.onGround && depth > 0.1;
  const limit = wet ? (depth > 0.7 ? 0.2 : 0.55) : 1;
  const maxF = T.maxSpeed * limit;
  const maxR = T.reverse * limit;

  if (v.onGround) {
    // Unter 0,1 m/s gilt das Fahrzeug als stehend: Gas bzw. Rückwärts fährt dann los (auch am Hang)
    if (throttle > 0) sp = sp < -0.1 ? Math.min(0, sp + T.brake * dt) : Math.max(0, sp) + T.accel * (1 - 0.55 * Math.min(1, Math.max(0, sp) / T.maxSpeed)) * dt;
    else if (throttle < 0) sp = sp > 0.1 ? Math.max(0, sp - T.brake * dt) : Math.min(0, sp) - T.accel * 0.6 * dt;
    else sp = approach(sp, 0, ROLL_DRAG * dt);
    if (hand) sp = approach(sp, 0, T.brake * HANDBRAKE * dt);
    // Hangabtrieb entlang der Fahrtrichtung
    sp -= GRAVITY * 0.55 * terrainSlope(world, v.x, v.z, fx, fz) * dt;
    // Über dem Limit (z. B. ins Wasser gefahren) zügig abbremsen statt springen
    if (sp > maxF) sp = Math.max(maxF, sp - 14 * dt);
    if (sp < -maxR) sp = Math.min(-maxR, sp + 14 * dt);
    // Lenken: im Stand gar nicht, bei hohem Tempo etwas weniger; rückwärts andersherum
    const grip = Math.min(1, Math.abs(sp) / 4);
    const high = 1 - 0.45 * Math.min(1, Math.abs(sp) / T.maxSpeed);
    const rate = steerIn * T.steer * grip * high * (hand ? 1.5 : 1) * (sp < 0 ? -1 : 1);
    if (rate) {
      let h = v.h + rate * dt;
      if (h < 0) h += TWO_PI;
      else if (h >= TWO_PI) h -= TWO_PI;
      v.h = h;
      fx = -Math.sin(h);
      fz = -Math.cos(h);
    }
  }

  const prevY = v.y;
  // Hindernisse: das Fahrzeug als zwei Kreise (vorn und hinten) aus Wänden, Bäumen usw. schieben.
  // In Teilschritten von höchstens 0,3 m, damit auch dünne Geländer bei Vollgas halten.
  const R = T.width / 2;
  const off = Math.max(0, T.length / 2 - R);
  const move = sp * dt;
  const steps = Math.max(1, Math.ceil(Math.abs(move) / 0.3));
  let nx = 0;
  let nz = 0;
  let hitTall = false;
  for (let i = 0; i < steps; i++) {
    v.x += fx * move / steps;
    v.z += fz * move / steps;
    const n = resolveVehicle(world, v, T, fx, fz, R, off);
    nx += n.x;
    nz += n.z;
    if (n.tall) hitTall = true;
  }
  // Kartenrand wie eine Wand
  const lim = (world.half ?? ARENA_HALF) - R - 0.3;
  const cxs = clamp(v.x, -lim, lim);
  const czs = clamp(v.z, -lim, lim);
  nx += cxs - v.x;
  nz += czs - v.z;
  v.x = cxs;
  v.z = czs;

  // Aufprall: Geschwindigkeitsanteil in die Wand abbauen, harte Treffer federn leicht zurück
  const nl = Math.hypot(nx, nz);
  if (nl > 1e-6) {
    const dot = (fx * nx + fz * nz) / nl; // < 0: Fahrtrichtung zeigt in die Wand
    const into = -dot * sp; // > 0: Tempo gegen die Wand
    if (into > 0) {
      const before = sp;
      v.crash = into;
      if (hitTall) v.harm = into;
      sp *= 1 - dot * dot;
      if (into > 8 && dot * dot > 0.5) sp = -Math.sign(before) * Math.min(4, into * 0.15);
    }
  }
  v.speed = sp;
  v.vx = fx * sp;
  v.vz = fz * sp;

  // Höhe. Am Boden folgt das Fahrzeug dem Gelände und merkt sich, wie schnell es dabei steigt oder fällt (vy).
  // Fällt der Boden schneller weg, als die Schwerkraft das Fahrzeug von dort herunterzieht (Kuppe, Kante),
  // hebt es mit diesem Schwung ab und fliegt, bis es wieder aufsetzt. In der Luft lässt es sich nicht steuern.
  let g = groundHeight(world, v.x, v.z, v.y);
  if (v.onGround) {
    const ballistic = prevY + v.vy * dt - 0.5 * GRAVITY * dt * dt;
    if (g >= ballistic - TAKEOFF_TOLERANCE) {
      // Steigrate aus der Geländeneigung (auf Brücken, Dächern und Bordsteinen gilt der Boden als eben,
      // damit Stufen nicht wie Schanzen wirken)
      const onTerrain = Math.abs(g - world.heightAt(v.x, v.z)) < 0.05;
      const rate = onTerrain ? terrainSlope(world, v.x, v.z, fx, fz) * sp : 0;
      v.vy = clamp(rate, -MAX_GROUND_VY, MAX_GROUND_VY);
      v.y = g;
    } else {
      v.onGround = false;
      v.vy = Math.max(v.vy - GRAVITY * dt, -45);
      v.y = ballistic;
      v.airTop = Math.max(prevY, v.y);
    }
  } else {
    v.vy = Math.max(v.vy - GRAVITY * dt, -45);
    v.y += v.vy * dt;
    v.airTop = Math.max(v.airTop ?? prevY, v.y);
    g = groundHeight(world, v.x, v.z, Math.max(prevY, v.y));
    if (v.y <= g) {
      // Aufprall = Fallgeschwindigkeit gegenüber dem Boden (bergab gelandet tut weniger weh)
      const onTerrain = Math.abs(g - world.heightAt(v.x, v.z)) < 0.05;
      const rate = onTerrain ? clamp(terrainSlope(world, v.x, v.z, fx, fz) * sp, -MAX_GROUND_VY, MAX_GROUND_VY) : 0;
      // Geräusch nach der Sinkgeschwindigkeit (Bergauf-Tempo zählt nicht als Aufprall)
      if (-v.vy > LAND_IMPACT_MIN) v.crash = Math.max(v.crash, -v.vy - 3);
      // Schaden nur nach der Fallhöhe: was über LAND_SAFE_DROP hinausgeht, zählt wie ein Aufprall
      const drop = (v.airTop ?? prevY) - g;
      if (drop > LAND_SAFE_DROP) {
        v.harm = Math.max(v.harm, CRASH_MIN_SPEED + Math.sqrt(2 * GRAVITY * drop) - Math.sqrt(2 * GRAVITY * LAND_SAFE_DROP));
        v.crash = Math.max(v.crash, v.harm);
      }
      v.airTop = null;
      v.y = g;
      v.vy = rate;
      v.onGround = true;
    }
  }
  return v;
}

// Kreise vorn und hinten aus Hindernissen schieben; liefert die Summe der Verschiebung (Wandnormale)
const pushSum = { x: 0, z: 0, tall: false };
function resolveVehicle(world, v, T, fx, fz, R, off) {
  pushSum.x = 0;
  pushSum.z = 0;
  pushSum.tall = false;
  for (let iter = 0; iter < 2; iter++) {
    for (let k = off > 0 ? 0 : 1; k < 2; k++) {
      const sign = off > 0 ? (k === 0 ? 1 : -1) : 0;
      const cx = v.x + fx * off * sign;
      const cz = v.z + fz * off * sign;
      for (const c of collidersNear(world, cx, cz, R + 0.2)) {
        if (c.y0 + c.h <= v.y + VEHICLE_STEP || c.y0 >= v.y + T.height) continue;
        let px = 0;
        let pz = 0;
        if (c.t === 'b') {
          const qx = clamp(cx, c.x - c.hx, c.x + c.hx);
          const qz = clamp(cz, c.z - c.hz, c.z + c.hz);
          const dx = cx - qx;
          const dz = cz - qz;
          const d2 = dx * dx + dz * dz;
          if (d2 >= R * R) continue;
          if (d2 > 1e-8) {
            const d = Math.sqrt(d2);
            px = (dx / d) * (R - d);
            pz = (dz / d) * (R - d);
          } else {
            const penX = c.hx - Math.abs(cx - c.x) + R;
            const penZ = c.hz - Math.abs(cz - c.z) + R;
            if (penX < penZ) px = (cx >= c.x ? 1 : -1) * penX;
            else pz = (cz >= c.z ? 1 : -1) * penZ;
          }
        } else {
          const dx = cx - c.x;
          const dz = cz - c.z;
          const min = c.r + R;
          const d2 = dx * dx + dz * dz;
          if (d2 >= min * min) continue;
          const d = Math.sqrt(d2);
          if (d > 1e-6) {
            px = (dx / d) * (min - d);
            pz = (dz / d) * (min - d);
          } else px = min;
        }
        v.x += px;
        v.z += pz;
        pushSum.x += px;
        pushSum.z += pz;
        if ((px || pz) && c.y0 + c.h - v.y > SOFT_OBSTACLE_HEIGHT) pushSum.tall = true;
      }
    }
  }
  return pushSum;
}

// Lage eines Punkts relativ zum Fahrzeug: a = entlang der Fahrtrichtung, b = nach rechts
// Holzteile vor bzw. unter dem Fahrzeug (bis eine Schrittweite voraus) zerbrechen. Server und Vorhersage
// rechnen das gleich; der Server meldet die IDs im Snapshot (bk).
function breakThrough(world, v, T, dt) {
  const reach = T.length / 2 + Math.abs(v.speed) * dt + 0.4;
  const hits = [];
  for (const c of collidersNear(world, v.x, v.z, reach + 1.5)) {
    if (c.brk === undefined || v.y + T.height < c.y0 || v.y > c.y0 + c.h) continue;
    // Punkt des Holzteils, der dem Fahrzeug am nächsten liegt, in Fahrzeugkoordinaten
    const px = Math.max(c.x - c.hx, Math.min(c.x + c.hx, v.x));
    const pz = Math.max(c.z - c.hz, Math.min(c.z + c.hz, v.z));
    const { a, b } = vehicleLocal(v, px, pz);
    const ahead = v.speed >= 0 ? a : -a;
    if (ahead > reach || ahead < -T.length / 2 - 0.2 || Math.abs(b) > T.width / 2 + 0.25) continue;
    hits.push(c.brk);
  }
  for (const id of hits) {
    if (!breakBreakable(world, id)) continue;
    (v.broke || (v.broke = [])).push(id);
  }
}

export function vehicleLocal(v, x, z) {
  const fx = -Math.sin(v.h);
  const fz = -Math.cos(v.h);
  const dx = x - v.x;
  const dz = z - v.z;
  return { a: dx * fx + dz * fz, b: dx * -fz + dz * fx, fx, fz };
}

// Waagerechter Abstand eines Punkts zur Fahrzeugkante (0 = innerhalb)
export function vehicleDistance(v, x, z) {
  const T = vehicleStats(v.type);
  const { a, b } = vehicleLocal(v, x, z);
  const da = Math.max(0, Math.abs(a) - T.length / 2);
  const db = Math.max(0, Math.abs(b) - T.width / 2);
  return Math.hypot(da, db);
}

// Weltpunkt aus Fahrzeugkoordinaten (a vorwärts, b rechts)
export function vehicleWorld(v, a, b) {
  const fx = -Math.sin(v.h);
  const fz = -Math.cos(v.h);
  return { x: v.x + fx * a - fz * b, z: v.z + fz * a + fx * b };
}

/**
 * Figur aus Fahrzeugen herausschieben (Fußgänger laufen nicht durch Autos). skip = eigenes Fahrzeug.
 * Läuft nach stepPlayer auf Server und Client mit den jeweils bekannten Fahrzeugpositionen.
 */
export function pushOutOfVehicles(s, vehicles, skip = null) {
  if (!vehicles) return false;
  let pushed = false;
  for (const v of vehicles) {
    if (v === skip || v.dead) continue;
    const T = vehicleStats(v.type);
    if (s.y >= v.y + T.height - 0.25 || s.y + bodyHeight(s) <= v.y) continue;
    const dx = s.x - v.x;
    const dz = s.z - v.z;
    const reach = T.length / 2 + PLAYER_RADIUS;
    if (dx * dx + dz * dz > reach * reach + 4) continue;
    const { a, b, fx, fz } = vehicleLocal(v, s.x, s.z);
    const hl = T.length / 2 + PLAYER_RADIUS;
    const hw = T.width / 2 + PLAYER_RADIUS;
    if (Math.abs(a) >= hl || Math.abs(b) >= hw) continue;
    let na = a;
    let nb = b;
    if (hl - Math.abs(a) < hw - Math.abs(b)) na = (a < 0 ? -1 : 1) * hl;
    else nb = (b < 0 ? -1 : 1) * hw;
    s.x = v.x + fx * na - fz * nb;
    s.z = v.z + fz * na + fx * nb;
    pushed = true;
  }
  return pushed;
}

// Strahltest gegen die Karosserie (gedrehter Quader). Liefert die Entfernung oder Infinity.
export function rayVehicle(v, ox, oy, oz, dx, dy, dz) {
  const T = vehicleStats(v.type);
  const fx = -Math.sin(v.h);
  const fz = -Math.cos(v.h);
  // in Fahrzeugkoordinaten: x = rechts, z = vorwärts
  const rx = -fz;
  const rz = fx;
  const lox = (ox - v.x) * rx + (oz - v.z) * rz;
  const loz = (ox - v.x) * fx + (oz - v.z) * fz;
  const ldx = dx * rx + dz * rz;
  const ldz = dx * fx + dz * fz;
  const hw = T.width / 2;
  const hl = T.length / 2;
  // Motorrad: nur der untere Teil ist Fahrzeug, darüber sitzt die Figur
  return rayBox(lox, oy, loz, ldx, dy, ldz, -hw, v.y + 0.15, -hl, hw, v.y + T.height, hl);
}

// Ausstiegspunkt neben dem Fahrzeug (zuerst auf der Seite des Sitzplatzes, dann die andere Seite, hinten, vorn),
// frei von Hindernissen und anderen Fahrzeugen. side = b des Sitzplatzes (< 0 links, > 0 rechts, 0 = egal)
export function exitSpot(world, v, others = [], seatSide = -1) {
  const T = vehicleStats(v.type);
  const side = T.width / 2 + PLAYER_RADIUS + 0.3;
  const end = T.length / 2 + PLAYER_RADIUS + 0.3;
  const first = seatSide > 0 ? side : -side;
  const options = [[0, first], [0, -first], [-end, 0], [end, 0], [-end, first], [-end, -first]];
  for (const [a, b] of options) {
    const p = vehicleWorld(v, a, b);
    if (pointInsideCollider(world, p.x, p.z, PLAYER_RADIUS + 0.05)) continue;
    const y = groundHeight(world, p.x, p.z, v.y + 0.4);
    if (Math.abs(y - v.y) > 1.2) continue;
    const s = { x: p.x, y, z: p.z };
    if (others.some((o) => o !== v && !o.dead && vehicleDistance(o, p.x, p.z) < PLAYER_RADIUS + 0.05 && Math.abs(o.y - y) < 1.6)) continue;
    const half = (world.half ?? ARENA_HALF) - PLAYER_RADIUS;
    if (Math.abs(s.x) > half || Math.abs(s.z) > half) continue;
    return s;
  }
  // Kein Platz daneben: auf das Dach stellen (man fällt dann herunter)
  return { x: v.x, y: v.y + T.height, z: v.z };
}

// Schaden für die Karosserie bei einem Aufprall mit `impact` m/s
export function crashDamage(type, impact) {
  return impact > CRASH_MIN_SPEED ? Math.round((impact - CRASH_MIN_SPEED) * vehicleStats(type).crash) : 0;
}

// Schaden beim Überfahren einer Figur
export function runOverDamage(type, speed) {
  const s = Math.abs(speed);
  return s > RUNOVER_MIN_SPEED ? Math.round((s - 3) * vehicleStats(type).ram) : 0;
}

/**
 * Startplätze für die Fahrzeuge einer Karte (nur Server). counts = { car: n, moto: n }.
 * Stadt: auf den Fahrspuren in Straßenrichtung, nicht auf Kreuzungen, Brücken oder unter der Hochbahn.
 * Tal: neben Häusern, Brunnen und Wegen auf ebenem, trockenem Boden.
 * Liefert [{ type, x, y, z, h }]. Verändert die Welt nicht.
 */
export function placeVehicles(world, rand, counts, lines = null) {
  const out = [];
  const types = [];
  for (const type of VEHICLE_KINDS) for (let i = 0; i < (counts?.[type] || 0); i++) types.push(type);
  const free = (x, z, type) => {
    const T = vehicleStats(type);
    if (Math.abs(x) > world.half - 12 || Math.abs(z) > world.half - 12) return false;
    if (pointInsideCollider(world, x, z, T.length / 2 + 0.6)) return false;
    if (out.some((o) => Math.hypot(o.x - x, o.z - z) < 9)) return false;
    const y = world.heightAt(x, z);
    if (y < WATER_LEVEL + 0.4) return false;
    // nicht in oder direkt neben brennenden Trümmern (verwüstetes Tokio)
    if (fireAt(world, x, y + 0.5, z, 4)) return false;
    const e = 1.5;
    const sx = (world.heightAt(x + e, z) - world.heightAt(x - e, z)) / (2 * e);
    const sz = (world.heightAt(x, z + e) - world.heightAt(x, z - e)) / (2 * e);
    return Math.hypot(sx, sz) < 0.22;
  };
  for (const type of types) {
    for (let attempt = 0; attempt < 400; attempt++) {
      let x;
      let z;
      let h;
      if (lines) {
        // Fahrspur einer Straße: lines = { lines, width(l), skipLine(l, axis), skipPoint(x, z) }
        const line = lines.lines[Math.floor(rand() * lines.lines.length)];
        const axis = rand() < 0.5 ? 0 : 1;
        if (lines.skipLine?.(line, axis)) continue;
        const t = (rand() * 2 - 1) * (world.half - 20);
        if (lines.lines.some((l) => Math.abs(l - t) < lines.width(l) / 2 + 7)) continue; // Kreuzungen frei
        const dir = rand() < 0.5 ? 1 : -1;
        const lane = lines.width(line) / 4 * dir;
        x = axis === 0 ? line + lane : t;
        z = axis === 0 ? t : line + lane;
        // Rechtsverkehr: Fahrtrichtung passend zur Spur
        h = axis === 0 ? (dir > 0 ? Math.PI : 0) : (dir > 0 ? Math.PI / 2 : Math.PI * 1.5);
        if (lines.skipPoint?.(x, z)) continue;
      } else {
        const anchors = world.lootSpots.filter((s) => s.kind === 'house' || s.kind === 'well' || s.kind === 'district' || s.kind === 'shrine');
        const base = anchors.length ? anchors[Math.floor(rand() * anchors.length)] : { x: 0, z: 0 };
        const a = rand() * TWO_PI;
        const r = 5 + rand() * 9;
        x = base.x + Math.cos(a) * r;
        z = base.z + Math.sin(a) * r;
        h = rand() * TWO_PI;
      }
      if (!free(x, z, type)) continue;
      out.push({ type, x, y: world.heightAt(x, z), z, h });
      break;
    }
  }
  return out;
}
