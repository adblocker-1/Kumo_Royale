// Trainingsplatz: eine Person allein mit Zielfiguren und Waffenständern (Aufbau in shared/training.js).
// Ziele schießen nicht zurück und stehen nach dem Umfallen wieder auf, Waffen liegen nach dem Nehmen wieder
// im Ständer, Munition und Granaten gehen nie aus, man selbst kann nicht ausscheiden. Die Partie endet erst,
// wenn man den Platz verlässt; sie zählt nicht für die Rangliste.
import { CHARACTER_IDS } from '../../shared/characters.js';
import { BASE_WEAPONS, capAmmo } from '../../shared/weapons.js';
import { GRENADE_MAX } from '../../shared/grenades.js';
import { RANGE_SPAWN, RANGE_TARGETS, TARGET_RESPAWN, RACK_RESPAWN, rackSpots, targetSpot } from '../../shared/training.js';

// So viele Schuss hält jede Waffe im Training mindestens (Panzerfaust: so viele, wie sie tragen kann)
const TRAINING_AMMO = 999;
// Lebenspunkte kommen nach einem Treffer schnell zurück (je Sekunde)
const REGEN_PER_SECOND = 40;
const REGEN_DELAY = 1.5;

// Zielfiguren anlegen (vor assignTeams: jede Figur ist ihr eigenes Team)
export function addTrainingTargets(room) {
  RANGE_TARGETS.forEach((t, i) => {
    const p = room.createPlayer({ name: t.name, character: CHARACTER_IDS[i % CHARACTER_IDS.length], isBot: true });
    const at = targetSpot(t);
    p.dummy = { def: t, x0: at.x, z0: at.z, phase: i * 1.7, respawnAt: 0 };
    placeTarget(room, p);
  });
}

// Menschen auf den Startpunkt stellen, Blick die Bahn hinunter
export function placeTrainingPlayers(room) {
  let i = 0;
  for (const p of room.players.values()) {
    if (p.dummy) continue;
    const x = RANGE_SPAWN.x + [0, -1.6, 1.6][i++ % 3];
    p.x = x;
    p.z = RANGE_SPAWN.z;
    p.y = room.world.heightAt(x, RANGE_SPAWN.z);
    p.vx = p.vz = p.vy = 0;
    p.riding = false;
    p.gliding = false;
    p.chute = undefined;
    p.jumpChute = false;
    p.onGround = true;
    p.yaw = 0;
    p.lastInputAt = 0;
    p.hurtAt = -10;
  }
}

// Waffenständer füllen
export function spawnTrainingRacks(room) {
  room.racks = rackSpots().map((s) => ({ ...s, id: 0, emptyAt: 0 }));
  for (const s of room.racks) s.id = room.addLoot({ t: 'weapon', w: s.w, r: s.r, x: s.x, z: s.z }, false).id;
}

export function tickTraining(room, dt) {
  const time = room.time;
  for (const p of room.players.values()) {
    if (p.dummy) {
      if (!p.alive) {
        if (time >= p.dummy.respawnAt) reviveTarget(room, p);
        continue;
      }
      moveTarget(room, p, dt);
      continue;
    }
    if (!p.alive) continue;
    // Munition und Granaten nie leer (Magazine muss man trotzdem nachladen)
    for (const s of p.slots) if (s && BASE_WEAPONS[s.w]?.type === 'gun') s.ammo = Math.max(s.ammo, capAmmo(s.w, TRAINING_AMMO));
    for (let k = 0; k < GRENADE_MAX.length; k++) p.gren[k] = GRENADE_MAX[k];
    if (p.hp < p.maxHp && time - (p.hurtAt ?? -10) > REGEN_DELAY) p.hp = Math.min(p.maxHp, p.hp + REGEN_PER_SECOND * dt);
  }
  // Leere Ständerplätze nach kurzer Zeit wieder füllen
  for (const s of room.racks || []) {
    if (room.loot.has(s.id)) continue;
    if (!s.emptyAt) s.emptyAt = time + RACK_RESPAWN;
    if (time < s.emptyAt) continue;
    s.emptyAt = 0;
    s.id = room.addLoot({ t: 'weapon', w: s.w, r: s.r, x: s.x, z: s.z }).id;
  }
}

// Lebenspunkte aufgebraucht: Ziel fällt um (zählt als Eliminierung), Menschen bekommen alles zurück.
// Liefert true, wenn der Trainingsplatz den Fall erledigt hat.
export function trainingDepleted(room, v, attacker, cause) {
  if (!v.dummy) {
    v.hp = v.maxHp;
    v.hurtAt = room.time;
    return true;
  }
  v.alive = false;
  v.outAt = room.time;
  v.hp = 0;
  v.armor = 0;
  v.dummy.respawnAt = room.time + TARGET_RESPAWN;
  if (attacker && attacker !== v) attacker.kills += 1;
  room.transport.toRoom(room.id, 'feed', {
    victim: v.name,
    victimId: v.id,
    killer: attacker ? attacker.name : null,
    killerId: attacker ? attacker.id : 0,
    cause,
    alive: room.alivePlayerCount(),
    teams: room.aliveTeamCount(),
    training: 1,
  });
  return true;
}

// Treffer auf Menschen merken (für die Erholung der Lebenspunkte)
export function trainingHurt(v, time) {
  if (!v.dummy) v.hurtAt = time;
}

function reviveTarget(room, p) {
  p.alive = true;
  p.hp = p.maxHp;
  p.armor = 0;
  p.killedBy = null;
  placeTarget(room, p);
}

function placeTarget(room, p) {
  const d = p.dummy;
  p.x = d.x0;
  p.z = d.z0;
  p.y = room.world.heightAt(p.x, p.z);
  p.vx = p.vz = p.vy = 0;
  p.onGround = true;
  p.gliding = false;
  p.riding = false;
  p.crouching = !!d.def.crouch;
  p.moving = false;
  p.yaw = Math.PI; // Blick zum Startpunkt (+z)
  p.pitch = 0;
}

// Laufende Ziele: quer zur Bahn hin und her (Sinus, damit sie an den Enden abbremsen)
function moveTarget(room, p, dt) {
  const m = p.dummy.def.move;
  if (!m) return;
  const d = p.dummy;
  d.phase += (m.speed / m.amp) * dt;
  const x = d.x0 + Math.sin(d.phase) * m.amp;
  p.vx = (x - p.x) / Math.max(dt, 1e-6);
  p.vz = 0;
  p.x = x;
  p.y = room.world.heightAt(p.x, p.z);
  p.moving = Math.abs(p.vx) > 0.3;
  // Blick in Laufrichtung, halb zur Bahn gedreht
  p.yaw = Math.PI + (p.vx > 0 ? -0.9 : 0.9);
}
