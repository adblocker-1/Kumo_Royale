// Einfache KI-Gegner. Sie erzeugen dieselben Eingaben wie menschliche Spieler
// (Tasten, Blickrichtung, Waffenslot) und durchlaufen damit dieselbe Simulation.
import { KEY, PICKUP_RANGE, REVIVE_RANGE, CHUTE_AUTO_HEIGHT, CHUTE_MIN_HEIGHT, FALL_SAFE_HEIGHT } from '../../shared/constants.js';
import { BASE_WEAPONS, weaponStats, magOf, canReload } from '../../shared/weapons.js';
import { ROCKET } from '../../shared/rocket.js';
import { fireAt } from '../../shared/ruins.js';
import { ENTER_RANGE, vehicleDistance } from '../../shared/vehicles.js';
import { FRAG, THROW, smokeBlocks, throwVelocity } from '../../shared/grenades.js';
import { SHINKANSEN, inShinkansenLane } from '../../shared/shinkansen.js';

// Wert einer Waffe für Bots: Grundstärke plus Seltenheit
const worth = (w, r) => BASE_WEAPONS[w].tier + (r || 0) * 0.8;
import { aimPivot, hasLineOfSight, pointInsideCollider, groundHeight, climbWall } from '../../shared/world.js';
import { vestBetter, vestShield, pickHeal, AIRDROP } from '../../shared/gear.js';

// Heilen: nach so vielen Sekunden ohne Gegner in Sicht, wenn LP oder Schild unter diesen Anteilen liegen
const HEAL_CALM = 1.6;
const HEAL_HP = 0.85;
const HEAL_SHIELD = 0.7;
// Versorgungskisten: so weit läuft eine KI hin (nur ein Teil der KI interessiert sich dafür)
const AIRDROP_SEARCH = 170;
const AIRDROP_INTEREST = 0.55;

const SIGHT_RANGE = 55;
// Bevorzugte Kampfentfernung je Waffe (passend zu Schadensabfall/Streuung in shared/weapons.js)
const PREFERRED_RANGE = { blade: 1.5, pistol: 24, smg: 9, shotgun: 4.5, rifle: 26, sniper: 45, rocket: 24 };
// Panzerfaust: darunter nicht schießen (eigene Explosion), sondern Waffe wechseln
const ROCKET_MIN_DIST = 7;
const TURN_SPEED = 7; // rad/s
// Team (Duo/Squad): so weit dürfen sich KI-Mitglieder von der führenden Figur entfernen,
// so weit laufen sie zu niedergeschlagenen Teammitgliedern
const FOLLOW_DISTANCE = 28;
const REVIVE_SEARCH = 90;
// Mitfahren: KI-Teammitglieder steigen bei einem Menschen aus dem Team ein, wenn sein Fahrzeug
// höchstens so weit weg ist und höchstens so schnell fährt (m, m/s)
const BOARD_DISTANCE = 30;
const BOARD_MAX_SPEED = 3;
// Granaten (Annahmen ohne Playtest): Sprenggranaten auf 10–28 m (gelegentlich) bzw. dorthin, wo ein
// Gegner gerade hinter Deckung verschwunden ist; Rauch bei wenig Leben zwischen sich und den Gegner.
const FRAG_MIN = 9;
const FRAG_MAX = 28;
const FRAG_CHANCE = 0.12; // je Lagebeurteilung (ca. 4× pro Sekunde) bei sichtbarem Gegner
const FRAG_LOST_CHANCE = 0.45; // je Lagebeurteilung, kurz nachdem der Gegner aus der Sicht ist
const SMOKE_HP = 0.35; // Rauch unter diesem Anteil der Lebenspunkte (Schild zählt mit)
const THROW_PAUSE = 6; // Sekunden zwischen zwei Würfen derselben KI
const GRENADE_FLEE = FRAG.radius + 1.5; // so weit von liegenden Sprenggranaten weglaufen
const GRENADE_REACTION = 0.45; // Sekunden, bis eine KI eine Granate bemerkt

function angleDiff(a, b) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function yawTo(dx, dz) {
  // forward = (-sin(yaw), -cos(yaw))
  return Math.atan2(-dx, -dz);
}

export class BotBrain {
  constructor(room, player, rand) {
    this.room = room;
    this.p = player;
    this.rand = rand;
    this.thinkTimer = rand() * 0.3;
    this.goal = null;
    this.goalItem = null;
    this.target = null;
    this.seenFor = 0;
    this.lastSeen = null;
    this.strafeDir = rand() < 0.5 ? -1 : 1;
    this.strafeTimer = 1;
    this.stuck = { x: player.x, z: player.z, t: 0, count: 0 };
    this.unstickTimer = 0;
    this.unstickYaw = 0;
    this.reaction = 0.6 + rand() * 0.6;
    this.aimSkill = 0.9 + rand() * 0.9;
    this.burst = 0; // verbleibende Schusszeit der aktuellen Salve
    this.pause = 0; // Feuerpause zwischen Salven
    this.errYaw = 0;
    this.errPitch = 0;
    this.aimYaw = player.yaw;
    this.aimPitch = 0;
    this.useToggle = false;
    this.wantSlot = -1;
    this.wantMove = false;
    this.calm = 0; // Sekunden ohne Gegner in Sicht (zum Heilen)
    this.goalDrop = null; // Versorgungskiste, zu der die KI läuft
    this.dropInterest = new Map(); // Kisten-ID -> will hin (einmal gewürfelt)
  }

  onDamaged(attacker) {
    if (!attacker || attacker === this.p || !attacker.alive || attacker.team === this.p.team) return;
    // Auf Angreifer reagieren, wenn kein näheres Ziel vorhanden ist
    if (!this.target || !this.target.alive) {
      this.target = attacker;
      this.seenFor = Math.min(this.seenFor, this.reaction * 0.5);
    }
  }

  // Ein Simulationsschritt der KI: liefert dieselbe Eingabe wie ein menschlicher Client.
  // Die Teilschritte arbeiten auf einer gemeinsamen Absicht (Bewegungsrichtung, Tasten, Feuer).
  think(dt) {
    if (this.p.riding) return this.ride();
    if (this.p.downed) return this.crawl();
    if (this.p.vehicle) return this.passenger(dt);
    this.thinkTimer -= dt;
    if (this.thinkTimer <= 0) {
      this.thinkTimer = 0.22 + this.rand() * 0.12;
      this.evaluate();
    }
    const intent = { keys: 0, x: 0, z: 0, sprint: false, combat: false, fire: false };
    this.fight(dt, intent);
    if (!intent.combat && this.p.reviving) {
      // Beim Wiederbeleben stehen bleiben (jede Bewegung bricht ab); nur die Zone hat Vorrang
      this.unstickTimer = 0;
      this.avoidZone(intent);
      return this.toInput(dt, intent);
    }
    if (!intent.combat && this.reviveTarget) this.walkToRevive(intent);
    else if (!intent.combat && this.boardVehicle) this.walkToBoard(intent);
    else if (!intent.combat && this.goal) this.walkToGoal(intent);
    this.airborne(intent);
    this.avoidZone(intent);
    this.avoidFire(intent);
    this.avoidGrenades(intent);
    this.avoidTrain(intent);
    this.handleStuck(dt, intent);
    this.catchFall(intent);
    return this.applyThrow(this.toInput(dt, intent), dt);
  }

  // Granate werfen: Taste halten (Blick auf die Wurfrichtung), loslassen und den Blick halten, bis die Granate
  // die Hand verlassen hat (THROW.release nach dem Loslassen)
  applyThrow(out, dt) {
    const plan = this.throwPlan;
    if (!plan) return out;
    plan.hold -= dt;
    out.y = plan.yaw;
    out.p = plan.pitch;
    out.k &= ~KEY.FIRE;
    if (plan.hold > 0) out.k |= plan.key;
    else if (plan.hold < -(THROW.release + 0.1)) this.throwPlan = null;
    this.aimYaw = plan.yaw;
    return out;
  }

  // Wurf vorbereiten: Richtung und Abwurfwinkel so wählen, dass die Granate bei (tx, ty, tz) landet
  // (das Ausrollen ist mit eingerechnet), dazu ein kleiner Fehler je nach Können
  planThrow(kind, tx, ty, tz) {
    const p = this.p;
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = Math.hypot(dx, dz) * (1 + (this.rand() - 0.5) * 0.16 * this.aimSkill);
    const dh = ty - (p.y + 1.45);
    const want = Math.max(2, d * 0.82);
    let best = 0;
    let bestErr = Infinity;
    for (let pitch = -0.4; pitch <= 1.0; pitch += 0.02) {
      const v = throwVelocity(0, pitch);
      const vh = Math.hypot(v.vx, v.vz);
      const disc = v.vy * v.vy - 2 * THROW.gravity * dh;
      if (disc < 0) continue;
      const t = (v.vy + Math.sqrt(disc)) / THROW.gravity;
      const err = Math.abs(vh * t - want);
      if (err < bestErr) {
        bestErr = err;
        best = pitch;
      }
    }
    let yaw = yawTo(dx, dz) + (this.rand() - 0.5) * 0.08 * this.aimSkill;
    yaw = ((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    this.throwPlan = { key: kind === 'frag' ? KEY.FRAG : KEY.SMOKE, yaw, pitch: best, hold: THROW.cock + this.rand() * 0.2 };
    this.nextThrow = this.room.time + THROW_PAUSE + this.rand() * 4;
  }

  // Granaten einsetzen (aus evaluate): Sprenggranate auf mittlere Distanz oder hinter Deckung, Rauch zum Rückzug
  considerThrow(best) {
    const p = this.p;
    if (this.throwPlan || p.gliding || p.vehicle || p.downed || p.reviving || this.room.time < (this.nextThrow || 0)) return;
    if (p.gren[1] > 0 && best && p.hp + p.armor * 0.5 < p.maxHp * SMOKE_HP) {
      const d = Math.hypot(best.x - p.x, best.z - p.z);
      if (d > 8) {
        // Zwischen sich und den Gegner, etwas näher bei sich
        const k = Math.min(5, d * 0.35) / d;
        this.planThrow('smoke', p.x + (best.x - p.x) * k, p.y, p.z + (best.z - p.z) * k);
        return;
      }
    }
    if (p.gren[0] <= 0) return;
    if (best) {
      const d = Math.hypot(best.x - p.x, best.z - p.z);
      if (d >= FRAG_MIN && d <= FRAG_MAX && this.seenFor > this.reaction && this.rand() < FRAG_CHANCE) {
        this.planThrow('frag', best.x + (best.vx || 0) * 1.2, best.y, best.z + (best.vz || 0) * 1.2);
      }
      return;
    }
    const lost = this.lost;
    if (lost && this.room.time - lost.t < 3) {
      const d = Math.hypot(lost.x - p.x, lost.z - p.z);
      if (d >= FRAG_MIN - 2 && d <= FRAG_MAX + 2 && this.rand() < FRAG_LOST_CHANCE) {
        this.planThrow('frag', lost.x, lost.y, lost.z);
        this.lost = null;
      }
    }
  }

  // Von liegenden oder rollenden Sprenggranaten weglaufen (auch von den eigenen)
  avoidGrenades(intent) {
    const p = this.p;
    const list = this.room.grenades;
    if (!list.length || p.gliding) return;
    let ax = 0;
    let az = 0;
    for (const g of list) {
      if (g.kind !== 'frag' || g.age < GRENADE_REACTION) continue;
      const dx = p.x - g.x;
      const dz = p.z - g.z;
      const d = Math.hypot(dx, dz);
      if (d > GRENADE_FLEE || Math.abs(p.y - g.y) > 4) continue;
      const w = (GRENADE_FLEE - d) / GRENADE_FLEE + 0.5;
      ax += (d > 0.01 ? dx / d : 1) * w;
      az += (d > 0.01 ? dz / d : 0) * w;
    }
    const al = Math.hypot(ax, az);
    if (al < 1e-3) return;
    const w = intent.combat ? 0.85 : 1;
    intent.x = intent.x * (1 - w) + (ax / al) * w;
    intent.z = intent.z * (1 - w) + (az / al) * w;
    intent.sprint = true;
    intent.fleeing = true;
  }

  // Niedergeschlagen: zum nächsten stehenden Teammitglied kriechen (außerhalb der Zone zur Zonenmitte)
  crawl() {
    const p = this.p;
    const zone = this.room.zone;
    let tx = null;
    let tz = null;
    if (zone && zone.isOutside(p.x, p.z)) {
      tx = zone.cx;
      tz = zone.cz;
    } else {
      const mate = this.room.teamLeader(p.team);
      if (mate && Math.hypot(mate.x - p.x, mate.z - p.z) > 1.5) {
        tx = mate.x;
        tz = mate.z;
      }
    }
    if (tx === null || (p.revivedBy && p.revivedBy.reviving === p)) return { k: 0, y: p.yaw, p: 0, w: -1 };
    const yaw = ((yawTo(tx - p.x, tz - p.z) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    return { k: KEY.FWD, y: yaw, p: 0, w: -1 };
  }

  onDowned() {
    this.throwPlan = null;
    this.target = null;
    this.goal = null;
    this.goalItem = null;
    this.reviveTarget = null;
  }

  onRevived() {
    this.goal = null;
    this.goalItem = null;
  }

  // Zu einer niedergeschlagenen Person aus dem Team laufen und mit E (USE) das Wiederbeleben starten
  walkToRevive(intent) {
    const p = this.p;
    const t = this.reviveTarget;
    if (!t.alive || !t.downed) {
      this.reviveTarget = null;
      return;
    }
    const dx = t.x - p.x;
    const dz = t.z - p.z;
    const d = Math.hypot(dx, dz);
    if (d > REVIVE_RANGE * 0.75) {
      intent.x = dx / d;
      intent.z = dz / d;
      intent.sprint = d > 6;
      return;
    }
    // Angekommen: stehen bleiben und einmal E drücken (als Flanke, abwechselnd)
    this.useToggle = !this.useToggle;
    if (this.useToggle) intent.keys |= KEY.USE;
  }

  // Niedergeschlagene Person aus dem Team in der Nähe, die noch niemand wiederbelebt
  planRevive() {
    const p = this.p;
    if (this.room.teamSize <= 1) return false;
    let best = null;
    let bestD = REVIVE_SEARCH;
    for (const m of this.room.teamOf(p.team)) {
      if (m === p || !m.alive || !m.downed || (m.revivedBy && m.revivedBy !== p)) continue;
      const d = Math.hypot(m.x - p.x, m.z - p.z);
      if (d < bestD) {
        bestD = d;
        best = m;
      }
    }
    this.reviveTarget = best;
    return !!best;
  }

  // Fährt ein Mensch aus dem Team ein Fahrzeug mit freiem Platz und hält in der Nähe: hinlaufen und einsteigen
  planBoard() {
    const p = this.p;
    this.boardVehicle = null;
    if (this.room.teamSize <= 1) return false;
    const leader = this.room.teamLeader(p.team);
    const v = leader && !leader.isBot && leader.vehicle;
    if (!v || leader.seat !== 0 || Math.abs(v.speed) > BOARD_MAX_SPEED || !this.room.canBoard(p, v)) return false;
    if (Math.hypot(v.x - p.x, v.z - p.z) > BOARD_DISTANCE) return false;
    this.boardVehicle = v;
    this.goal = null;
    this.goalItem = null;
    return true;
  }

  walkToBoard(intent) {
    const p = this.p;
    const v = this.boardVehicle;
    if (v.dead || !this.room.canBoard(p, v)) {
      this.boardVehicle = null;
      return;
    }
    const d = vehicleDistance(v, p.x, p.z);
    if (d > ENTER_RANGE * 0.7) {
      const dx = v.x - p.x;
      const dz = v.z - p.z;
      const l = Math.hypot(dx, dz) || 1;
      intent.x = dx / l;
      intent.z = dz / l;
      intent.sprint = d > 5;
      return;
    }
    // Angekommen: F als Flanke drücken (abwechselnd, wie beim Wiederbeleben)
    this.vehicleToggle = !this.vehicleToggle;
    if (this.vehicleToggle) intent.keys |= KEY.VEHICLE;
  }

  // Als Mitfahrer: Ziele suchen, zielen und schießen (keine Klinge); aussteigen, sobald der Mensch aus dem
  // Team nicht mehr am Steuer sitzt
  passenger(dt) {
    const p = this.p;
    const v = p.vehicle;
    this.boardVehicle = null;
    this.goal = null;
    this.goalItem = null;
    const driver = v.seats[0];
    if (p.seat === 0 || !driver || driver.isBot || driver.team !== p.team) {
      this.vehicleToggle = !this.vehicleToggle;
      return { k: this.vehicleToggle ? KEY.VEHICLE : 0, y: p.yaw, p: p.pitch, w: -1 };
    }
    this.thinkTimer -= dt;
    if (this.thinkTimer <= 0) {
      this.thinkTimer = 0.22 + this.rand() * 0.12;
      const best = this.pickTarget();
      this.chooseWeapon(best ? Math.hypot(best.x - p.x, best.z - p.z) : 25);
    }
    const intent = { keys: 0, x: 0, z: 0, sprint: false, combat: false, fire: false };
    this.fight(dt, intent);
    // Aus dem Fahrzeug heraus nur Schusswaffen; ohne Ziel in Fahrtrichtung schauen
    const held = p.slots[p.active];
    const gun = held && BASE_WEAPONS[held.w].type !== 'melee';
    let keys = intent.keys & KEY.AIM;
    if (intent.fire && gun) keys |= KEY.FIRE;
    let yaw = intent.combat ? this.aimYaw : v.h;
    if (!intent.combat) this.aimYaw = yaw;
    yaw = ((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const w = this.wantSlot;
    this.wantSlot = -1;
    return { k: keys, y: yaw, p: intent.combat ? this.aimPitch : 0, w };
  }

  // Bei der führenden Figur des Teams bleiben (Mensch zuerst); true, wenn das Vorrang hat
  planFollow() {
    const p = this.p;
    if (this.room.teamSize <= 1) return false;
    const leader = this.room.teamLeader(p.team);
    if (!leader || leader === p || (leader.gliding && !leader.jumpChute)) return false;
    const d = Math.hypot(leader.x - p.x, leader.z - p.z);
    if (d <= FOLLOW_DISTANCE) return false;
    // Etwas versetzt neben der führenden Figur ankommen (nicht alle auf denselben Punkt)
    const a = (p.id * 2.399) % (Math.PI * 2);
    this.goal = { x: leader.x + Math.cos(a) * 4, z: leader.z + Math.sin(a) * 4 };
    this.goalItem = null;
    return true;
  }

  // Auf dem Drachen: zu einem zufälligen Zeitpunkt der Route abspringen (verteilt die Landungen)
  ride() {
    const d = this.room.dragon;
    const p = this.p;
    if (this.room.teamSize > 1) {
      // Im Team mit der führenden Figur abspringen: warten, bis sie springt, dann kurz danach hinterher
      const leader = this.room.teamLeader(p.team);
      if (leader && leader !== p) {
        if (leader.riding) return { k: 0, y: p.yaw, p: 0, w: -1 };
        if (this.jumpAt === undefined) this.jumpAt = this.room.time + 0.2 + this.rand() * 0.6;
        this.followDrop = true;
        return { k: this.room.time >= this.jumpAt && this.room.time >= d.open ? KEY.JUMP : 0, y: p.yaw, p: 0, w: -1 };
      }
    }
    if (this.jumpAt === undefined) {
      const u = this.rand();
      this.jumpAt = d.open + (d.forced - d.open) * (0.04 + 0.92 * u);
      // seitliches Landeziel links oder rechts der Route (Gleitreichweite ~150 m)
      this.dropSide = (this.rand() * 2 - 1) * 140;
    }
    return { k: this.room.time >= this.jumpAt ? KEY.JUMP : 0, y: this.p.yaw, p: 0, w: -1 };
  }

  onDismount() {
    const d = this.room.dragon;
    const side = this.dropSide ?? 0;
    this.dropAt = { x: this.p.x - d.dz * side + d.dx * 40, z: this.p.z + d.dx * side + d.dz * 40 };
    this.goal = null;
    this.goalItem = null;
  }

  // Ziel verfolgen, zielen, Abstand halten und in Salven schießen
  fight(dt, intent) {
    const p = this.p;
    const t = this.target;
    if (!t || !t.alive || (t.gliding && !t.jumpChute) || p.gliding) {
      this.seenFor = 0;
      return;
    }
    const held = p.slots[p.active] || p.slots[0];
    const weapon = weaponStats(held.w, held.r);
    const piv = aimPivot(p, this.aimYaw);
    const dx = t.x - piv.x;
    const dz = t.z - piv.z;
    let dy = t.y + (t.downed ? 0.45 : 1.15) - piv.y;
    let horiz = Math.hypot(dx, dz);
    let dist = Math.hypot(horiz, dy);
    let ax = dx;
    let az = dz;
    if (weapon.rocket) {
      // Panzerfaust: auf die Füße zielen (Flächenschaden trifft auch knapp daneben), Bewegung vorhalten
      // und das Absinken der Rakete ausgleichen
      const tf = dist / ROCKET.speed;
      ax = dx + (t.vx || 0) * tf;
      az = dz + (t.vz || 0) * tf;
      horiz = Math.hypot(ax, az);
      dy = t.y + 0.3 - piv.y + 0.5 * ROCKET.gravity * tf * tf;
    }
    const wantYaw = yawTo(ax, az) + this.errYaw;
    const wantPitch = Math.atan2(dy, horiz) + this.errPitch;
    const dYaw = angleDiff(this.aimYaw, wantYaw);
    const maxTurn = TURN_SPEED * dt;
    this.aimYaw += Math.max(-maxTurn, Math.min(maxTurn, dYaw));
    this.aimPitch += Math.max(-maxTurn, Math.min(maxTurn, wantPitch - this.aimPitch));
    this.seenFor += dt;
    intent.combat = true;

    const pref = PREFERRED_RANGE[weapon.id] ?? 15;
    const hx = t.x - p.x;
    const hz = t.z - p.z;
    const hd = Math.hypot(hx, hz) || 1;
    if (weapon.type === 'melee') {
      intent.x = hx / hd;
      intent.z = hz / hd;
      intent.sprint = hd > 4;
    } else {
      let radial = 0;
      if (hd > pref + 6) radial = 1;
      else if (hd < pref - 4) radial = -1;
      this.strafeTimer -= dt;
      if (this.strafeTimer <= 0) {
        this.strafeTimer = 0.8 + this.rand() * 1.6;
        this.strafeDir *= -1;
        // Manchmal beim Richtungswechsel ausweichen: Sprung und Doppelsprung (Annahme: 20 %)
        if (p.onGround && this.rand() < 0.2) this.hopT = 0.6;
      }
      if (this.hopT > 0) {
        this.hopT -= dt;
        if (this.hopT > 0.45 || (this.hopT > 0 && this.hopT < 0.3)) intent.keys |= KEY.JUMP;
      }
      intent.x = (hx / hd) * radial + (-hz / hd) * this.strafeDir * 0.8;
      intent.z = (hz / hd) * radial + (hx / hd) * this.strafeDir * 0.8;
    }

    const inRange = dist <= (weapon.type === 'melee' ? weapon.range + 0.6 : weapon.range * 0.92);
    const aligned = Math.abs(dYaw) < (weapon.id === 'sniper' ? 0.05 : weapon.rocket ? 0.07 : 0.16);
    if (weapon.rocket && dist < ROCKET_MIN_DIST) return; // zu nah: chooseWeapon wechselt zur nächsten Waffe
    // Auf Distanz zielen wie ein Mensch (weniger Streuung, Präzisionsgewehr erst dann genau)
    if (weapon.type === 'gun' && dist > 12) intent.keys |= KEY.AIM;
    if (!inRange || !aligned || this.seenFor < this.reaction) return;
    // In Salven schießen, dazwischen kurze Pausen (wirkt menschlicher, weniger tödlich)
    if (this.pause > 0) {
      this.pause -= dt;
      return;
    }
    intent.fire = true;
    this.burst -= dt;
    if (this.burst <= 0) {
      this.burst = 0.4 + this.rand() * 0.8;
      this.pause = 0.35 + this.rand() * 0.7;
    }
  }

  // Ohne Kampf: zum Ziel (Beute, Zone, Erkundung) laufen, Waffen per E tauschen
  walkToGoal(intent) {
    const p = this.p;
    const gx = this.goal.x - p.x;
    const gz = this.goal.z - p.z;
    const gd = Math.hypot(gx, gz);
    if (gd < 1.0) {
      this.goal = null;
    } else {
      intent.x = gx / gd;
      intent.z = gz / gd;
      intent.sprint = gd > 8;
    }
    // Neben der Versorgungskiste: öffnen (E als Flanke)
    const drop = this.goalDrop;
    if (drop && drop.state === 1 && Math.hypot(drop.x - p.x, drop.z - p.z) < AIRDROP.openRange + AIRDROP.half - 0.4) {
      this.useToggle = !this.useToggle;
      if (this.useToggle) intent.keys |= KEY.USE;
    }
    // Nahe einer Waffe zum Tauschen: E (USE) als Flanke drücken
    if (this.goalItem && this.goalItem.t === 'weapon' && gd < PICKUP_RANGE * 0.9) {
      this.useToggle = !this.useToggle;
      if (this.useToggle) intent.keys |= KEY.USE;
    }
  }

  // Nach dem Absprung: den Fallschirm öffnen, wenn das Landeziel im freien Fall nicht zu erreichen ist
  // (sonst öffnet er automatisch kurz über dem Boden). Schneller sinken nur, wenn das Ziel schon nah ist.
  airborne(intent) {
    const p = this.p;
    if (!p.gliding || p.riding) return;
    const g = this.goal;
    const d = g ? Math.hypot(g.x - p.x, g.z - p.z) : 0;
    const h = p.y - groundHeight(this.room.world, p.x, p.z, p.y);
    if (p.chute === false) {
      if (d > (h - CHUTE_AUTO_HEIGHT) * 0.45 + 55) intent.keys |= KEY.JUMP;
      intent.sprint = d < (h - CHUTE_AUTO_HEIGHT) * 0.25; // Sturzflug, wenn das Ziel fast senkrecht unter einem liegt
    } else intent.sprint = d < h * 1.2;
  }

  // Sturz, der Fallschaden machen würde (von einer Kante gelaufen, von der Wand abgerutscht): Sprungtaste
  // im Wechsel drücken. Der erste Druck ist der Doppelsprung, der zweite öffnet den Fallschirm.
  catchFall(intent) {
    const p = this.p;
    if (p.gliding || p.climbing || p.onGround || p.vehicle || p.vy > -1) return;
    const g = groundHeight(this.room.world, p.x, p.z, p.y);
    const safe = FALL_SAFE_HEIGHT * (p.stats ? p.stats.jump : 1);
    if ((p.fallTop ?? p.y) - g <= safe - 1.5 || p.y - g < CHUTE_MIN_HEIGHT + 0.2) return;
    if (!p.jumpHeld) intent.keys |= KEY.JUMP;
    else intent.keys &= ~KEY.JUMP;
  }

  // Zone hat Vorrang, wenn man außerhalb steht
  avoidZone(intent) {
    const p = this.p;
    const zone = this.room.zone;
    if (!zone || p.gliding || !zone.isOutside(p.x, p.z)) return;
    const zx = zone.cx - p.x;
    const zz = zone.cz - p.z;
    const zd = Math.hypot(zx, zz) || 1;
    const w = intent.combat ? 0.7 : 1;
    intent.x = intent.x * (1 - w) + (zx / zd) * w;
    intent.z = intent.z * (1 - w) + (zz / zd) * w;
    intent.sprint = true;
  }

  // Feuer meiden: wer drinsteht, läuft vom Brandherd weg; liegt ein Feuer voraus, wird seitlich vorbeigelenkt
  avoidFire(intent) {
    const p = this.p;
    const world = this.room.world;
    if (p.gliding || !world.fires?.length) return;
    const inside = fireAt(world, p.x, p.y, p.z, 0.6);
    if (inside) {
      const ax = p.x - inside.x, az = p.z - inside.z;
      const ad = Math.hypot(ax, az) || 1;
      const w = intent.combat ? 0.8 : 1;
      intent.x = intent.x * (1 - w) + (ax / ad) * w;
      intent.z = intent.z * (1 - w) + (az / ad) * w;
      intent.sprint = true;
      return;
    }
    const ml = Math.hypot(intent.x, intent.z);
    if (ml < 0.1) return;
    const dx = intent.x / ml, dz = intent.z / ml;
    const ahead = fireAt(world, p.x + dx * 2.5, p.y, p.z + dz * 2.5, 1.2);
    if (!ahead) return;
    // senkrecht zur Laufrichtung, weg vom Brandherd
    let sx = -dz, sz = dx;
    if (sx * (ahead.x - p.x) + sz * (ahead.z - p.z) > 0) { sx = -sx; sz = -sz; }
    intent.x = dx * 0.35 + sx;
    intent.z = dz * 0.35 + sz;
  }

  // Shinkansen: Bei Warnung oder fahrendem Zug runter vom Gleis (nach Westen, neben den abgestellten Zügen
  // zum nächsten Zugende) und nicht wieder darauf laufen, bis der Zug vorbei ist
  avoidTrain(intent) {
    const sched = this.room.shinkansen;
    const st = this.room.train;
    if (!sched || !st?.phase) return;
    const p = this.p;
    if (p.gliding) return;
    // Zug schon vorbei (Ende hinter der Figur): keine Gefahr mehr
    if (st.phase === 2 && (p.z - st.tail) * st.dir < -2) return;
    const west = sched.x - SHINKANSEN.half - 2.2;
    if (inShinkansenLane(sched, p.x, p.y, 0.6)) {
      let tx = west - p.x;
      let tz = 0;
      const parked = parkedTrainAt(this.room.world, p.z);
      if (p.y > sched.y + 2) {
        // auf dem Dach eines abgestellten Zuges: zur Dachmitte (weg von der Kante zum Gleis)
        tx = sched.x - SHINKANSEN.lane * 2 - 0.4 - p.x;
      } else if (parked) {
        // Neben einem abgestellten Zug ist kein Platz: entlang des Gleises zum näheren Ende
        const end = p.z - parked.z0 < parked.z1 - p.z ? parked.z0 - 3.5 : parked.z1 + 3.5;
        tz = end - p.z;
        tx = Math.abs(tz) < 1.5 ? west - p.x : 0;
      }
      const d = Math.hypot(tx, tz) || 1;
      intent.x = tx / d;
      intent.z = tz / d;
      intent.sprint = true;
      intent.combat = false;
      intent.fire = false;
      return;
    }
    // Daneben: keinen Schritt aufs Gleis
    if (intent.x > 0 && Math.abs(p.y - sched.y) < 2 && p.x < sched.x && p.x > west - 3) intent.x = 0;
  }

  // Festhängen erkennen und mit Seitwärtssprung befreien
  handleStuck(dt, intent) {
    const p = this.p;
    this.wantMove = Math.hypot(intent.x, intent.z) > 0.1;
    this.stuck.t += dt;
    if (this.stuck.t > 1.2) {
      const moved = Math.hypot(p.x - this.stuck.x, p.z - this.stuck.z);
      if (this.wantMove && moved < 1.0 && !p.gliding) {
        this.stuck.count++;
        this.unstickTimer = 0.7;
        this.unstickYaw = Math.atan2(intent.x, intent.z) + (this.rand() < 0.5 ? 1 : -1) * (Math.PI / 2 + this.rand() * 0.6);
        if (this.stuck.count >= 3) {
          this.goal = null;
          this.goalItem = null;
          this.stuck.count = 0;
        }
      } else if (moved > 2) {
        this.stuck.count = 0;
      }
      this.stuck = { x: p.x, z: p.z, t: 0, count: this.stuck.count };
    }
    if (this.unstickTimer > 0) {
      this.unstickTimer -= dt;
      intent.x = Math.sin(this.unstickYaw);
      intent.z = Math.cos(this.unstickYaw);
      // Springen, kurz loslassen und in der Luft noch einmal drücken (Doppelsprung über höhere Hindernisse)
      if (this.unstickTimer > 0.45 || this.unstickTimer < 0.32) intent.keys |= KEY.JUMP;
    }
  }

  // Bewegungsrichtung in Tasten relativ zur Blickrichtung umrechnen
  toInput(dt, intent) {
    const p = this.p;
    let keys = intent.keys;
    const { x: moveX, z: moveZ, sprint, combat } = intent;
    let yaw = p.yaw;
    let pitch = 0;
    const ml = Math.hypot(moveX, moveZ);
    if (combat) {
      yaw = this.aimYaw;
      pitch = this.aimPitch;
    } else if (ml > 0.1) {
      const want = yawTo(moveX, moveZ);
      const d = angleDiff(p.yaw, want);
      const maxTurn = TURN_SPEED * dt;
      yaw = p.yaw + Math.max(-maxTurn, Math.min(maxTurn, d));
      this.aimYaw = yaw;
      this.aimPitch = 0;
    }
    if (ml > 0.1) {
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      const rx = Math.cos(yaw);
      const rz = -Math.sin(yaw);
      const f = (moveX * fx + moveZ * fz) / ml;
      const r = (moveX * rx + moveZ * rz) / ml;
      if (f > 0.35) keys |= KEY.FWD;
      if (f < -0.35) keys |= KEY.BACK;
      if (r > 0.35) keys |= KEY.RIGHT;
      if (r < -0.35) keys |= KEY.LEFT;
      if (sprint && f > 0.35 && (!combat || intent.fleeing)) keys |= KEY.SPRINT;
    }
    // Klettern braucht die gehaltene Sprungtaste: an der Wand bleiben sie gedrückt; läuft der Bot frontal
    // gegen eine kletterbare Wand (vorwärts, kaum Tempo), springt er hoch und greift zu
    if ((keys & KEY.FWD) && !p.gliding && !p.vehicle
      && (p.climbing || (Math.hypot(p.vx, p.vz) < 1.5 && climbWall(this.room.world, p)))) keys |= KEY.JUMP;
    if (intent.fire) keys |= KEY.FIRE;
    // Ohne Gegner in Sicht ein halb leeres Magazin nachladen (Taste nur jeden zweiten Schritt: Flanke)
    const held = p.slots[p.active];
    if (!this.target && held && !p.reload && !p.gliding && !intent.fire) {
      const W = BASE_WEAPONS[held.w];
      if (W.type === 'gun' && magOf(held) < W.mag * 0.5 && canReload(held.w, magOf(held), held.ammo)) {
        this.reloadToggle = !this.reloadToggle;
        if (this.reloadToggle) keys |= KEY.RELOAD;
      }
    }

    const w = this.wantSlot;
    this.wantSlot = -1;
    yaw = ((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    // Heilen: nicht sprinten und nicht nachladen (das bräche ab); ein Gegner in Sicht bricht über das Feuer ab
    const h = this.wantHeal(dt);
    if (h || p.heal) keys &= ~(KEY.SPRINT | KEY.RELOAD);
    return { k: keys, y: yaw, p: pitch, w, h };
  }

  // Lagebeurteilung (ca. 4× pro Sekunde): Ziel wählen, Waffe wählen, sonst ein Ziel ohne Kampf
  evaluate() {
    this.reviveTarget = null;
    this.boardVehicle = null;
    const best = this.pickTarget();
    this.chooseWeapon(best ? Math.hypot(best.x - this.p.x, best.z - this.p.z) : 25);
    this.considerThrow(best);
    if (best) return;
    if (this.p.gliding) {
      this.planLanding();
      return;
    }
    if (this.planZoneEscape()) return;
    if (this.planRevive()) return;
    if (this.planBoard()) return;
    if (this.planFollow()) return;
    if (this.goalItem && !this.room.loot.has(this.goalItem.id)) {
      this.goalItem = null;
      this.goal = null;
    }
    if (this.goalDrop && this.goalDrop.state !== 1) {
      this.goalDrop = null;
      this.goal = null;
    }
    if (this.goal) return;
    if (this.planAirdrop()) return;
    if (this.planLoot()) return;
    this.planExplore();
  }

  // Sichtbares Ziel suchen (das bisherige Ziel wird bevorzugt) und Zielfehler neu würfeln
  pickTarget() {
    const p = this.p;
    const smokes = this.room.smokes || [];
    let best = null;
    let bestScore = Infinity;
    for (const q of this.room.players.values()) {
      if (q === p || !q.alive || (q.gliding && !q.jumpChute) || q.team === p.team) continue;
      const d = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
      if (d > SIGHT_RANGE) continue;
      if (!hasLineOfSight(this.room.world, p.x, p.y + 1.5, p.z, q.x, q.y + (q.downed ? 0.5 : 1.2), q.z)) continue;
      // Rauch nimmt die Sicht (Kugeln fliegen trotzdem durch)
      if (smokes.length && smokeBlocks(smokes, this.room.time, p.x, p.y + 1.5, p.z, q.x, q.y + (q.downed ? 0.5 : 1.2), q.z)) continue;
      let score = d;
      if (q.downed) score *= 1.8; // Stehende Gegner sind gefährlicher
      if (q === this.target) score *= 0.6;
      if (score < bestScore) {
        bestScore = score;
        best = q;
      }
    }
    const hasGun = p.slots.some((s) => s && BASE_WEAPONS[s.w].type === 'gun' && s.ammo > 0);
    if (best && !hasGun && bestScore > 14) best = null; // Nur mit Klinge: lieber erst Waffe suchen
    // Gegner gerade aus der Sicht verschwunden: Stelle merken (Sprenggranate hinter die Deckung)
    if (!best && this.target && this.target.alive) this.lost = { x: this.target.x, y: this.target.y, z: this.target.z, t: this.room.time };
    if (best !== this.target) this.seenFor = 0;
    if (best) this.lastSeen = { x: best.x, z: best.z };
    this.target = best;
    // Zielfehler abhängig von Entfernung und Können
    if (best) {
      const d = Math.hypot(best.x - p.x, best.z - p.z);
      const err = (0.03 + d * 0.0022) * this.aimSkill;
      this.errYaw = (this.rand() - 0.5) * 2 * err;
      this.errPitch = (this.rand() - 0.5) * 2 * err * 0.6;
    }
    return best;
  }

  // Im Gleitflug eine Waffe als Landeplatz anpeilen (sonst Richtung Mitte)
  planLanding() {
    const p = this.p;
    if (this.followDrop) {
      // Im Team: der führenden Figur im Gleitflug folgen (leicht versetzt)
      const leader = this.room.teamLeader(p.team);
      if (leader && leader !== p) {
        const a = (p.id * 2.399) % (Math.PI * 2);
        this.goal = { x: leader.x + Math.cos(a) * 5, z: leader.z + Math.sin(a) * 5 };
        this.goalItem = null;
        return;
      }
    }
    if (this.goal) return;
    const at = this.dropAt || p;
    const item = this.nearestLoot((it) => it.t === 'weapon', 60, at);
    this.goal = item ? { x: item.x, z: item.z } : this.dropAt ? { x: at.x, z: at.z } : { x: p.x * 0.6, z: p.z * 0.6 };
    this.goalItem = item;
  }

  // Rechtzeitig in die nächste Zone laufen. true, wenn das Vorrang hat.
  planZoneEscape() {
    const p = this.p;
    const zone = this.room.zone;
    if (!zone) return false;
    const tx = zone.to.cx;
    const tz = zone.to.cz;
    const tr = zone.to.r;
    const dTarget = Math.hypot(p.x - tx, p.z - tz);
    const urgent = zone.isOutside(p.x, p.z)
      || (dTarget > tr * 0.9 && (zone.stage === 'shrink' || (zone.stage === 'wait' && zone.timer < 18)));
    if (!urgent) return false;
    const k = tr > 2 ? (tr * 0.45) / Math.max(dTarget, 1) : 0;
    this.goal = { x: tx + (p.x - tx) * k, z: tz + (p.z - tz) * k };
    this.goalItem = null;
    return true;
  }

  // Passende Beute suchen: Waffe, Munition, Heilung, Schild, bessere Waffe
  planLoot() {
    const p = this.p;
    const guns = p.slots.filter((s) => s && BASE_WEAPONS[s.w].type === 'gun');
    const totalAmmo = guns.reduce((a, s) => a + s.ammo, 0);
    let item = null;
    if (guns.length === 0) item = this.nearestLoot((it) => it.t === 'weapon', 80);
    if (!item && guns.length && totalAmmo < 15) item = this.nearestLoot((it) => it.t === 'ammo' || it.t === 'weapon', 60);
    if (!item && p.heals[0] + p.heals[1] < 3) item = this.nearestLoot((it) => (it.t === 'bandage' && p.heals[0] < 8) || (it.t === 'medkit' && p.heals[1] < 3), p.hp < p.maxHp * 0.7 ? 55 : 35);
    if (!item && p.vest < 3) item = this.nearestLoot((it) => it.t === 'vest' && vestBetter(p.vest, p.armor, it.r, it.a), 45);
    if (!item && p.helmet < 3) item = this.nearestLoot((it) => it.t === 'helmet' && it.r > p.helmet, 40);
    if (!item && p.vest > 0 && p.heals[2] < 2) item = this.nearestLoot((it) => it.t === 'potion', 30);
    if (!item && p.gren[0] < 2) item = this.nearestLoot((it) => it.t === 'frag', 35);
    if (!item && p.gren[1] < 1) item = this.nearestLoot((it) => it.t === 'smoke', 20);
    const gunSlots = p.slots.length - 1;
    if (!item && guns.length < gunSlots) item = this.nearestLoot((it) => it.t === 'weapon' && !guns.some((g) => g.w === it.w), 45);
    if (!item && guns.length === gunSlots) {
      const worst = Math.min(...guns.map((g) => worth(g.w, g.r)));
      item = this.nearestLoot((it) => it.t === 'weapon' && (guns.some((g) => g.w === it.w) ? guns.some((g) => g.w === it.w && it.r > g.r) : worth(it.w, it.r) > worst + 0.5), 35);
    }
    if (!item) return false;
    this.goal = { x: item.x, z: item.z };
    this.goalItem = item;
    return true;
  }

  // Gelandete Versorgungskiste in der Nähe (und in der Zone): hinlaufen und öffnen
  planAirdrop() {
    const p = this.p;
    const zone = this.room.zone;
    let best = null;
    let bestD = AIRDROP_SEARCH;
    for (const d of this.room.airdrops || []) {
      if (d.state !== 1) continue;
      if (zone && zone.isOutside(d.x, d.z)) continue;
      const dist = Math.hypot(d.x - p.x, d.z - p.z);
      if (dist >= bestD) continue;
      let want = this.dropInterest.get(d.id);
      if (want === undefined) this.dropInterest.set(d.id, (want = this.rand() < AIRDROP_INTEREST));
      if (!want) continue;
      bestD = dist;
      best = d;
    }
    if (!best) return false;
    // Ziel: Punkt neben der Kiste auf der eigenen Seite (die Kiste selbst ist ein Hindernis)
    const k = (AIRDROP.half + 1.2) / Math.max(bestD, 0.01);
    this.goal = { x: best.x + (p.x - best.x) * k, z: best.z + (p.z - best.z) * k };
    this.goalItem = null;
    this.goalDrop = best;
    return true;
  }

  // Heil-Item wählen, wenn es ruhig ist (kein Gegner in Sicht, nicht in der Luft, nicht am Steuer)
  wantHeal(dt) {
    const p = this.p;
    if (this.target) this.calm = 0;
    else this.calm += dt;
    if (p.heal || this.calm < HEAL_CALM || p.gliding || p.climbing || p.reviving || (p.vehicle && p.seat === 0)) return 0;
    const lowHp = p.hp < p.maxHp * HEAL_HP;
    const lowShield = p.vest > 0 && p.armor < vestShield(p.vest) * HEAL_SHIELD;
    if (!lowHp && !lowShield) return 0;
    const i = pickHeal(p);
    return i >= 0 ? i + 1 : 0;
  }

  // Erkunden: letzte Feindsichtung oder zufälliger freier Punkt innerhalb der (zukünftigen) Zone
  planExplore() {
    const p = this.p;
    const zone = this.room.zone;
    if (this.lastSeen && this.rand() < 0.5) {
      this.goal = this.lastSeen;
      this.lastSeen = null;
      return;
    }
    const cx = zone ? zone.to.cx : 0;
    const cz = zone ? zone.to.cz : 0;
    // Früh die Umgebung erkunden, statt sofort quer über die Karte zu laufen.
    const local = zone && zone.phase < 2 && zone.stage === 'wait' && zone.timer > 25;
    const r = local ? 75 : zone ? Math.max(4, Math.min(zone.to.r, zone.r) * 0.8) : 60;
    for (let i = 0; i < 10; i++) {
      const a = this.rand() * Math.PI * 2;
      const d = Math.sqrt(this.rand()) * r;
      const lim = this.room.world.half - 5;
      const x = Math.max(-lim, Math.min(lim, (local ? p.x : cx) + Math.cos(a) * d));
      const z = Math.max(-lim, Math.min(lim, (local ? p.z : cz) + Math.sin(a) * d));
      if (!pointInsideCollider(this.room.world, x, z, 1)) {
        this.goal = { x, z };
        this.goalItem = null;
        return;
      }
    }
  }

  chooseWeapon(distance) {
    const p = this.p;
    let bestSlot = 0;
    let bestScore = 0;
    for (let i = 1; i < p.slots.length; i++) {
      const s = p.slots[i];
      if (!s || s.ammo <= 0) continue;
      // Seltenheit zählt, die passende Entfernung aber mehr: jede Waffe hat ihren Bereich
      let score = worth(s.w, s.r) + 1;
      if (s.w === 'shotgun' || s.w === 'autoshotgun') score += distance < 8 ? 5 : distance < 14 ? 1 : -4;
      if (s.w === 'smg') score += distance < 18 ? 3 : distance > 30 ? -3 : 0;
      if (s.w === 'lmg') score += distance >= 10 && distance <= 45 ? 2 : distance > 60 ? -2 : 0;
      if (s.w === 'rifle') score += distance >= 15 && distance <= 70 ? 2 : 0;
      if (s.w === 'pistol' || s.w === 'revolver') score += distance >= 25 && distance <= 90 ? 2 : 0;
      if (s.w === 'dmr') score += distance > 40 ? 3 : distance < 12 ? -2 : 0;
      if (s.w === 'sniper') score += distance > 35 ? 4 : distance < 12 ? -3 : 0;
      // Panzerfaust: stark auf mittlere Distanz, auf kurze Distanz nie (eigener Schaden)
      if (s.w === 'rocket') score += distance < ROCKET_MIN_DIST + 1 ? -20 : distance <= 60 ? 3 : distance > 90 ? -4 : 0;
      if (score > bestScore) {
        bestScore = score;
        bestSlot = i;
      }
    }
    if (bestSlot !== p.active) this.wantSlot = bestSlot;
  }

  nearestLoot(filter, maxDist, from = this.p) {
    const p = from;
    const zone = this.room.zone;
    let best = null;
    let bestD = maxDist * maxDist;
    for (const it of this.room.loot.values()) {
      if (!filter(it)) continue;
      if (zone && zone.stage !== 'wait' && zone.isOutside(it.x, it.z)) continue;
      const dx = it.x - p.x;
      const dz = it.z - p.z;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = it;
      }
    }
    return best;
  }
}

// Abgestellte Züge auf dem westlichen Gleis (Wagen mit type 'train'), zusammengefasst je Zug: { z0, z1 }
const parkedCache = new WeakMap();
function parkedTrainAt(world, z) {
  let list = parkedCache.get(world);
  if (!list) {
    list = [];
    const cars = world.colliders.filter((c) => c.type === 'train').sort((a, b) => a.z - b.z);
    for (const c of cars) {
      const last = list[list.length - 1];
      if (last && c.z - c.hz - last.z1 < 2) last.z1 = c.z + c.hz;
      else list.push({ z0: c.z - c.hz, z1: c.z + c.hz });
    }
    parkedCache.set(world, list);
  }
  return list.find((t) => z > t.z0 - 1 && z < t.z1 + 1) || null;
}
