// Spielansicht: Three.js-Szene, Client-Vorhersage mit Server-Abgleich, Interpolation, Kamera, Effekte.
import * as THREE from 'three';
import { createWorld, groundHeight, reachableLoot, aimPivot, aimDirection, raycastWorld, canOpenChute, eyeHeight, breakBreakable } from '../../shared/world.js';
import { HEAL_KINDS, HEALS, pickHeal, healUseful, vestShield, TIER_NAMES, TIER_COLORS, AIRDROP } from '../../shared/gear.js';
import { BreakablesView, AirdropView, HeldHeal } from './scene/gear.js';
import { TICK_DT, FLAG, WATER_LEVEL, PICKUP_RANGE, KEY, MAX_PITCH, DOWN_HP, DOWN_BLEED, REVIVE_RANGE, CHUTE_AUTO_HEIGHT, DRAGON_HEIGHT, EYE_HEIGHT, CLIMB_REGRIP } from '../../shared/constants.js';
import { WEAPON_IDS, RARITY_COLORS, weaponStats, weaponLabel, addBloom, decayBloom, spreadFactor, aimSpreadFactor, canReload, reloadCount } from '../../shared/weapons.js';
import { reloadPlan, reloadPose, reloadState, setSpent } from './scene/reload.js';
import { dragonAt, dragonYaw } from '../../shared/dragon.js';
import { DragonModel } from './scene/dragon.js';
import { createViewModel, poseViewModel, viewCamera, viewFovFor, viewPointToWorld, VIEW_LAYER } from './scene/viewmodel.js';
import { HeldMap } from './scene/heldMap.js';
import { HeldGrenade } from './scene/heldGrenade.js';
import { ClimbHands } from './scene/climbHands.js';
import { BOLT_TIME, weaponModelEpoch } from './scene/weapons.js';
import { buildWorldMesh } from './scene/worldMesh.js';
import { initSurfaces, setSurfaceResolution } from './scene/surfaces.js';
import { CharacterModel } from './scene/characters.js';
import { Effects, createZoneMesh, createLootMesh, disposeObject } from './scene/effects.js';
import { createRenderPipeline, setupLights } from './scene/pipeline.js';
import { loadSettings, saveSettings, renderQuality, frameGate, WORLD_KEYS, PRESET_KEYS, DynamicResolution, hasStoredSettings, detectPreset, defaultSettings } from './graphics.js';
import { applyPaperScene, applyMapMood } from './scene/paper.js';
import { Predictor } from './prediction.js';
import { NetClock, pickSnapshots, moveFactor, perfNetText } from './netclock.js';
import { characterStats } from '../../shared/characters.js';
import { VEHICLE_KINDS, ENTER_RANGE, hasCabin, vehicleStats, vehicleDistance, rayVehicle, seatPosition, leanOutSpot } from '../../shared/vehicles.js';
import { VehicleModel } from './scene/vehicles.js';
import { MateMarker } from './scene/mateMarker.js';
import { RocketView } from './scene/rockets.js';
import { GrenadeView } from './scene/grenades.js';
import { throwOrigin, throwVelocity, smokeBlocks, GRENADE_KINDS, THROW } from '../../shared/grenades.js';
import { dropAngle } from '../../shared/rocket.js';
import { MATE_COLORS, zoneGuide } from './ui.js';
import { riverZ, CROSSING } from '../../shared/city.js';
import { shinkansenSchedule, shinkansenAt, inShinkansenLane } from '../../shared/shinkansen.js';
import { ShinkansenModel } from './scene/shinkansen.js';

const sunOffset = new THREE.Vector3(-60,48,-50);
const lightRight = new THREE.Vector3(0,1,0).cross(sunOffset).normalize();
const shadowAxes = [lightRight, sunOffset.clone().cross(lightRight).normalize()];
const MENU_SEED = 99;
const CAM_DIST = 3.7;
// Augenhöhe im Kopf der Figur (Kopfraum, m) und Abstand nach vorn in Blickrichtung, damit Kragen, Schal und
// Haare nicht ins Bild ragen
const HEAD_EYE = new THREE.Vector3(0, 0.03, 0);
const _paperEye = new THREE.Vector3();
const EYE_AHEAD = 0.12;
// Sekunden, in denen die Kamera nach dem Absprung vom Drachen in den Kopf der Figur fährt
const HEAD_BLEND_JUMP = 1.1;
const _eye = new THREE.Vector3();
const _eyeDir = new THREE.Vector3();
const _eyeQ = new THREE.Quaternion();
const _eyeEuler = new THREE.Euler();
const TWO_PI = Math.PI * 2;
const ENGINE_RANGE = 80; // m: so weit hört man Motoren
const MAX_ENGINES = 4; // gleichzeitig laufende Motorgeräusche
const STEP_RANGE = 30; // m: so weit hört man Schritte anderer Figuren
const CAM_FOLLOW_AFTER = 1200; // ms ohne Umsehen, dann dreht die Kamera hinter das Fahrzeug

const escapeKey = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

const PING_EVERY_MS = 2000;

function lerpAngle(a, b, t) {
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return a + d * t;
}

// Bildschirmwackeln je Waffe beim eigenen Schuss
const TRAUMA = { sniper: 0.4, dmr: 0.2, shotgun: 0.34, autoshotgun: 0.22, revolver: 0.2, rifle: 0.12, lmg: 0.1, rocket: 0.5 };
// Leuchtspur: Grundton je Waffe, Legendär golden, Episch violett
function tracerColor(id, r) {
  if (r === 3) return '#ffd36b';
  if (r === 2) return '#d7a8ff';
  return id === 'sniper' || id === 'dmr' ? '#c9a2ff' : '#fff1a8';
}

// Sichtfeld beim Zielen: echte Vergrößerung (Winkel über den Tangens, nicht einfach geteilt)
export function zoomFov(fov, zoom) {
  return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov / 2)) / zoom));
}

// Hülse nach dem Repetieren (Ich-Sicht)
const casingGeo = new THREE.CylinderGeometry(0.0045, 0.0045, 0.055, 10).rotateX(Math.PI / 2);
const casingMat = new THREE.MeshStandardMaterial({ color: '#d2a24c', metalness: 0.9, roughness: 0.3 });

const _qLean = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
// Figuren näher als das (m) bleiben immer gezeichnet: ihr Schatten kann von außerhalb ins Bild fallen
// (Schattenkamera reicht ±48 m um die Kamera, siehe pipeline.js)
const CULL_NEAR = 50;

// Name der Grafikkarte, soweit der Browser ihn verrät (für die Voreinstellung beim ersten Start)
function gpuName(renderer) {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
  } catch {
    return '';
  }
}
const _frustum = new THREE.Frustum();
const _projView = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _cullV = new THREE.Vector3();

export class Game {
  // Vorhergesagter Zustand der eigenen Figur (null vor dem ersten Snapshot)
  get local() {
    return this.prediction?.state ?? null;
  }

  constructor({ canvas, input, net, hud, sfx, minimap }) {
    this.canvas = canvas;
    this.input = input;
    this.net = net;
    this.hud = hud;
    this.sfx = sfx;
    this.minimap = minimap;
    this.active = false;
    this.clock = new NetClock(); // Uhrabgleich und Interpolationspuffer (siehe netclock.js)
    this.rtt = null; // gemessener Ping (ms)
    this.pingSentAt = 0;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    initSurfaces(this.renderer);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.1, 3000);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera); // Kinder der Kamera (Waffe in der Ich-Sicht) werden mitgezeichnet
    this.viewModel = null;
    this.heldMap = new HeldMap(this.camera); // große Karte in der Hand (Taste M)
    this.heldGren = new HeldGrenade(this.camera); // Granate in der Hand: Stift ziehen, ausholen, werfen
    this.climbHands = new ClimbHands(this.camera); // Klettern: Hände greifen die Wand hoch, Waffe ist weg
    this.heldHeal = new HeldHeal(this.camera); // Heil-Item in beiden Händen (Verband, Medikit, Schildtrank)
    this.heldGren.onPin = () => this.sfx.grenadePin();
    this.heldGren.onRelease = () => { this.localThrowCd = THROW.cooldown; }; // Wurfpause wie auf dem Server
    this.mapOpen = false;
    this.firstPerson = true; // Nur noch Ich-Perspektive (seit 1.35.0), auch im Fall, am Schirm, am Steuer und beim Zuschauen (headCam); auf dem Drachen Schulterkamera
    const lights = setupLights(this.scene);
    this.sun = lights.sun;
    this.hemi = lights.hemi;
    applyPaperScene(this);
    this.effects = new Effects(this.scene);
    this.rockets = new RocketView(this.scene, this.effects);
    this.grenades = new GrenadeView(this.scene, this.effects);
    this.grenades.onBounce = (g) => this.sfx.grenadeBounce(this.sfx.spot(g.x, g.z, 45, 1, g.y));
    this.menu = null;
    this.joining = false;
    // Erster Start: Voreinstellung nach Grafikkarte (schwache eingebaute Grafik → Mittel, Software → Niedrig)
    this.gpu = gpuName(this.renderer); // Name der Grafik, die der Browser dem Spiel gibt (Anzeige im Grafikmenü)
    if (hasStoredSettings()) this.graphics = loadSettings();
    else {
      this.graphics = defaultSettings(detectPreset(this.gpu, navigator.hardwareConcurrency || 0));
      saveSettings(this.graphics);
    }
    this.dynRes = new DynamicResolution();
    this.lastDraw = 0;
    this.fpsFrames = 0;
    this.fpsSince = 0;
    this.applyQuality();

    this.tmpV = new THREE.Vector3();
    this.tmpV2 = new THREE.Vector3();
    this.last = performance.now();
    this.time = 0;

    window.addEventListener('resize', () => this.resize());
    this.resize();
    input.on('click', () => this.onClick());
    requestAnimationFrame((t) => this.frame(t));
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.pipeline.setSize(w, h);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  // Sichtfeld aus den Grafik-Einstellungen (Grad, vertikal)
  get baseFov() {
    return this.graphics.fov;
  }

  applyQuality() {
    this.pipeline?.dispose();
    this.quality = renderQuality(this.graphics);
    setSurfaceResolution(this.quality.textures);
    this.pipeline = createRenderPipeline(this.renderer, this.scene, this.camera, this.quality);
    this.dynRes?.reset(); // neue Einstellungen: wieder bei voller Auflösung anfangen
    this.effects.amount = this.quality.particles;
    const size = this.quality.shadows || 512;
    this.sun.castShadow = this.quality.shadows > 0;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.pipeline.setSize(window.innerWidth, window.innerHeight);
  }

  // Dynamische Auflösung (nur in der Partie): 3D-Bild bei zu wenigen FPS in Stufen bis 70 % weicher rechnen
  updateDynamicResolution(frameMs) {
    if (!this.graphics.dynamicRes || !this.active) {
      if (this.pipeline.dynamicScale !== 1) {
        this.dynRes.reset();
        this.pipeline.setDynamicScale(1);
      }
      return;
    }
    const limit = this.graphics.fpsLimit;
    const k = this.dynRes.update(frameMs, limit > 0 && limit < 60 ? limit : 60);
    if (k !== null) this.pipeline.setDynamicScale(k);
  }

  // Papierlook: alle Figuren zur Kamera flach drücken (nach der Kamerabewegung, direkt vor dem Zeichnen)
  paperFigures() {
    const cam = this.camera.position;
    for (const p of this.players?.values() ?? []) {
      if (!p.model) continue;
      if (p.id === this.headCamId && p.model.gripK > 0.01) {
        // Am Steuer: gar nicht flach drücken, sonst lägen die Arme im Rumpf statt vorn am Lenkrad bzw. Lenker
        p.model.paperFacing(null);
      } else if (p.id === this.headCamId) {
        // Kamera sitzt im Kopf dieser Figur: nicht zur Kamera hin flach drücken. Sonst verschiebt das Flachdrücken
        // den Kopf (im freien Fall liegt er weit vor dem Standpunkt), damit die Kamera, damit wieder das
        // Flachdrücken – die Kamera sprang jedes Bild ~0,7 m hin und her (Doppelbild, „unscharf“).
        // Stattdessen fest von hinten, wie die Schulterkamera, aus der die Überblendung kommt.
        const yaw = p.model.root.rotation.y;
        p.model.paperFacing(_paperEye.set(p.pos.x + Math.sin(yaw) * 10, p.pos.y, p.pos.z + Math.cos(yaw) * 10));
      } else p.model.paperFacing(cam);
    }
    for (const m of this.menu?.models.values() ?? []) m.paperFacing(cam);
  }

  // Neue Grafik-Einstellungen übernehmen. Pipeline nur neu, wenn sich Bildwerte ändern;
  // die Menüwelt wird (verzögert) neu gebaut, wenn Gras, Gelände, Spiegelung oder Details sich ändern.
  setGraphics(next) {
    const prev = this.graphics;
    this.graphics = next;
    saveSettings(next);
    const changed = (keys) => keys.some((k) => prev[k] !== next[k]);
    if (changed(PRESET_KEYS)) this.applyQuality();
    if (changed(WORLD_KEYS) && this.menu && !this.active) {
      clearTimeout(this.rebuildTimer);
      this.rebuildTimer = setTimeout(() => {
        if (!this.menu || this.active) return;
        const selected = this.menu.selected;
        this.hideMenuScene();
        this.showMenuScene(selected);
      }, 350);
    }
    if (!next.showFps && !next.showNet) {
      this.hud.setPerf?.(null);
      this.fpsFrames = 0;
      this.fpsSince = 0;
    }
  }

  // Charakterstudio im selben Tal wie die Partie. Modelle erst bei Auswahl aufbauen.
  showMenuScene(selectedId) {
    if (this.active) return;
    if (!this.menu) {
      const world = createWorld(MENU_SEED);
      const group = buildWorldMesh(world, this.quality);
      this.scene.add(group);
      applyMapMood(this, world);
      this.menu = { world, group, models: new Map(), t: 0, selected: null, angle:0, drag:0 };
      this.camera.fov = 30;
      this.camera.updateProjectionMatrix();
    }
    const menu=this.menu;
    if (menu.selected === selectedId) return;
    if (menu.selected) menu.models.get(menu.selected).root.visible = false;
    if (!menu.models.has(selectedId)) {
      const model = new CharacterModel(selectedId, { nameTag: false });
      model.root.position.set(0, menu.world.heightAt(0, -5.6)+0.05, -5.6);
      model.shadow.visible = true;
      model.shadow.position.y = 0.012;
      model.shadow.material.opacity = 0.5;
      model.setWeapon(0);
      this.scene.add(model.root);
      menu.models.set(selectedId,model);
    }
    menu.selected = selectedId;
    menu.models.get(selectedId).root.visible = true;
    menu.angle = -0.32;
    menu.drag = 0;
  }

  inspectCharacter(delta, view) {
    if (!this.menu) return;
    this.menu.drag += delta;
    this.studioView = view;
  }

  hideMenuScene() {
    if (!this.menu) return;
    for (const model of this.menu.models.values()) model.dispose();
    this.disposeWorldGroup(this.menu.group);
    this.menu = null;
    this.camera.userData.focusDistance = 0;
    this.camera.fov = this.baseFov;
    this.camera.updateProjectionMatrix();
  }

  disposeWorldGroup(group) {
    group.userData.disposed = true; // Bäume, die noch laden, kommen dann nicht mehr dazu
    group.userData.water?.getRenderTarget?.().dispose();
    group.userData.land?.dispose();
    group.userData.grass?.material.uniforms.uMask.value.dispose();
    disposeObject(group);
  }

  updateMenuScene(dt) {
    const menu = this.menu;
    menu.t += dt;
    this.time += dt;
    const model = menu.models.get(menu.selected);
    menu.angle = THREE.MathUtils.damp(menu.angle,menu.drag,13,dt);
    model.root.rotation.y = (model.def.gender === 'f' ? -0.42 : 0.42) + menu.angle + Math.sin(menu.t * 0.6) * 0.07;
    model.update(dt, { lobby:true, heightAt:menu.world.heightAt, speed:0, grounded:true, alive:true, pitch:0 });

    // Gleiche Bildkomposition bei verschiedenen Körpergrößen und im Hochformat.
    const short = model.def.gender === 'f';
    const portrait = this.studioView === 1;
    const full = this.studioView === 2;
    const mobile = window.innerWidth <= 760;
    const distance = (full ? 4.65 : portrait ? 1.35 : 2.7) * (mobile ? 1.86 : Math.max(1,1.16/this.camera.aspect));
    const center = (full ? 0.94 : portrait ? 1.60 : 1.24) - (short ? 0.06 : 0);
    const target = center - (mobile ? 0.105 * distance : 0);
    menu.dist = THREE.MathUtils.damp(menu.dist ?? distance, distance, 9, dt);
    menu.height = THREE.MathUtils.damp(menu.height ?? target, target, 9, dt);
    const y = model.root.position.y + menu.height;
    this.camera.position.set(0, y + 0.07, -5.6 - menu.dist);
    this.camera.lookAt(0, y, -5.6);
    this.camera.userData.focusDistance = menu.dist;
    this.sun.position.set(-60, 48, -50);
    this.sun.target.position.set(0, 0, 0);
    this.animateWorld(menu.group);
    this.effects.update(dt, this.camera.position, this.time);
    this.paperFigures();
    this.pipeline.render();
  }

  animateWorld(group) {
    this.paperSky.position.copy(this.camera.position);
    this.paperClouds.userData.animate(this.time);
    const rangeScale = this.quality.viewRange ?? 1;
    for (const mesh of group.children) {
      if (mesh.userData.range) {
        const {center,radius} = mesh.boundingSphere;
        mesh.visible = center.distanceToSquared(this.camera.position) < (mesh.userData.range*rangeScale+radius)**2;
      }
    }
    group.userData.trees?.update(this.camera.position, rangeScale);
    for (const mat of group.userData.animated) mat.uniforms.uTime.value = this.time;
    if (group.userData.grass) group.userData.grass.material.uniforms.uCam.value.copy(this.camera.position);
  }

  // Umgebungsgeräusche: Nähe zu Wasser und zur Kreuzung, Höhe über Grund (zweimal pro Sekunde gemessen)
  updateAmbienceSound(dt) {
    if (!this.world) return;
    this.ambienceT -= dt;
    if (this.ambienceT <= 0 || !this.ambienceInfo) {
      this.ambienceT = 0.5;
      const { x, y, z } = this.camera.position;
      const w = this.world;
      const ground = Math.max(w.heightAt(x, z), WATER_LEVEL);
      let water = 0, crossing = 0;
      if (w.map?.kind === 'city') {
        water = 1 - THREE.MathUtils.smoothstep(Math.abs(z - riverZ(x)), 14, 50);
        crossing = 1 - THREE.MathUtils.smoothstep(Math.hypot(x - CROSSING.x, z - CROSSING.z), 15, 60);
      } else {
        let near = 40;
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          for (const r of [6, 16, 30]) if (r < near && w.heightAt(x + Math.cos(a) * r, z + Math.sin(a) * r) < WATER_LEVEL) near = r;
        }
        if (ground <= WATER_LEVEL + 0.01) near = 0;
        water = 1 - THREE.MathUtils.smoothstep(near, 4, 34);
      }
      // nächste Brandstelle (verwüstetes Tokio), Höhe zählt mit
      let fire = 0, fireX = 0, fireZ = 0;
      if (w.fires?.length) {
        let best = Infinity;
        for (const f of w.fires) {
          const d = Math.hypot(f.x - x, f.z - z, (f.y - y) * 0.6) - f.r;
          if (d < best) { best = d; fireX = f.x; fireZ = f.z; }
        }
        fire = 1 - THREE.MathUtils.smoothstep(best, 1, 26);
      }
      this.ambienceInfo = { water, crossing, crossingX: CROSSING.x, crossingZ: CROSSING.z, height: y - ground, fire, fireX, fireZ };
    }
    this.sfx.updateAmbience(dt, this.ambienceInfo);
  }

  // Bilder pro Sekunde zählen, Ping messen und zweimal pro Sekunde anzeigen (nur wenn eingeschaltet)
  countFps(now) {
    const { showFps, showNet } = this.graphics;
    if (!showFps && !showNet) return;
    this.fpsFrames++;
    if (!this.fpsSince) this.fpsSince = now;
    if (showNet && this.active && now - (this.pingSentAt || 0) >= PING_EVERY_MS) {
      this.pingSentAt = now;
      this.pingWanted = true; // gesendet nach den Eingaben (sonst verdrängt es sie im selben Bild)
    }
    const span = now - this.fpsSince;
    if (span >= 500) {
      const parts = [];
      if (showFps) {
        const k = this.pipeline.dynamicScale;
        parts.push(`${Math.round((this.fpsFrames * 1000) / span)} FPS${k < 1 ? ` · resolution ${Math.round(k * 100)} %` : ''}`);
      }
      if (showNet) parts.push(perfNetText(this.active ? this.rtt : null, this.active && this.timeOffset !== null ? this.clock : null));
      this.hud.setPerf?.(parts.join(' · '));
      this.fpsFrames = 0;
      this.fpsSince = now;
    }
  }

  // ---------- Partie starten/beenden ----------

  start(data) {
    this.cleanup();
    this.hideMenuScene();
    this.myId = data.you;
    this.mode = data.mode;
    this.roster = data.players;
    this.world = createWorld(data.seed, data.map);
    this.worldGroup = buildWorldMesh(this.world, this.quality);
    this.scene.add(this.worldGroup);
    applyMapMood(this, this.world);
    this.sfx.startAmbience(this.world.map?.kind === 'city' ? 'city' : 'valley');
    this.ambienceT = 0;
    this.ambienceInfo = null;
    this.zoneMesh = createZoneMesh();
    this.scene.add(this.zoneMesh.wall);
    this.zone = data.zone;
    this.aliveCount = data.players.length;
    this.total = data.players.length;
    // Teams (Duo/Squad): eigenes Team mit Farben, Markierungen und Übersicht
    this.teamSize = data.team || 1;
    this.teamCount = data.teams || data.players.length;
    this.aliveTeams = this.teamCount;
    this.myTeam = data.players.find((p) => p.id === this.myId)?.team ?? 0;
    const team = this.teamSize > 1 ? data.players.filter((p) => p.team === this.myTeam) : [];
    this.teamIds = team.map((p) => p.id); // eigenes Team in fester Reihenfolge (für Farben und Übersicht)
    this.mates = new Set(this.teamIds.filter((id) => id !== this.myId));
    this.mateColors = new Map(this.teamIds.map((id, i) => [id, MATE_COLORS[i % MATE_COLORS.length]]));
    this.reviveSecond = -1;

    this.players = new Map();
    for (const p of data.players) {
      const mate = this.mates.has(p.id);
      const model = new CharacterModel(p.character, { name: p.name, isBot: p.bot, nameTag: p.id !== this.myId && !mate });
      this.scene.add(model.root);
      this.players.set(p.id, {
        ...p, model, alive: true, kills: 0, hp: 100, armor: 0, flags: FLAG.ALIVE | FLAG.GLIDING,
        pos: new THREE.Vector3(0, -100, 0), prev: new THREE.Vector3(0, -100, 0), yaw: 0, pitch: 0,
        weapon: 0, speed: 0, moveF: 1, moveR: 0, vy: 0, airTime: 0, dustT: 0, deadAt: 0, seen: false,
        marker: null,
      });
      if (mate) {
        const marker = new MateMarker(p.name, this.mateColors.get(p.id));
        this.scene.add(marker.sprite);
        this.players.get(p.id).marker = marker;
      }
    }
    this.loot = new Map();
    for (const it of data.loot) this.addLoot(it);
    // Zerstörbare Holzdeckung und Versorgungskisten (1.42.0)
    this.breakables = new BreakablesView(this.world, this.scene);
    this.airdrops = new AirdropView(this.scene, this.world, { effects: this.effects, sfx: this.sfx });
    this.airdrops.onNew = (d) => this.onAirdrop(d);
    this.healShown = null;
    // Fahrzeuge der Karte (Tokio: Autos und Motorräder, Bergtal: Motorräder)
    this.vehicles = new Map();
    this.seatOf = new Map(); // Spieler-ID → { v: Fahrzeug-ID, seat: Platz } (aus dem letzten Snapshot)
    this.engines = new Map(); // Fahrzeug-ID → laufendes Motorgeräusch
    for (const v of data.vehicles || []) this.addVehicle(v.i, v.t, [v.i, VEHICLE_KINDS.indexOf(v.t), v.x, v.y, v.z, v.h, v.hp, 0, 0, 0, [], 1]);
    this.drivingId = 0;
    this.driveHinted = false;
    this.skidT = 0;
    this.lastKeys = 0;

    this.snapshots = [];
    this.clock.reset();
    const mine = data.players.find((p) => p.id === this.myId);
    this.myStats = characterStats(mine?.character);
    this.prediction = new Predictor(this.world, this.myStats);
    this.seq = 0;
    this.inputAcc = 0;
    this.me = null;
    this.myAlive = true;
    this.ended = false;
    this.timeScale = 1; // Siegeszeitlupe (vom Server angekündigt)
    this.finale = null;
    this.photoWanted = false;
    this.photo = null;
    this.spectateId = null;
    this.killerId = 0;
    this.localCd = 0;
    this.localBloom = 0;
    this.crossGap = -1;
    this.predictedAmmo = 0; // alle Schuss der aktiven Waffe (Magazin + Reserve)
    this.predictedMag = 0; // davon im Magazin
    this.localReload = null; // eigenes Nachladen: { plan, el, mag0, slot, sound }
    this.localReloadDone = false; // fertig, der Server meldet es aber noch als laufend
    this.vmReloadSt = reloadState();
    this.activeSlot = 0;
    this.lastHp = 100;
    this.lastLootCount = 0;
    this.trauma = 0;
    this.fovNow = this.baseFov;
    this.followDistance = 7.5;
    this.camDist = 7.5;
    this.viewDist = 7.5;
    this.scopeHinted = false;
    this.scopeState = { canScope: false, scoped: false };
    this.scopeT = 0; // 0 = Schulterkamera, 1 = ganz im Zielfernrohr
    this.scopeZoom = 1;
    this.vmKick = 0;
    this.vmSwing = 0;
    this.vmSprint = 0;
    this.vmBob = 0;
    this.vmSway = { x: 0, y: 0, yaw: null, pitch: 0 };
    this.vmBolt = 0; // Repetieren der eigenen Waffe (< 0: Wartezeit nach dem Schuss, 0–1: Ablauf)
    this.boltK = 0; // 0–1: Zielfernrohr beim Repetieren kurz abgesetzt
    this.casings = [];
    this.headCamId = null; // Figur, aus deren Augen die Kamera blickt (Absprung, Fahrer, Zuschauen)
    this.headCamWanted = null;
    this.headT = 0;
    this.specFp = null; // Beim Zuschauen: beobachtete Figur zu Fuß, deren Waffe die Ich-Sicht zeigt
    this.specEyeY = null; // geglättete Augenhöhe der beobachteten Figur (Ducken)
    this.specReload = null; // Nachladen der beobachteten Figur ({ plan, el })
    this.pivKick = new THREE.Vector3(); // Absprung: Versatz des Kamera-Drehpunkts, klingt ab (updateCamera)
    this.pivRiding = false;
    this.pivLast = null;
    this.fpT = 0; // 0 = Schulterkamera, 1 = Ich-Perspektive (Start auf dem Drachen: Schulterkamera)
    this.scopeShown = -1;
    this.sightShown = '';
    // Drachenflug zum Start (Route aus dem Server, Position aus der Partiezeit)
    this.dragonRoute = data.dragon || null;
    this.dragon = this.dragonRoute ? new DragonModel() : null;
    if (this.dragon) {
      this.dragon.root.visible = false;
      this.scene.add(this.dragon.root);
    }
    this.dragonRoared = false;
    // Shinkansen auf der Hochbahn (Tokio): Fahrplan aus dem Seed, wie auf dem Server
    this.shinkansen = shinkansenSchedule(data.seed, this.world);
    this.trainState = { phase: 0 };
    this.trainFx = { pass: null, bellT: 0, horned: 0, warned: null, loop: null };
    if (this.shinkansen) {
      this.trainModel = new ShinkansenModel(this.world);
      this.scene.add(this.trainModel.root);
    }
    this.wasSliding = false;
    this.minimap.setWorld(this.world);
    this.minimap.setDragon(this.dragonRoute);
    this.heldMap.setWorld(this.world, this.world.map?.name);
    this.setMapOpen(false);
    this.active = true;
    this.input.enabled = true;
  }

  stop() {
    this.active = false;
    this.input.enabled = false;
    this.input.exitLock();
    this.cleanup();
  }

  cleanup() {
    if (this.players) {
      for (const p of this.players.values()) {
        p.model.dispose();
        p.marker?.dispose();
      }
    }
    if (this.loot) for (const l of this.loot.values()) disposeObject(l.mesh);
    this.breakables?.dispose();
    this.breakables = null;
    this.airdrops?.dispose();
    this.airdrops = null;
    if (this.worldGroup) this.disposeWorldGroup(this.worldGroup);
    if (this.zoneMesh) this.zoneMesh.wall.removeFromParent();
    if (this.dragon) this.dragon.dispose();
    this.dragon = null;
    this.trainModel?.dispose();
    this.trainModel = null;
    this.trainFx?.loop?.stop();
    this.trainFx = null;
    this.shinkansen = null;
    if (this.vehicles) for (const v of this.vehicles.values()) v.model.dispose();
    this.stopEngines();
    this.sfx.stopAmbience();
    this.vehicles = null;
    this.effects.clear();
    this.rockets.clear();
    this.grenades.clear();
    this.heldGren.cancel();
    this.players = null;
    this.loot = null;
    this.worldGroup = null;
    this.zoneMesh = null;
    this.world = null;
  }

  // Fahrzeug anlegen (Modell + zuletzt bekannter Zustand aus dem Snapshot)
  addVehicle(id, type, entry) {
    const model = new VehicleModel(type, id, { world: this.world });
    model.root.visible = false;
    this.scene.add(model.root);
    const v = { id, type, model, entry, hp: entry[6], driver: 0, seats: entry[10] || [], inView: false, pos: new THREE.Vector3(entry[2], entry[3], entry[4]), h: entry[5], speed: 0, steer: 0, smokeT: 0, dead: false };
    this.vehicles.set(id, v);
    return v;
  }

  stopEngines() {
    if (!this.engines) return;
    for (const e of this.engines.values()) e.stop();
    this.engines.clear();
  }

  addLoot(it) {
    if (this.loot.has(it.i)) return;
    const mesh = createLootMesh(it);
    this.scene.add(mesh);
    this.loot.set(it.i, { data: it, mesh });
  }

  removeLoot(id) {
    const l = this.loot.get(id);
    if (!l) return;
    // Funkeln, wenn die Beute in der Nähe aufgenommen wurde
    const me = this.players?.get(this.myId);
    if (me && this.active && Math.hypot(l.data.x - me.pos.x, l.data.z - me.pos.z) < 30) {
      const at = this.tmpV.set(l.data.x, l.data.y + 0.8, l.data.z);
      this.effects.star(at, '#fff6c8', 0.9);
      this.effects.impact(at, '#fff3a0', 5);
    }
    disposeObject(l.mesh);
    this.loot.delete(id);
  }

  // ---------- Netzwerkereignisse ----------

  onState(common, me) {
    if (!this.active || !this.world) return;
    this.clock.onSnapshot(common.t, performance.now() / 1000);

    const map = new Map();
    for (const arr of common.p) map.set(arr[0], arr);
    const vmap = new Map();
    for (const arr of common.v || []) vmap.set(arr[0], arr);
    this.snapshots.push({ t: common.t, players: map, vehicles: vmap });
    this.onVehicles(vmap);
    if (this.snapshots.length > 40) this.snapshots.shift();
    this.zone = common.z;
    this.aliveCount = common.a;
    this.aliveTeams = common.ta ?? common.a;

    // Der Server überträgt nur sichtbare Gegner; Status und Eliminierungen aller stehen in der Liste "r".
    for (const p of this.players.values()) p.inView = map.has(p.id);
    for (const arr of common.p) {
      const p = this.players.get(arr[0]);
      if (!p) continue;
      p.hp = arr[6];
      p.armor = arr[7];
      p.flags = arr[8];
    }
    const roster = common.r || common.p.map((arr) => [arr[0], (arr[8] & FLAG.ALIVE) ? 1 : 0, arr[10]]);
    for (const [id, aliveFlag, kills] of roster) {
      const p = this.players.get(id);
      if (!p) continue;
      const wasAlive = p.alive;
      p.alive = aliveFlag === 1;
      p.kills = kills;
      if (wasAlive && !p.alive) {
        p.deadAt = this.time;
        if (p.seen && p.inView) this.effects.burst(this.tmpV.copy(p.pos).setY(p.pos.y + 1.1));
      }
    }

    if (common.la) for (const it of common.la) this.addLoot(it);
    if (common.lr) for (const id of common.lr) this.removeLoot(id);
    if (common.ad) this.airdrops.sync(common.ad);
    if (common.bk) for (const id of common.bk) this.breakWood(id);
    if (common.fx) for (const f of common.fx) this.handleFx(f);
    if (me) this.reconcile(me);
  }

  // Fahrzeugliste aus dem Snapshot: Zustand, Fahrer, Sichtbarkeit; Hindernisse für die eigene Vorhersage
  onVehicles(vmap) {
    this.seatOf.clear();
    const obstacles = [];
    for (const v of this.vehicles.values()) v.inView = false;
    for (const arr of vmap.values()) {
      let v = this.vehicles.get(arr[0]);
      if (!v) v = this.addVehicle(arr[0], VEHICLE_KINDS[arr[1]] || 'car', arr);
      if (v.dead) continue;
      v.entry = arr;
      v.inView = true;
      v.hp = arr[6];
      v.driver = arr[7];
      v.seats = arr[10] || [];
      v.seats.forEach((id, seat) => id && this.seatOf.set(id, { v: arr[0], seat }));
      if (!v.seats.includes(this.myId)) obstacles.push({ id: arr[0], type: v.type, x: arr[2], y: arr[3], z: arr[4], h: arr[5] });
    }
    this.prediction.vehicles = obstacles;
  }

  reconcile(me) {
    const prevMe = this.me;
    this.me = me;
    this.healAge = 0; // Heilfortschritt seit diesem Snapshot im Bild weiterzählen
    const held = me.sl[me.ac];
    this.predictedAmmo = held ? held[1] : 0;
    this.activeSlot = me.ac;
    this.syncReload(me, held);
    if (prevMe) {
      const countAmmo = (m) => m.sl.reduce((a, s) => a + (s ? s[1] : 0), 0);
      // LP und Schild steigen jetzt durch Heil-Items (eigener Klang), Westen und Helme haben ebenfalls einen eigenen
      const countHeals = (m) => (m.hi ? m.hi[0] + m.hi[1] + m.hi[2] : 0);
      if (countAmmo(me) > countAmmo(prevMe) || me.sl.filter(Boolean).length > prevMe.sl.filter(Boolean).length
        || countHeals(me) > countHeals(prevMe)
        || (me.gr && prevMe.gr && me.gr[0] + me.gr[1] > prevMe.gr[0] + prevMe.gr[1])) this.sfx.pickup();
    }
    // Eigenes Fahrzeug (am Steuer oder als Mitfahrer) und Platz
    const drivingId = me.dv ? me.dv[0] : me.vs ? me.vs[0] : 0;
    const seat = me.dv ? 0 : me.vs ? me.vs[1] : -1;
    if (drivingId !== this.drivingId) this.onDrivingChange(drivingId, seat);
    this.mySeat = seat;
    const wasRiding = !!this.prediction.state?.riding;
    if (this.prediction.reconcile(me, this.myAlive)) {
      // Erster Zustand: auf dem Drachen in Flugrichtung schauen, sonst zur Kartenmitte
      this.input.yaw = me.rd && this.dragonRoute ? dragonYaw(this.dragonRoute) : Math.atan2(me.x, me.z);
      this.input.pitch = me.rd ? -0.12 : -0.25;
    } else if (wasRiding && !this.prediction.state.riding && this.myAlive) {
      // Absprung vom Drachen: Der Server setzt die Figur ein paar Meter neben und unter den Sattel. Bisher sprang
      // das Bild (und die Kamera) in einem Bild dorthin; jetzt gleitet die Figur vom gezeigten Sattel aus hin.
      const p = this.players.get(this.myId);
      if (p) this.prediction.blendFrom(p.pos);
    }
  }

  // ---------- Ausrüstung, Heilung, Holzdeckung, Versorgungskisten (1.42.0) ----------

  // Taste Q (req -2: passendes Item), 5/6/7 (Index). Liefert h für die Eingabe (Index + 1) oder 0.
  // Q während einer Heilung bricht sie ab (gleiches Item noch einmal).
  healRequest(req, canControl) {
    if (req === -1 || !canControl || !this.me || !this.local) return 0;
    const me = this.me;
    const s = { hp: me.hp, maxHp: this.myStats?.hp ?? 100, armor: me.ar, vest: me.eq ? me.eq[0] : 0, heals: me.hi || [0, 0, 0] };
    if (me.hl) return (req === -2 ? me.hl[0] : req) + 1;
    const i = req === -2 ? pickHeal(s) : req;
    if (i < 0) {
      this.hud.toast(s.heals.some((n) => n > 0) ? 'Already at full health and shield' : 'No healing items');
      return 0;
    }
    const H = HEALS[HEAL_KINDS[i]];
    if (!s.heals[i]) {
      this.hud.toast(`No ${H.name.toLowerCase()}s`);
      return 0;
    }
    if (!healUseful(i, s)) {
      this.hud.toast(H.shield ? (s.vest ? 'Shield is already full' : 'You need a vest for shield') : 'Health is already full');
      return 0;
    }
    if (this.local.drive) {
      this.hud.toast('Can’t heal while driving');
      return 0;
    }
    return i + 1;
  }

  handleGearFx(f) {
    if (f.k === 'wh') {
      // Klinge trifft Holz
      const at = this.tmpV.set(f.x, f.y, f.z);
      this.effects.impact(at, '#c99a5e', 6);
      this.sfx.woodHit(this.sfx.spot(f.x, f.z, 40, 1, f.y));
      return;
    }
    const self = f.s === this.myId;
    const p = this.players.get(f.s);
    const spot = self ? 1 : p ? this.sfx.spot(p.pos.x, p.pos.z, 25, 0.8, p.pos.y) : 0;
    if (f.k === 'eq') {
      if (self) {
        this.sfx.gearOn(f.t === 1);
        this.hud.toast(`${f.t === 1 ? 'Helmet' : 'Vest'} ${TIER_NAMES[f.r]} equipped`);
      }
      return;
    }
    // Heilen: Anfang (e 0), fertig (e 1), abgebrochen (e 2)
    if (f.e === 0 && spot) this.sfx.healStart(f.n, spot);
    if (f.e === 1) {
      if (spot) this.sfx.healDone(f.n, spot);
      if (p && p.inView) {
        const at = this.tmpV.copy(p.pos).setY(p.pos.y + 1.1);
        this.effects.impact(at, f.n === 2 ? '#6fb8ff' : '#7dff9a', 8);
        this.effects.star(at, f.n === 2 ? '#bfe2ff' : '#d8ffe0', 0.6);
      }
    }
  }

  // Holzteil zerbrochen (Server). War es schon durch die eigene Fahrzeugvorhersage weg, nur noch das Bild
  breakWood(id) {
    const fresh = breakBreakable(this.world, id);
    if (!this.breakables || this.breakables.shattered?.has(id)) return;
    this.breakables.shattered = this.breakables.shattered || new Set();
    this.breakables.shattered.add(id);
    const b = this.world.breakables[id];
    // Bretter fliegen vom nächsten Schützen weg (grob: von der Kamera weg)
    const push = b ? this.tmpV2.set(b.x - this.camera.position.x, 0, b.z - this.camera.position.z).normalize() : null;
    this.breakables.shatter(id, this.effects, push);
    if (b) this.sfx.woodBreak(this.sfx.spot(b.x, b.z, 70, 1, b.y0 + 1));
    void fresh;
  }

  // Eigenes Fahrzeug bricht in der Vorhersage durch Holz: gleich zeigen (der Server meldet es kurz danach)
  updateVehicleBreaks() {
    const v = this.prediction?.state?.drive;
    if (!v?.broke?.length) return;
    for (const id of v.broke) this.breakWood(id);
    v.broke.length = 0;
  }

  // Neue Versorgungskiste: Hinweis, Klang
  onAirdrop(d) {
    if (!this.myAlive && this.spectateId === null) return;
    const me = this.players.get(this.myId);
    const dist = me ? Math.round(Math.hypot(d.x - me.pos.x, d.z - me.pos.z)) : 0;
    this.hud.center('Supply drop incoming', `Red smoke · ${dist} m · legendary loot`, 3200);
    this.sfx.airdropAlert();
  }

  // Eigenes Ein- und Aussteigen (vom Server bestätigt). seat 0 = am Steuer, > 0 = Mitfahrer
  onDrivingChange(id, seat = 0) {
    this.drivingId = id;
    const v = this.vehicles.get(id);
    if (v) {
      // Kamera hinter das Fahrzeug drehen
      this.input.yaw = v.h;
      this.input.pitch = -0.18;
      this.input.lastLookAt = 0;
      const b = this.input.binds;
      if (seat === 0 && !this.driveHinted) {
        this.driveHinted = true;
        this.hud.toast(`${b.label('fwd')} throttle · ${b.label('back')} brake/reverse · ${b.label('left')}/${b.label('right')} steer · ${b.label('jump')} handbrake · ${b.label('seat')} switch seat · ${b.label('vehicle')} exit`);
      } else if (seat > 0 && !this.rideHinted) {
        this.rideHinted = true;
        this.hud.toast(`Passenger: aim and shoot like on foot · ${b.label('seat')} switch seat · ${b.label('vehicle')} exit`);
      }
    }
  }

  // Sitzt die Figur in einem Fahrzeug? Liefert { car, seat } oder null
  occupantOf(id) {
    const o = this.seatOf.get(id);
    const car = o ? this.vehicles.get(o.v) : null;
    return car && !car.dead ? { car, seat: o.seat } : null;
  }

  // Eigener Platz als Mitfahrer (vom Server bestätigt): { car, seat } oder null
  myPassengerSeat() {
    const P = this.myAlive ? this.local?.passenger : null;
    if (!P) return null;
    const car = this.vehicles.get(P.id);
    return car && !car.dead ? { car, seat: P.seat } : null;
  }

  // Lautstärke eines Geräuschs an einer Stelle (linear mit der Entfernung zur Kamera)
  volumeAt(x, z, range) {
    const d = Math.hypot(x - this.camera.position.x, z - this.camera.position.z);
    return Math.max(0, 1 - d / range);
  }

  handleFx(f) {
    if (f.k === 'dn' || f.k === 'rs' || f.k === 'rv') {
      this.handleTeamFx(f);
      return;
    }
    if (f.k === 've' || f.k === 'vo') {
      const vol = f.s === this.myId ? 1 : this.sfx.spot(f.x, f.z, 45);
      if (f.k === 've') this.sfx.vehicleEnter(f.t, vol);
      else this.sfx.vehicleExit(f.t, vol);
      return;
    }
    if (f.k === 'vc') {
      // Aufprall (Wand, Fahrzeug, überfahrene Figur)
      const mine = this.drivingId && f.v === this.drivingId;
      this.sfx.crash(f.i, mine ? 1 : this.sfx.spot(f.x, f.z, 70));
      const v = this.vehicles.get(f.v);
      if (v && f.i > 6) this.effects.impact(this.tmpV.set(f.x, v.pos.y + 0.7, f.z), '#ffe08a', Math.min(12, Math.round(f.i / 2)));
      if (mine) {
        this.trauma = Math.min(1, this.trauma + Math.min(0.6, f.i / 30));
      }
      return;
    }
    if (f.k === 'vx') {
      // Fahrzeug zerstört
      const v = this.vehicles.get(f.v);
      const at = new THREE.Vector3(f.x, f.y + 0.9, f.z);
      this.effects.explosion(at);
      const vol = this.volumeAt(f.x, f.z, 160);
      this.sfx.explosion(this.sfx.spot(f.x, f.z, 200));
      this.trauma = Math.min(1, this.trauma + 0.9 * vol * vol);
      if (v) {
        v.dead = true;
        v.model.dispose();
        this.vehicles.delete(f.v);
        this.engines.get(f.v)?.stop();
        this.engines.delete(f.v);
      }
      return;
    }
    if (f.k === 'rl' || f.k === 'rx') {
      this.handleRocketFx(f);
      return;
    }
    if (f.k === 'rd' || f.k === 'rc') {
      this.handleReloadFx(f);
      return;
    }
    if (f.k === 'gt' || f.k === 'gx' || f.k === 'gs') {
      this.handleGrenadeFx(f);
      return;
    }
    if (f.k === 'hl' || f.k === 'eq' || f.k === 'wh') {
      this.handleGearFx(f);
      return;
    }
    if (f.k === 'vd') {
      // Treffer auf eine Karosserie
      const at = this.tmpV.set(f.x, f.y, f.z);
      this.effects.impact(at, '#ffd36b', 4);
      if (f.a === this.myId) {
        this.hud.hitmarker(false);
        this.sfx.vehicleHit();
      }
      return;
    }
    if (f.k === 't') {
      const p = this.players.get(f.s);
      const to = this.tmpV2.set(f.b[0], f.b[1], f.b[2]).clone();
      if (f.h === 2 || f.h === 3) {
        this.effects.impact(to, f.h === 3 ? '#ffd36b' : '#fff2b0', 3);
        this.effects.star(to, '#fff6c8', 0.5);
      } else if (f.h === 4) {
        // Holzdeckung getroffen: Splitter
        this.effects.impact(to, '#c99a5e', 5);
        this.effects.dust(to, 2, '#e0c9a6', 0.5);
        this.sfx.woodHit(this.sfx.spot(to.x, to.z, 45, 1, to.y));
      }
      if (f.s === this.myId || !p || !p.inView) return; // eigene Schüsse lokal dargestellt; unsichtbare Schützen ohne Leuchtspur
      // Beim Zuschauen in der Ich-Sicht kommt der Schuss aus der Mündung des Waffenbilds (die Figur ist ausgeblendet)
      const vm = this.specVm(p);
      const from = vm ? viewPointToWorld(vm, vm.muzzle, this.camera) : p.model.muzzleWorldPosition(new THREE.Vector3());
      const id = WEAPON_IDS[f.w];
      this.effects.tracer(from, to, tracerColor(id, f.r));
      this.effects.muzzle(from);
      p.model.recoil();
      if (vm) this.vmKick = 1;
      this.sfx.shotAt(id, from.x, from.z, 0.8);
      if (weaponStats(id, f.r).bolt) {
        p.model.cycleBolt();
        if (vm) this.vmBolt = -0.12 / BOLT_TIME;
      }
    } else if (f.k === 'j') {
      // Absprung vom Drachen: Wolkenstoß und Geräusch für die eigene Figur
      const p = this.players.get(f.s);
      if (f.s === this.myId) {
        this.sfx.whoosh();
        this.trauma = Math.min(1, this.trauma + 0.25);
      }
      if (this.dragon && p) this.effects.impact(this.dragon.seatPosition(this.tmpV), '#ffffff', f.s === this.myId ? 10 : 3);
    } else if (f.k === 'dj') {
      // Doppelsprung anderer Figuren (der eigene wird sofort aus der Vorhersage gezeigt)
      const p = this.players.get(f.s);
      if (f.s !== this.myId && p && p.inView) this.airJumpPuff(p, this.camera.position.distanceTo(p.pos));
    } else if (f.k === 'm') {
      const p = this.players.get(f.s);
      if (p && f.s !== this.myId) {
        p.model.swing();
        this.sfx.shotAt('blade', p.pos.x, p.pos.z);
      }
    } else if (f.k === 'h') {
      const v = this.players.get(f.v);
      if (v && (v.inView || f.v === this.myId)) {
        v.model.flashHit();
        const hitPos = this.tmpV.copy(v.pos).add(new THREE.Vector3(0, f.hs ? 1.7 : 1.2, 0));
        this.effects.star(hitPos, f.hs ? '#ffe27a' : '#ffffff', f.hs ? 1.6 : 1.15);
        this.effects.impact(hitPos, '#ff7aa8', 4);
      }
      if (f.v === this.myId) {
        this.hud.damageFlash();
        this.sfx.hurt();
        this.trauma = Math.min(1, this.trauma + 0.3 + Math.min(0.4, f.d / 120));
      }
      if (f.a === this.myId && v) {
        this.hud.hitmarker(!!f.hs);
        this.sfx.hit(!!f.hs);
        const sp = this.tmpV.copy(v.pos).add(new THREE.Vector3((Math.random() - 0.5) * 0.6, 2.1, 0)).project(this.camera);
        if (sp.z < 1) this.hud.damageNumber((sp.x * 0.5 + 0.5) * window.innerWidth, (-sp.y * 0.5 + 0.5) * window.innerHeight, f.d, !!f.hs);
      }
    }
  }

  // ---------- Nachladen ----------

  // Eigenes Nachladen beginnen (Taste R oder Schuss mit leerem Magazin); gleiche Bedingungen wie auf dem Server
  startLocalReload(el = 0) {
    if (this.localReload || !this.me || !this.local || this.local.gliding || this.local.drive || this.local.downed || this.local.climbing) return false;
    if (this.heldGrenade() || this.heldGren.blocksFire) return false;
    const slot = this.me.sl[this.activeSlot];
    if (!slot) return false;
    const id = WEAPON_IDS[slot[0]];
    if (!canReload(id, this.predictedMag, this.predictedAmmo)) return false;
    const empty = this.predictedMag === 0;
    const plan = reloadPlan(id, slot[2], empty, reloadCount(id, this.predictedMag, this.predictedAmmo));
    if (!plan) return false;
    this.localReload = { plan, el, mag0: this.predictedMag, slot: this.activeSlot, sound: this.sfx.reload(plan, 1, el) };
    this.localReloadDone = false;
    this.players.get(this.myId)?.model.reload(plan, el);
    return true;
  }

  stopLocalReload() {
    const R = this.localReload;
    if (!R) return;
    this.localReload = null;
    R.sound?.gain.setValueAtTime(0, this.sfx.ctx?.currentTime || 0);
    this.players.get(this.myId)?.model.stopReload();
  }

  // Jedes Bild: Ablauf weiter, Schrotflinte zählt Patronen mit, am Ende ist das Magazin voll
  updateLocalReload(dt) {
    const R = this.localReload;
    if (!R) return;
    if (!this.myAlive || this.local?.drive || this.local?.downed || this.local?.gliding || this.local?.climbing || this.activeSlot !== R.slot) {
      this.stopLocalReload();
      return;
    }
    R.el += dt;
    const P = R.plan;
    if (P.style === 'shell') {
      const loaded = Math.max(0, Math.min(P.shells, Math.floor((R.el - 0.6 * P.start) / P.per + 0.3)));
      this.predictedMag = Math.min(this.predictedAmmo, R.mag0 + loaded);
    }
    if (R.el >= P.time) {
      this.predictedMag = Math.min(this.predictedAmmo, R.mag0 + (P.style === 'shell' ? P.shells : reloadCount(P.id, R.mag0, this.predictedAmmo)));
      this.localReload = null;
      this.localReloadDone = true;
    }
  }

  // Abgleich mit dem Server (Snapshot): Magazinstand übernehmen, außer das eigene Nachladen ist schon fertig,
  // der Server rechnet aber noch. Lädt der Server nach, ohne dass es hier läuft (z. B. Eingabe verloren), mitlaufen;
  // lädt er nicht nach, obwohl es hier läuft, abbrechen.
  syncReload(me, held) {
    const rl = me.rl || 0;
    if (!rl) this.localReloadDone = false;
    if (this.localReload && !rl && this.localReload.el > 0.45) this.stopLocalReload();
    if (!(rl && this.localReloadDone) && !this.localReload) this.predictedMag = held ? (held[3] ?? held[1]) : 0;
    if (rl && !this.localReload && !this.localReloadDone && held) {
      this.predictedMag = held[3] ?? 0;
      this.startLocalReload(rl[0]);
    }
  }

  // Andere Spieler: Nachladen beginnt (rd) bzw. bricht ab (rc). Eigenes: nur, falls es hier noch nicht läuft.
  handleReloadFx(f) {
    if (f.s === this.myId) {
      if (f.k === 'rc') this.stopLocalReload();
      return;
    }
    const p = this.players.get(f.s);
    if (!p) return;
    if (f.k === 'rc') {
      p.model.stopReload();
      if (this.specReload?.id === p.id) this.specReload = null;
      return;
    }
    const code = p.weapon ?? 0;
    const plan = reloadPlan(WEAPON_IDS[code & 15] || 'blade', code >> 4, !!f.e, f.n);
    if (!plan) return;
    p.model.setWeapon(code);
    p.model.reload(plan);
    p.rocketSpent = false;
    // Beim Zuschauen: dieselbe Nachladeanimation im Waffenbild
    if (p.id === this.spectateId && !this.myAlive) this.specReload = { id: p.id, plan, el: 0 };
    if (p.inView) this.sfx.reload(plan, this.sfx.spot(p.pos.x, p.pos.z, 30));
  }

  // Panzerfaust: Rakete gestartet (rl) bzw. explodiert (rx)
  handleRocketFx(f) {
    if (f.k === 'rl') {
      // Eigene Raketen sind schon beim Abdrücken gestartet, sie bekommen hier nur ihre ID
      if (f.s === this.myId && this.rockets.confirm(f.s, f.i)) return;
      const p = this.players.get(f.s);
      const origin = new THREE.Vector3(f.x, f.y, f.z);
      const svm = p ? this.specVm(p) : null;
      const muzzle = svm ? viewPointToWorld(svm, svm.muzzle, this.camera) : p && p.inView ? p.model.muzzleWorldPosition(new THREE.Vector3()) : null;
      if (svm) this.vmKick = 1;
      if (p) p.rocketSpent = true;
      this.rockets.launch(f.i, f.s, origin, new THREE.Vector3(f.d[0], f.d[1], f.d[2]), weaponStats('rocket', 3).range, muzzle);
      if (p && p.inView && f.s !== this.myId) {
        this.effects.muzzle(muzzle);
        p.model.recoil();
      }
      if (p) setSpent(p.model.currentWeaponMesh(), true); // Rakete ist weg, bis nachgeladen ist
      if (f.s !== this.myId) this.sfx.shotAt('rocket', f.x, f.z, 0.9);
      return;
    }
    this.rockets.remove(f.i);
    const at = new THREE.Vector3(f.x, f.y, f.z);
    this.effects.explosion(at, 0.85);
    const vol = this.volumeAt(f.x, f.z, 150);
    this.sfx.explosion(this.sfx.spot(f.x, f.z, 200, 0.85, f.y));
    this.trauma = Math.min(1, this.trauma + 0.7 * vol * vol);
  }

  // Granaten: geworfen (gt), Sprenggranate explodiert (gx), Rauch gezündet (gs)
  handleGrenadeFx(f) {
    if (f.k === 'gt') {
      const kind = GRENADE_KINDS[f.n] || 'frag';
      this.grenades.launch(f.i, f.s, kind, { x: f.x, y: f.y, z: f.z }, { vx: f.d[0], vy: f.d[1], vz: f.d[2] });
      const p = this.players.get(f.s);
      if (f.s === this.myId) {
        this.heldGren.handOff(); // ab hier fliegt die echte Granate
        this.localCd = Math.max(this.localCd || 0, 0.35);
        p?.model.swing();
        this.sfx.grenadeThrow(1);
      } else {
        if (p && p.inView) p.model.swing();
        this.sfx.grenadeThrow(this.sfx.spot(f.x, f.z, 30, 0.8, f.y));
      }
      return;
    }
    this.grenades.remove(f.i);
    if (f.k === 'gs') {
      this.grenades.addCloud(f.i, f.x, f.y, f.z);
      this.sfx.smokeHiss(this.sfx.spot(f.x, f.z, 70, 1, f.y));
      return;
    }
    const at = new THREE.Vector3(f.x, f.y + 0.35, f.z);
    this.effects.explosion(at, 0.7);
    const vol = this.volumeAt(f.x, f.z, 120);
    this.sfx.explosion(this.sfx.spot(f.x, f.z, 180, 0.8, f.y));
    this.trauma = Math.min(1, this.trauma + 0.6 * vol * vol);
  }

  // Steht eine Figur im Rauch oder dahinter (von der Kamera aus)? Dann kein Namensschild.
  inSmoke(pos) {
    const G = this.grenades;
    if (!G.clouds.length) return false;
    const c = this.camera.position;
    return G.hidden(pos.x, pos.y + 1.2, pos.z) || smokeBlocks(G.clouds, G.time, c.x, c.y, c.z, pos.x, pos.y + 1.2, pos.z);
  }

  // Bereitgehaltene Granate ('frag'/'smoke') der eigenen Figur oder null (wie auf dem Server: Taste gehalten,
  // Granate vorhanden, zu Fuß und nicht am Boden, nicht im Gleitflug)
  heldGrenade() {
    if (!this.canHoldGrenade()) return null;
    const gr = this.me.gr;
    const b = this.input.binds;
    if (gr[0] > 0 && b.held('frag', this.input.keys)) return 'frag';
    if (gr[1] > 0 && b.held('smoke', this.input.keys)) return 'smoke';
    return null;
  }

  // Darf die eigene Figur gerade eine Granate halten (ohne Blick auf die Tasten)?
  canHoldGrenade() {
    const L = this.local;
    if (!this.myAlive || this.ended || !this.input.locked || !L || !this.me?.gr || this.riding) return false;
    return !(L.gliding || L.drive || L.passenger || L.downed || L.climbing || this.me?.rv?.[2] === 1);
  }

  // Granate in der Ich-Sicht: Taste gedrückt = ziehen, Stift raus, ausholen; losgelassen = Wurf (früh
  // losgelassen erst nach dem Ausholen, wie auf dem Server). Eingesteckt, wenn man sie nicht mehr halten darf.
  updateHeldGrenade(dt) {
    const H = this.heldGren;
    const kind = this.heldGrenade();
    if (H.state === 'hold' && !this.canHoldGrenade()) H.cancel();
    else if (H.state === 'hold' && kind !== H.kind) H.throw();
    else if (H.state !== 'hold' && kind && !(this.localThrowCd > 0)) H.start(kind, this.players.get(this.myId)?.model.def || null);
    this.localThrowCd = Math.max(0, (this.localThrowCd || 0) - dt);
    const L = this.local;
    H.update(dt, !!L && Math.hypot(L.vx, L.vz) > 1);
  }

  // Flugbahn-Vorschau, Warnung vor Sprenggranaten in der Nähe, Schleier im Rauch
  updateGrenadeView() {
    const kind = this.heldGren.state === 'hold' ? this.heldGren.kind : null;
    if (kind) {
      const L = this.local;
      const yaw = this.input.yaw;
      const pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.input.pitch));
      this.grenades.showPath(this.world, kind, throwOrigin(this.world, L, yaw, eyeHeight(L)), throwVelocity(yaw, pitch));
    } else this.grenades.showPath(null);
    const selfP = this.myAlive ? this.players.get(this.myId) : null;
    const near = selfP ? this.grenades.nearestFrag(selfP.pos) : null;
    this.hud.setGrenadeWarning(near ? Math.atan2(near.x - selfP.pos.x, -(near.z - selfP.pos.z)) + this.input.yaw : null);
    this.hud.setSmokeVeil(this.grenades.fogAt(this.camera.position));
  }

  // Teams: niedergeschlagen (dn), Wiederbeleben beginnt (rs) bzw. geschafft (rv)
  handleTeamFx(f) {
    const p = this.players.get(f.s);
    const name = p ? p.name : '';
    const useKey = this.input.binds.label('use');
    if (f.k === 'dn') {
      if (p && (p.inView || f.s === this.myId)) this.effects.dust(p.pos, 8, '#efe3c8', 0.9);
      if (f.s === this.myId) {
        this.sfx.knocked();
        this.trauma = Math.min(1, this.trauma + 0.6);
        this.input.mouseDown = false;
        this.hud.center('Knocked down!', 'Crawl to your team, they can revive you', 3200);
      } else if (this.mates.has(f.s)) {
        this.sfx.teamDown();
        this.hud.toast(`${name} is down! Go there and press ${useKey}!`, 3500);
      } else if (f.a === this.myId) {
        this.sfx.knockConfirm();
      }
    } else if (f.k === 'rs') {
      const helper = this.players.get(f.s);
      if (f.v === this.myId && helper) this.hud.toast(`${helper.name} is reviving you …`, 2200);
    } else if (f.k === 'rv') {
      const helper = this.players.get(f.a);
      if (f.s === this.myId) {
        this.sfx.revived();
        this.hud.center('Back on your feet!', helper ? `${helper.name} revived you` : '', 2200);
      } else if (f.a === this.myId) {
        this.sfx.revived();
        this.hud.toast(`You revived ${name}`);
      } else if (this.mates.has(f.s)) {
        this.sfx.revived();
        this.hud.toast(`${name} is back in the fight`);
      }
      if (p && p.inView) this.effects.star(this.tmpV.copy(p.pos).setY(p.pos.y + 1.2), '#b6ff6a', 1.4);
    }
  }

  // Wird dieses Teammitglied gerade wiederbelebt? (eigene Hilfe aus dem Snapshot, sonst Flag REVIVE eines Teammitglieds daneben)
  reviveOf(id) {
    const rv = this.me?.rv;
    if (rv && (rv[1] === id || (id === this.myId && rv[2] === 2))) return true;
    const t = this.players.get(id);
    if (!t) return false;
    for (const mid of this.teamIds) {
      const q = this.players.get(mid);
      if (!q || mid === id || mid === this.myId || !q.alive || !(q.flags & FLAG.REVIVE)) continue;
      if (q.pos.distanceTo(t.pos) < REVIVE_RANGE + 1) return true;
    }
    return false;
  }

  // Nächste niedergeschlagene Person aus dem Team in Reichweite (wie auf dem Server)
  nearestDownedMate() {
    const L = this.local;
    let best = null;
    let bestD = REVIVE_RANGE;
    for (const id of this.mates) {
      const q = this.players.get(id);
      if (!q || !q.alive || !q.downed || !q.inView || Math.abs(q.pos.y - L.y) > 1.6) continue;
      const d = Math.hypot(q.pos.x - L.x, q.pos.z - L.z);
      if (d <= bestD) {
        bestD = d;
        best = q;
      }
    }
    return best;
  }

  // Team-Übersicht, Hinweis beim Niedergeschlagen-Sein und Fortschritt beim Wiederbeleben
  updateTeamHud(me) {
    const hud = this.hud;
    if (this.teamSize <= 1) {
      hud.setTeam(null);
      hud.setRevive(null, false);
      return;
    }
    hud.setTeam(this.teamIds.map((id) => {
      const p = this.players.get(id);
      const self = id === this.myId;
      const alive = self ? this.myAlive : !!p?.alive;
      const down = alive && (self ? !!this.local?.downed : !!p?.downed);
      return {
        name: p?.name || '?',
        hp: self && me ? me.hp : p?.hp ?? 0,
        armor: self && me ? me.ar : p?.armor ?? 0,
        maxHp: self ? this.myStats?.hp : characterStats(p?.character).hp,
        state: !alive ? 'out' : down ? (this.reviveOf(id) ? 'revive' : 'down') : 'ok',
        color: this.mateColors.get(id),
        me: self,
      };
    }));
    const downed = !!(this.myAlive && !this.ended && this.local?.downed);
    const rv = this.myAlive && !this.ended && me?.rv ? me.rv : null;
    let info = null;
    if (rv) {
      const other = this.players.get(rv[1]);
      info = rv[2] === 1
        ? { text: `Reviving ${other?.name || ''} … don’t move`, progress: rv[0] }
        : { text: `${other?.name || 'Someone'} is reviving you …`, progress: rv[0] };
      // Leiser Puls einmal pro Sekunde
      const second = Math.floor(rv[0] * 5);
      if (second !== this.reviveSecond) {
        this.reviveSecond = second;
        this.sfx.reviveTick(rv[0]);
      }
    } else {
      this.reviveSecond = -1;
      if (downed) {
        const left = Math.max(0, Math.ceil((me?.hp ?? 0) / DOWN_BLEED));
        info = { text: `Down · ${left} s left · crawl to your team`, danger: true };
      }
    }
    hud.setRevive(info, downed);
  }

  // Luftstoß unter den Füßen beim Doppelsprung
  airJumpPuff(p, distance = 0) {
    if (distance > 60) return;
    this.effects.dust(p.pos, 6, '#ffffff', 0.8);
    this.effects.impact(this.tmpV.copy(p.pos).add(new THREE.Vector3(0, 0.2, 0)), '#dff3ff', 4);
    this.sfx.airJump(p.id === this.myId ? 1 : this.sfx.spot(p.pos.x, p.pos.z, 60));
  }

  onFeed(feed) {
    if (!this.active || feed.down) return; // Niederschlagen ist noch kein Ausscheiden
    if (feed.victimId === this.myId) this.killerId = feed.killerId;
    if (this.spectateId === feed.victimId) {
      // Im Team zuerst einem anderen Teammitglied zuschauen
      const mate = this.aliveMate(feed.victimId);
      this.spectateId = mate ? mate.id : feed.killerId && this.players.get(feed.killerId)?.alive ? feed.killerId : null;
    }
  }

  // Ein lebendes Teammitglied (außer except), sonst null
  aliveMate(except = 0) {
    for (const id of this.mates) {
      const p = this.players.get(id);
      if (p && p.alive && id !== except) return p;
    }
    return null;
  }

  // Große Karte (Taste M) auf- oder zuklappen. Nur lebend und solange die Partie läuft.
  toggleMap() {
    this.setMapOpen(!this.mapOpen);
  }

  setMapOpen(open) {
    this.mapOpen = !!open && this.active && this.myAlive && !this.ended;
    this.input.mapOpen = this.mapOpen;
    if (this.mapOpen) this.input.mouseDown = false;
    document.getElementById('hud')?.classList.toggle('map-open', this.mapOpen);
  }

  onEliminated() {
    this.myAlive = false;
    this.setMapOpen(false);
    this.input.mouseDown = false;
    this.sfx.eliminated();
    const killer = this.players.get(this.killerId);
    const mate = this.aliveMate();
    this.spectateId = mate ? mate.id : killer && killer.alive ? killer.id : null;
  }

  // Letzte Person übrig: alles läuft in Zeitlupe weiter, die Steuerung bleibt aktiv
  onFinale(data) {
    if (!this.active) return;
    this.finale = data;
    this.timeScale = data.scale;
    this.prediction.timeScale = data.scale;
    const w = this.players.get(data.winner.id);
    if (!this.myAlive && w) this.spectateId = w.id;
  }

  onMatchEnd() {
    this.ended = true;
    this.setMapOpen(false);
    this.timeScale = 1;
    this.prediction.timeScale = 1;
    this.photoWanted = true; // nächstes Bild als „Foto“ für das Siegesbild festhalten
    this.input.exitLock();
  }

  // Liefert das zuletzt festgehaltene Bild (JPEG-Data-URL) oder null
  takePhoto() {
    const url = this.photo;
    this.photo = null;
    return url;
  }

  onClick() {
    if (!this.active || this.ended) return;
    if (!this.myAlive) this.nextSpectate();
  }

  nextSpectate() {
    // Solange das eigene Team lebt, nur zwischen Teammitgliedern wechseln
    const mates = [...this.mates].map((id) => this.players.get(id)).filter((p) => p && p.alive);
    const alive = mates.length ? mates : [...this.players.values()].filter((p) => p.alive && p.id !== this.myId);
    if (!alive.length) return;
    const idx = alive.findIndex((p) => p.id === this.spectateId);
    this.spectateId = alive[(idx + 1) % alive.length].id;
  }

  // ---------- Eingabe (feste 30 Hz, identisch zur Serverschrittweite) ----------

  tickInput() {
    const canControl = this.myAlive && !this.ended && this.input.locked;
    const k = this.input.sample();
    const keys = canControl ? k : 0;
    let w = this.input.takeSlotRequest(this.activeSlot, this.me ? this.me.sl : null);
    if (w >= 0 && this.me && !this.me.sl[w]) w = -1;
    if (w >= 0 && w !== this.activeSlot) {
      this.activeSlot = w;
      this.predictedAmmo = this.me.sl[w] ? this.me.sl[w][1] : 0;
      this.predictedMag = this.me.sl[w] ? (this.me.sl[w][3] ?? this.me.sl[w][1]) : 0;
      this.stopLocalReload(); // Waffenwechsel bricht das Nachladen ab (wie auf dem Server)
    }
    const yaw = ((this.input.yaw % TWO_PI) + TWO_PI) % TWO_PI;
    const inp = { s: ++this.seq, k: keys, y: yaw, p: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.input.pitch)), w };
    const h = this.healRequest(this.input.takeHealRequest(), canControl);
    if (h) inp.h = h;
    // Ansichtszeit: Zu diesem Serverzeitpunkt sieht der Spieler die Gegner gerade (Lag-Ausgleich beim Treffen)
    if (this.timeOffset !== null) inp.v = Math.max(0, Math.round((this.serverNow() - this.clock.delay) * 1000) / 1000);
    this.net.sendInput(inp);
    this.lastKeys = keys;
    if (this.local && this.myAlive && !this.ended) {
      this.prediction.predict(inp.s, keys, yaw);
      if (keys & KEY.RELOAD) this.startLocalReload();
      this.predictFire(keys);
    }
  }

  predictFire(keys) {
    const step = TICK_DT * this.timeScale;
    this.localCd = Math.max(0, this.localCd - step);
    const held = this.me?.sl[this.activeSlot];
    if (this.localBloom) this.localBloom = held ? decayBloom(weaponStats(WEAPON_IDS[held[0]], held[2]), this.localBloom, step) : 0;
    if (this.local.climbing) {
      // Klettern: Hände an der Wand, keine Waffe (wie auf dem Server); danach kurz zurück an den Griff
      this.localCd = Math.max(this.localCd, CLIMB_REGRIP);
      return;
    }
    if (!(keys & KEY.FIRE) || this.local.gliding || this.local.drive || this.local.downed || this.me?.rv?.[2] === 1 || this.localCd > 0 || !this.me) return;
    if (this.heldGrenade() || this.heldGren.blocksFire) return; // Granate in der Hand: kein Schuss (wie auf dem Server)
    const slot = this.me.sl[this.activeSlot];
    if (!slot) return;
    const id = WEAPON_IDS[slot[0]];
    const W = weaponStats(id, slot[2]);
    if (this.local.passenger && W.type === 'melee') return; // als Mitfahrer keine Klinge
    const me = this.players.get(this.myId);
    if (W.type === 'melee') {
      this.localCd = W.cooldown;
      me?.model.swing();
      this.vmSwing = 1;
      this.sfx.shot('blade');
      return;
    }
    if (this.localReload) {
      // Schrotflinte: Schießen bricht das Einlegen ab, sobald eine Patrone drin ist; sonst erst fertig laden
      if (this.localReload.plan.style !== 'shell' || this.predictedMag <= 0) return;
      this.stopLocalReload();
    }
    if (this.predictedAmmo <= 0) {
      this.localCd = 0.25;
      this.hud.toast('No ammo! Pick up ammo or switch weapons (1/2/3)');
      return;
    }
    if (this.predictedMag <= 0) {
      // Magazin leer: automatisch nachladen (der Server macht dasselbe)
      if (!this.startLocalReload()) this.localCd = 0.25;
      return;
    }
    this.predictedAmmo--;
    this.predictedMag--;
    this.localCd = W.cooldown;
    this.localBloom = addBloom(W, this.localBloom || 0);
    const seatAt = this.local.passenger ? this.players.get(this.myId)?.pos : null; // Mitfahrer: dargestellter Platz
    const piv = aimPivot(seatAt ? { ...this.local, x: seatAt.x, y: seatAt.y, z: seatAt.z } : this.local, this.input.yaw);
    const dir = aimDirection(this.input.yaw, this.input.pitch);
    if (W.rocket) {
      // Rakete sofort zeigen; der Server bestätigt sie (rl) und meldet die Explosion (rx)
      const vm = this.viewModel?.group.visible ? this.viewModel : null;
      const from = me ? (vm ? viewPointToWorld(vm, vm.muzzle, this.camera) : me.model.muzzleWorldPosition(new THREE.Vector3())) : null;
      this.rockets.launch(null, this.myId, new THREE.Vector3(piv.x, piv.y, piv.z), new THREE.Vector3(dir.x, dir.y, dir.z), W.range, from);
      if (vm) this.vmKick = 1;
      if (from) this.effects.muzzle(from);
      me?.model.recoil();
      if (me) setSpent(me.model.currentWeaponMesh(), true); // Rakete ist weg, bis nachgeladen ist
      this.sfx.shot(id);
      this.trauma = Math.min(1, this.trauma + TRAUMA.rocket);
      return;
    }
    let t = raycastWorld(this.world, piv.x, piv.y, piv.z, dir.x, dir.y, dir.z, W.range);
    if (t === Infinity) t = W.range;
    // Leuchtspur endet an einer Karosserie (wie auf dem Server)
    for (const v of this.vehicles.values()) {
      if (!v.inView || v.dead || v.id === this.local.passenger?.id) continue;
      const tv = rayVehicle({ type: v.type, x: v.pos.x, y: v.pos.y, z: v.pos.z, h: v.h }, piv.x, piv.y, piv.z, dir.x, dir.y, dir.z);
      if (tv < t) t = tv;
    }
    const to = new THREE.Vector3(piv.x + dir.x * t, piv.y + dir.y * t, piv.z + dir.z * t);
    if (me) {
      // In der Ich-Sicht kommt der Schuss aus der Mündung der Waffe vor der Kamera
      const vm = this.viewModel?.group.visible ? this.viewModel : null;
      const from = vm ? viewPointToWorld(vm, vm.muzzle, this.camera) : me.model.muzzleWorldPosition(new THREE.Vector3());
      if (vm) this.vmKick = 1;
      this.effects.tracer(from, to, tracerColor(id, W.rarity));
      this.effects.muzzle(from);
      me.model.recoil();
    }
    if (W.bolt) {
      // Repetierer: nach dem Schuss den Verschluss durchladen (Ich-Sicht und Figur)
      this.vmBolt = -0.12 / BOLT_TIME;
      me?.model.cycleBolt(); // Geräusch kommt mit dem Schuss (audio.js GUNS.sniper.bolt)
    }
    this.sfx.shot(id);
    this.trauma = Math.min(1, this.trauma + (TRAUMA[id] ?? 0.08));
  }

  // ---------- Darstellung ----------

  frame(now) {
    requestAnimationFrame((t) => this.frame(t));
    // FPS-Limit: Bilder auslassen, bis der Abstand reicht
    const draw = frameGate(now, this.lastDraw, this.graphics.fpsLimit);
    if (draw < 0) return;
    const frameMs = now - this.lastDraw;
    this.lastDraw = draw;
    this.updateDynamicResolution(frameMs);
    this.countFps(now);
    // Der erste Frame-Zeitstempel kann vor dem Ende der Initialisierung liegen.
    const dt = THREE.MathUtils.clamp((now - this.last) / 1000, 0, 0.25);
    this.last = now;
    if (!this.active || !this.world) {
      if (this.menu && !this.joining) this.updateMenuScene(dt);
      return;
    }
    // Eingaben laufen in Echtzeit (30 Hz wie der Server), Animationen und Effekte in Spielzeit:
    // in der Siegeszeitlupe verlangsamt. Die Kamera bleibt in Echtzeit, damit Umsehen sich direkt anfühlt.
    const sdt = dt * this.timeScale;
    this.time += sdt;

    this.inputAcc = Math.min(this.inputAcc + dt, 0.25);
    while (this.inputAcc >= TICK_DT) {
      this.inputAcc -= TICK_DT;
      this.tickInput();
    }
    this.net.flushInputs();
    if (this.pingWanted) {
      this.pingWanted = false;
      this.net.ping?.().then((rtt) => {
        if (rtt == null) return;
        this.rtt = this.rtt == null ? rtt : this.rtt + (rtt - this.rtt) * 0.3;
      });
    }
    this.prediction.decay(dt);
    this.clock.update(dt);

    this.updateDragon(sdt);
    this.updateShinkansen(sdt);
    this.updateVehicles(sdt, dt);
    this.updatePlayers(sdt);
    this.updateCamera(dt);
    this.sfx.setListener(this.camera);
    this.updateWorldFx(sdt);
    this.breakables?.update(sdt);
    this.airdrops?.update(sdt, this.serverNow(), this.time);
    this.updateVehicleBreaks();
    this.updateHud(dt);
    this.paperFigures();
    this.pipeline.render();
    if (this.photoWanted) {
      // Direkt nach dem Zeichnen ist der Bildpuffer noch gefüllt (kein preserveDrawingBuffer nötig)
      this.photoWanted = false;
      try {
        this.photo = this.renderer.domElement.toDataURL('image/jpeg', 0.85);
      } catch {
        this.photo = null;
      }
    }
  }

  // Geschätzte aktuelle Partiezeit des Servers
  serverNow() {
    return this.clock.serverNow(performance.now() / 1000);
  }

  // Serverzeit minus lokale Zeit (null bis zum ersten Snapshot)
  get timeOffset() {
    return this.clock.offset;
  }

  get riding() {
    return !!(this.myAlive && this.local && this.local.riding && this.dragon);
  }

  updateDragon(dt) {
    const d = this.dragon;
    if (!d) return;
    if (this.timeOffset === null) return;
    const route = this.dragonRoute;
    const t = this.serverNow();
    if (t > route.end) {
      d.dispose();
      this.dragon = null;
      return;
    }
    const at = dragonAt(route, Math.max(0, t), this.tmpV);
    d.root.visible = true;
    d.root.position.set(at.x, at.y, at.z);
    d.root.rotation.y = dragonYaw(route);
    const downstroke = d.update(dt);
    const P = d.root.position;
    if (downstroke) this.sfx.flap(this.sfx.spot(P.x, P.z, 260, 0.8, P.y));
    if (!this.dragonRoared && t > 0.6) {
      this.dragonRoared = true;
      d.roar();
      this.sfx.roar(this.sfx.spot(P.x, P.z, 320, 1, P.y));
    }
  }

  // Shinkansen: Modell an die Zugspitze, Warnlampen, Glocke, Horn, Fahrgeräusch und Hinweis, wenn man auf dem Gleis steht
  updateShinkansen(dt) {
    const sched = this.shinkansen;
    if (!sched || this.timeOffset === null) return;
    const st = shinkansenAt(sched, this.serverNow(), this.trainState);
    this.trainModel.update(st, dt);
    const fx = this.trainFx;
    const L = this.sfx.listener;
    if (!st.phase) {
      if (fx.loop) {
        fx.loop.stop();
        fx.loop = null;
      }
      fx.pass = null;
      return;
    }
    const newPass = fx.pass !== st.pass;
    if (newPass) {
      fx.pass = st.pass;
      fx.bellT = 0;
      fx.horned = 0;
      const me = this.myAlive ? this.local : null;
      if (st.phase === 1 && me && Math.abs(me.x - sched.x) < 150) this.hud.toast('A Shinkansen is approaching! Clear the elevated rail track!', 3500);
    }
    // Nächster Punkt des Zuges (bzw. des Gleises) zum Zuhörer
    const lz = L ? L.z : 0;
    const passed = st.phase === 2 && (lz - st.tail) * st.dir < -40; // Zug ist am Zuhörer vorbei
    // Glocke an den Signalen, bis der Zug vorbei ist
    if (!passed) {
      fx.bellT -= dt;
      if (fx.bellT <= 0) {
        fx.bellT = 0.36;
        this.sfx.railBell(this.sfx.spot(sched.x + 2.4, lz, 70, 0.55, sched.y + 3));
      }
    }
    if (st.phase === 2) {
      const lo = Math.min(st.head, st.tail), hi = Math.max(st.head, st.tail);
      const nz = Math.max(lo, Math.min(hi, lz));
      const s = this.sfx.spot(sched.x, nz, 520, 1, sched.y + 2);
      if (!fx.loop) fx.loop = this.sfx.trainLoop();
      // Doppler-Anteil: kommt der Zug auf einen zu (+) oder fährt er weg (−)
      const approach = Math.max(-1, Math.min(1, ((lz - st.head) * st.dir) / 60));
      fx.loop?.set(s.gain, s.pan, s.far, approach);
      // Horn beim Einfahren und noch einmal, kurz bevor die Spitze den Zuhörer erreicht
      if (fx.horned === 0) {
        fx.horned = 1;
        this.sfx.trainHorn(this.sfx.spot(sched.x, st.head, 700, 1, sched.y + 3));
      } else if (fx.horned === 1 && (lz - st.head) * st.dir > 0 && (lz - st.head) * st.dir < 220) {
        fx.horned = 2;
        this.sfx.trainHorn(this.sfx.spot(sched.x, st.head, 700, 1, sched.y + 3));
      }
    }
    // Hinweis für die eigene Figur auf dem Gleis
    const me = this.myAlive ? this.local : null;
    if (me && !passed && fx.warned !== st.pass && inShinkansenLane(sched, me.x, me.y, 0.5)) {
      fx.warned = st.pass;
      const when = st.phase === 1 ? `in ${Math.ceil(st.left)} s` : 'any second';
      this.hud.center('Shinkansen incoming!', `Get off the track, the train arrives ${when}`, 3500);
    }
  }

  interpolated(id, renderT) {
    const pair = pickSnapshots(this.snapshots, renderT);
    if (!pair) return null;
    const [a, b] = pair;
    let pa = a.players.get(id);
    let pb = b.players.get(id) || pa;
    if (!pa) pa = pb; // gerade erst sichtbar geworden: ohne Überblendung zeigen
    if (!pa) return null;
    const k = pa === pb ? 1 : moveFactor(a.t, b.t, renderT, pa[1], pa[3], pb[1], pb[3]);
    return {
      x: pa[1] + (pb[1] - pa[1]) * k,
      y: pa[2] + (pb[2] - pa[2]) * k,
      z: pa[3] + (pb[3] - pa[3]) * k,
      yaw: lerpAngle(pa[4], pb[4], k),
      pitch: pa[5] + (pb[5] - pa[5]) * k,
      flags: pb[8],
      weapon: pb[9] | ((pb[11] || 0) << 4), // Waffe und Seltenheit in einer Zahl
    };
  }

  // Fahrzeugzustand zur Darstellungszeit (zwischen zwei Snapshots überblendet)
  interpolatedVehicle(id, renderT) {
    const pair = pickSnapshots(this.snapshots, renderT);
    if (!pair) return null;
    const [a, b] = pair;
    const va = a.vehicles?.get(id);
    const vb = b.vehicles?.get(id) || va;
    if (!va) return vb ? { x: vb[2], y: vb[3], z: vb[4], h: vb[5], speed: vb[8], steer: vb[9], grounded: vb[11] !== 0 } : null;
    const k = va === vb ? 1 : moveFactor(a.t, b.t, renderT, va[2], va[4], vb[2], vb[4]);
    return {
      x: va[2] + (vb[2] - va[2]) * k,
      y: va[3] + (vb[3] - va[3]) * k,
      z: va[4] + (vb[4] - va[4]) * k,
      h: lerpAngle(va[5], vb[5], k),
      speed: va[8] + (vb[8] - va[8]) * k,
      steer: vb[9],
      grounded: vb[11] !== 0,
    };
  }

  // Fahrzeuge bewegen (eigenes aus der Vorhersage, fremde interpoliert), Rauch, Motorgeräusche
  updateVehicles(dt, realDt) {
    if (!this.vehicles?.size) return;
    const renderT = this.clock.renderTime(performance.now() / 1000);
    const D = this.myAlive ? this.local?.drive : null;
    const rideId = this.myAlive ? this.local?.passenger?.id : 0;
    const cam = this.camera.position;
    const engines = [];
    for (const v of this.vehicles.values()) {
      if (v.dead) continue;
      const m = v.model;
      let st;
      if (D && D.id === v.id) {
        this.prediction.displayPosition(v.pos, this.inputAcc / TICK_DT);
        st = { x: v.pos.x, y: v.pos.y, z: v.pos.z, h: this.prediction.displayHeading(this.inputAcc / TICK_DT), speed: D.speed, steer: D.steer, grounded: D.onGround };
        v.inView = true;
      } else {
        st = v.inView ? this.interpolatedVehicle(v.id, renderT) : null;
        if (!st) {
          m.root.visible = false;
          continue;
        }
        v.pos.set(st.x, st.y, st.z);
      }
      v.h = st.h;
      v.speed = st.speed;
      v.steer = st.steer;
      const d2 = cam.distanceToSquared(v.pos);
      // Das eigene Fahrzeug immer (die Kamera sitzt in der Ich-Sicht darin; sonst bliebe es nach einem Sprung
      // über weite Strecken unsichtbar am alten Ort stehen)
      m.root.visible = d2 < 400 ** 2 || (!!D && D.id === v.id) || v.id === rideId;
      if (!m.root.visible) continue;
      m.update(dt, st);
      // Beschädigt: Rauch aus dem Motorraum, stark beschädigt dunkel und dichter
      const frac = v.hp / vehicleStats(v.type).hp;
      if (frac < 0.45 && d2 < 120 ** 2) {
        v.smokeT -= dt;
        if (v.smokeT <= 0) {
          v.smokeT = frac < 0.2 ? 0.07 : 0.16;
          const fwd = v.type === 'moto' ? 0.2 : 1.5;
          const at = this.tmpV.set(v.pos.x - Math.sin(v.h) * fwd, v.pos.y + (v.type === 'moto' ? 0.8 : 1.1), v.pos.z - Math.cos(v.h) * fwd);
          this.effects.smoke(at, frac < 0.2 ? '#3d3742' : '#77737d', frac < 0.2 ? 1.5 : 1.1, 1.5, 1.8, 0.3);
        }
      }
      if ((v.driver || Math.abs(v.speed) > 0.5) && d2 < ENGINE_RANGE ** 2) engines.push({ v, d2, mine: (!!D && D.id === v.id) || v.id === rideId });
    }
    // Nach dem Partieende verstummen die Motoren (das Siegesbild hat eigene Musik)
    this.updateEngines(this.ended ? [] : engines, realDt);
    // Reifen quietschen: Handbremse oder scharfe Kurve bei hohem Tempo (eigenes Fahrzeug)
    if (D) {
      const v = this.vehicles.get(D.id);
      const skidding = D.onGround && ((this.lastKeys & KEY.JUMP) && Math.abs(D.speed) > 7 || (D.steer && Math.abs(D.speed) > vehicleStats(D.type).maxSpeed * 0.8));
      this.skidT -= realDt;
      if (skidding && this.skidT <= 0 && v) {
        this.skidT = 0.24;
        this.sfx.skid(Math.min(1, Math.abs(D.speed) / 20));
        this.effects.dust(this.tmpV.set(v.pos.x + Math.sin(v.h) * 1.2, v.pos.y, v.pos.z + Math.cos(v.h) * 1.2), 2, '#d8d2c6', 0.6);
      }
    }
  }

  // Bis zu MAX_ENGINES Motorgeräusche (das eigene Fahrzeug immer), Drehzahl aus dem Tempo
  updateEngines(list, dt) {
    list.sort((a, b) => (b.mine - a.mine) || a.d2 - b.d2);
    const keep = new Set();
    for (const { v, d2, mine } of list.slice(0, MAX_ENGINES)) {
      keep.add(v.id);
      let e = this.engines.get(v.id);
      if (!e) {
        e = this.sfx.engine(v.type);
        if (!e) continue;
        this.engines.set(v.id, e);
      }
      const T = vehicleStats(v.type);
      const ratio = Math.min(1, Math.abs(v.speed) / T.maxSpeed);
      // Vier Gänge: die Drehzahl steigt je Gang und fällt beim Schalten
      const gear = Math.min(3, Math.floor(ratio * 4));
      const rpm = ratio < 0.02 ? 0.05 : 0.18 + (ratio * 4 - gear) * 0.62 + gear * 0.05;
      const driving = mine && this.local?.drive?.id === v.id; // als Mitfahrer bestimmt das Tempo die Last
      const load = driving ? ((this.lastKeys & (KEY.FWD | KEY.BACK)) ? 1 : 0) : Math.min(1, ratio * 1.5);
      const vol = mine ? 1 : (1 - Math.sqrt(d2) / ENGINE_RANGE) ** 2 * 0.8;
      e.set(rpm, load, vol, mine ? 0 : this.sfx.spot(v.pos.x, v.pos.z, ENGINE_RANGE).pan);
    }
    for (const [id, e] of this.engines) {
      if (keep.has(id)) continue;
      e.stop();
      this.engines.delete(id);
    }
  }

  updatePlayers(dt) {
    const renderT = this.clock.renderTime(performance.now() / 1000);
    // Sichtbereich der Kamera (Stand des letzten Bilds; der Rand in CULL_NEAR und im Radius fängt Drehungen ab)
    this.camera.updateMatrixWorld();
    _frustum.setFromProjectionMatrix(_projView.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert()));
    for (const p of this.players.values()) {
      const m = p.model;
      let gliding;
      let freefall = false;
      let grounded;
      let sprint;
      let crouch = false;
      let slide = false;
      let climb = false;
      let riding = false;
      let car = null; // Fahrzeug, in dem die Figur sitzt
      let seat = 0; // Platz darin (0 = Fahrer)
      let lean = false; // Mitfahrer lehnt sich zum Schießen aus dem Autofenster
      let twist = 0; // Oberkörperdrehung gegenüber der Sitzrichtung
      let downed = false;
      if (p.marker) p.marker.sprite.visible = false;
      if (p.id === this.myId && this.local && this.myAlive) {
        if (this.local.drive) car = this.vehicles.get(this.local.drive.id) || null;
        const ride = this.myPassengerSeat();
        riding = this.riding;
        if (riding) {
          // Auf dem Sattel sitzen (der Drache fliegt nach der geschätzten Serverzeit)
          this.dragon.seatPosition(p.pos);
          p.prev.copy(p.pos);
        } else if (ride) {
          // Mitfahrer: auf dem eigenen Platz des dargestellten Fahrzeugs
          car = ride.car;
          seat = ride.seat;
          const at = seatPosition({ type: car.type, x: car.pos.x, z: car.pos.z, h: car.h }, seat);
          p.pos.set(at.x, car.pos.y, at.z);
          if ((this.lastKeys & KEY.FIRE) || this.input.aiming) this.leanUntil = this.time + 1;
          lean = hasCabin(car.type) && this.time < (this.leanUntil || 0);
        } else this.prediction.displayPosition(p.pos, this.inputAcc / TICK_DT);
        p.yaw = riding ? dragonYaw(this.dragonRoute) : this.input.yaw;
        p.pitch = this.input.pitch;
        gliding = this.local.gliding && !riding;
        freefall = gliding && this.local.chute === false;
        // Fallschirm geht auf (Taste oder automatisch, auch im Spiel nach einem Sprung): Ruck, Geräusch
        if (gliding && !freefall && (p.freefallSeen || !p.glideSeen)) {
          this.sfx.chuteOpen();
          this.trauma = Math.min(1, this.trauma + 0.3);
        }
        p.freefallSeen = freefall;
        p.glideSeen = gliding;
        grounded = this.local.onGround;
        sprint = !!this.local.sprinting;
        crouch = !!this.local.crouching;
        slide = !!this.local.sliding;
        climb = !!this.local.climbing;
        downed = !!this.local.downed;
        // Doppelsprung sofort zeigen (nicht erst mit dem Serverecho)
        const aj = this.local.airJumps || 0;
        if (aj > (p.airJumpsSeen || 0)) {
          this.airJumpPuff(p);
          this.trauma = Math.min(1, this.trauma + 0.08);
        }
        p.airJumpsSeen = aj;
        const slot = this.me?.sl[this.activeSlot];
        p.weapon = slot ? slot[0] | ((slot[2] || 0) << 4) : 0;
        p.seen = true;
      } else {
        p.onFoot = false; // für die Zuschauer-Ich-Sicht (updateHeadCam): steht/läuft die Figur, ohne Schirm und Fahrzeug?
        const s = this.interpolated(p.id, renderT);
        if (!s) {
          m.root.visible = false;
          continue;
        }
        if (!p.seen) {
          p.prev.set(s.x, s.y, s.z);
          p.seen = true;
        }
        if (s.flags & FLAG.RIDING) {
          // Noch auf dem Drachen: Figur nicht zeigen (sie sitzt im Sattel)
          m.root.visible = false;
          p.seen = false;
          continue;
        }
        let at = s;
        if (s.flags & FLAG.DRIVE) {
          const o = this.occupantOf(p.id);
          car = o ? o.car : null;
          if (!car || !car.model.root.visible) {
            m.root.visible = false;
            p.prev.set(s.x, s.y, s.z);
            continue;
          }
          // Auf den Platz des dargestellten Fahrzeugs setzen (gleiche Überblendung wie das Fahrzeug)
          seat = o.seat;
          const sp = seatPosition({ type: car.type, x: car.pos.x, z: car.pos.z, h: car.h }, seat);
          at = { x: sp.x, y: car.pos.y, z: sp.z };
          lean = (s.flags & FLAG.LEAN) !== 0;
        }
        p.pos.set(at.x, at.y, at.z);
        p.yaw = s.yaw;
        p.pitch = s.pitch;
        p.weapon = s.weapon;
        gliding = (s.flags & FLAG.GLIDING) !== 0;
        freefall = gliding && (s.flags & FLAG.FREEFALL) !== 0;
        grounded = (s.flags & FLAG.GROUND) !== 0;
        sprint = (s.flags & FLAG.SPRINT) !== 0;
        crouch = (s.flags & FLAG.CROUCH) !== 0;
        slide = (s.flags & FLAG.SLIDE) !== 0;
        climb = (s.flags & FLAG.CLIMB) !== 0;
        downed = (s.flags & FLAG.DOWN) !== 0;
        p.onFoot = !gliding && !car;
        p.sprinting = sprint;
        p.crouching = crouch;
      }
      // Geschwindigkeit und Bewegungsrichtung relativ zur Blickrichtung (für Lauf-, Rückwärts- und Seitwärtsschritte)
      const inv = 1 / Math.max(dt, 1e-3);
      const vx = (p.pos.x - p.prev.x) * inv;
      const vz = (p.pos.z - p.prev.z) * inv;
      const vyRaw = (p.pos.y - p.prev.y) * inv;
      const v = Math.hypot(vx, vz);
      const k = Math.min(1, dt * 10);
      p.speed += (Math.min(v, 15) - p.speed) * k;
      if (v > 0.6) {
        const sinY = Math.sin(p.yaw);
        const cosY = Math.cos(p.yaw);
        p.moveF += ((-sinY * vx - cosY * vz) / v - p.moveF) * k;
        p.moveR += ((cosY * vx - sinY * vz) / v - p.moveR) * k;
      } else {
        p.moveF += (1 - p.moveF) * k;
        p.moveR += (0 - p.moveR) * k;
      }
      p.vy += (Math.max(-30, Math.min(30, vyRaw)) - p.vy) * Math.min(1, dt * 14);
      p.prev.copy(p.pos);
      // Staub bei Landung und beim Sprinten
      if (p.alive && !gliding) {
        const wet = grounded && p.pos.y < WATER_LEVEL;
        if (wet && (p.airTime > 0.3 || p.speed>0.6) && this.camera.position.distanceToSquared(p.pos)<35**2) {
          p.dustT -= dt;
          if (p.airTime>0.3 || p.dustT<=0) {
            this.worldGroup.userData.water.userData.step(p.pos.x,p.pos.z,this.time,p.airTime>0.3?1:0.54);
            p.dustT = 0.26;
          }
        }
        if (grounded && p.airTime > 0.3) {
          if (!wet) this.effects.dust(p.pos, 7);
          if (p.id === this.myId) {
            this.trauma = Math.min(1, this.trauma + 0.22);
            this.sfx.land();
          }
        }
        // Slide: Staubfahne hinter der Figur, Geräusch beim Start
        if (slide && grounded) {
          if (!p.wasSliding && p.id === this.myId) {
            this.sfx.slide();
            this.trauma = Math.min(1, this.trauma + 0.12);
          }
          p.slideDust = (p.slideDust ?? 0) - dt;
          if (p.slideDust <= 0 && !wet && this.camera.position.distanceToSquared(p.pos) < 60 ** 2) {
            p.slideDust = 0.06;
            this.effects.dust(p.pos, 2, '#efe3c8', 0.7);
          }
        }
        p.wasSliding = slide;
        if (grounded && !wet && sprint && p.speed > 7) {
          p.dustT -= dt;
          if (p.dustT <= 0) {
            p.dustT = 0.2;
            this.effects.dust(p.pos, 1, '#f3ead6', 0.5);
          }
        }
        // Schritte im Takt des Tempos; andere Figuren hört man räumlich (geduckt leiser)
        if (grounded && !car && !slide && !climb && !downed && p.speed > 1.6) {
          p.stepT = (p.stepT ?? 0) - dt;
          if (p.stepT <= 0) {
            p.stepT = Math.max(0.24, Math.min(0.55, 2.4 / p.speed));
            const quiet = crouch ? 0.35 : 1;
            if (p.id === this.myId) this.sfx.step(0.75 * quiet, wet);
            else if (this.camera.position.distanceToSquared(p.pos) < STEP_RANGE ** 2) this.sfx.step(this.sfx.spot(p.pos.x, p.pos.z, STEP_RANGE, quiet), wet);
          }
        }
      }
      p.airTime = grounded || gliding ? 0 : p.airTime + dt;
      m.root.visible = p.alive || this.time - p.deadAt < 6;
      m.root.position.copy(p.pos);
      // Das Pflaster im Zentrum liegt 5 cm über dem Gelände.
      if (grounded && Math.hypot(p.pos.x,p.pos.z)<13.5) m.root.position.y+=0.05;
      m.root.rotation.set(0, p.yaw, 0);
      if (car) {
        // Sitzend auf dem eigenen Platz (Auto: hinter den getönten Scheiben). Die Lage folgt der geneigten
        // Karosserie. Mitfahrer drehen sich zum Ziel; im Auto lehnen sie sich dabei aus dem Fenster.
        riding = true;
        gliding = false;
        grounded = true;
        car.model.seatWorld(seat, lean, m.root.position);
        // Mitfahrer drehen den Oberkörper bis 85° zum Ziel, darüber hinaus dreht sich die ganze Figur
        let yaw = car.h;
        if (seat > 0) {
          const d = Math.atan2(Math.sin(p.yaw - car.h), Math.cos(p.yaw - car.h));
          twist = THREE.MathUtils.clamp(d, -1.5, 1.5);
          yaw = car.h + d - twist;
        }
        m.root.rotation.y = yaw;
        // Hinauslehnen: um die Längsachse des Fahrzeugs gekippt (Hüfte bleibt auf dem Sitz)
        if (car.model.seatRoll) {
          _qLean.setFromAxisAngle(_axisY, car.h)
            .multiply(_qRoll.setFromAxisAngle(_axisZ, car.model.seatRoll))
            .multiply(_qYaw.setFromAxisAngle(_axisY, yaw - car.h));
          m.root.quaternion.copy(_qLean);
        }
      }
      const gap = p.pos.y - groundHeight(this.world, p.pos.x, p.pos.z, p.pos.y);
      m.shadow.visible = p.alive && !riding && gap < 4 && gap > -0.15;
      m.shadow.position.y = 0.028 - gap;
      m.shadow.material.opacity = 0.54 * (1 - THREE.MathUtils.clamp(gap / 4, 0, 1));
      m.setWeapon(p.weapon);
      // Eigene Figur bei sehr naher Kamera ausblenden (z. B. an Wänden)
      if (p.id === this.myId) m.root.visible = m.root.visible && (this.viewDist > 1.0 || this.headCamId === p.id);
      const camD2 = p.pos.distanceToSquared(this.camera.position);
      const distant = p.id !== this.myId && camD2 > 55 ** 2;
      p.climb = climb; // Zuschauen in der Ich-Sicht: Kletterhände der beobachteten Figur
      const [lodNear, lodFar] = this.quality.lod || [22, 60];
      m.setLod(camD2 > lodFar ** 2 ? 2 : camD2 > lodNear ** 2 ? 1 : 0);
      // Figuren außer Sicht (Radius 4 m schließt ihren Schatten ein; nahe Figuren immer) nicht zeichnen und nur
      // alle 0,1 s weiteranimieren. Kommen sie ins Bild, holt die Animation die Zeit auf einmal nach.
      const culled = p.id !== this.myId && m.root.visible && camD2 > CULL_NEAR ** 2
        && !_frustum.intersectsSphere(_sphere.set(_cullV.set(p.pos.x, p.pos.y + 1, p.pos.z), gliding ? 5 : 4));
      if (culled) m.root.visible = false;
      p.idleDt = (p.idleDt || 0) + dt;
      if (!culled || p.idleDt >= 0.1) {
        m.update(Math.min(p.idleDt, 0.25), { distant, heightAt:this.world.heightAt, speed: riding ? 0 : p.speed, moveF: p.moveF, moveR: p.moveR, vy: riding ? 0 : p.vy, grounded: grounded || riding, gliding, freefall, alive: p.alive, pitch: p.pitch, sprint, crouch, slide, riding, climb, downed: downed && p.alive, twist, seated: !!car && hasCabin(car.type) && (car.type === 'sport' ? 'low' : true), bars: !!car && car.type === 'moto' && seat === 0, grips: car && seat === 0 ? (p.grips = car.model.driverGrips(p.grips)) : null });
        p.idleDt = 0;
      }
      p.downed = downed && p.alive;
      if (m.nameTag) {
        const d = p.pos.distanceTo(this.camera.position);
        m.nameTag.visible = p.alive && d < 45 && !this.inSmoke(p.pos) && this.headCamId !== p.id;
      }
      if (p.marker && p.alive) {
        // Teammitglied: Markierung über dem Kopf (am Boden tiefer und rot), nicht direkt vor der Kamera
        const d = p.pos.distanceTo(this.camera.position);
        p.marker.sprite.visible = d > 3.5 && !this.ended;
        p.marker.sprite.position.set(p.pos.x, p.pos.y + (downed ? 1.0 : car && car.type === 'sport' ? 1.6 : car && car.type === 'car' ? 2.1 : 2.15), p.pos.z);
        p.marker.setState(downed ? (this.reviveOf(p.id) ? 'revive' : 'down') : 'ok');
      }
    }
  }

  updateCamera(dt) {
    let target = null;
    let gliding = false;
    let freefall = false;
    let riding = false;
    if (this.myAlive) {
      const me = this.players.get(this.myId);
      if (me && this.local) {
        target = me.pos;
        gliding = this.local.gliding;
        freefall = gliding && this.local.chute === false && !this.riding;
      }
      riding = this.riding;
    } else {
      const s = this.players.get(this.spectateId);
      if (s && s.alive) target = s.pos;
      else {
        const me = this.players.get(this.myId);
        target = me ? me.pos : null;
      }
    }
    const drive = this.myAlive ? this.local?.drive : null;
    const pass = this.myPassengerSeat(); // als Mitfahrer: Schulterkamera wie zu Fuß (zielen, Ich-Sicht)
    this.updateScope(dt, gliding, riding || !!drive);
    if (!target) {
      this.camera.position.set(0, 90, 120);
      this.camera.lookAt(0, 0, 0);
      this.camDist = 99;
      return;
    }
    // Am Steuer: Kamera folgt von selbst hinter das Fahrzeug, wenn man eine Weile nicht umschaut
    if (drive && Math.abs(drive.speed) > 3 && performance.now() - this.input.lastLookAt > CAM_FOLLOW_AFTER) {
      const k = 1 - Math.exp(-2.2 * dt);
      const heading = this.prediction.displayHeading(1) + (drive.speed < 0 ? Math.PI : 0);
      this.input.yaw = lerpAngle(this.input.yaw, heading, k);
      this.input.pitch += (-0.16 - this.input.pitch) * k;
    }
    const yaw = this.input.yaw;
    const pitch = this.input.pitch;
    const piv = drive
      ? { x: target.x, y: target.y + (drive.type === 'moto' ? 1.75 : drive.type === 'sport' ? 1.6 : 2.1), z: target.z }
      : pass ? aimPivot({ ...this.local, crouching: false, downed: false, x: target.x, y: target.y, z: target.z }, yaw)
      : aimPivot(riding ? { x: target.x, y: target.y + 0.6, z: target.z } : this.myAlive && this.local ? { ...this.local, x: target.x, y: target.y, z: target.z } : target, yaw);
    // Absprung: Der Drehpunkt wechselt vom Sattel (0,6 m über der Figur) zu Augenhöhe neben dem Kopf. Den Unterschied
    // nicht in einem Bild springen lassen, sondern kurz ausblenden (sonst ruckt das Bild beim Absprung ~1,4 m).
    if (this.pivRiding && !riding && this.myAlive && this.pivLast) {
      this.pivKick.set(this.pivLast.x - (piv.x - target.x), this.pivLast.y - (piv.y - target.y), this.pivLast.z - (piv.z - target.z));
    }
    this.pivRiding = riding;
    this.pivLast = { x: piv.x - target.x, y: piv.y - target.y, z: piv.z - target.z };
    if (this.pivKick.lengthSq() > 1e-6) {
      piv.x += this.pivKick.x;
      piv.y += this.pivKick.y;
      piv.z += this.pivKick.z;
      this.pivKick.multiplyScalar(Math.exp(-6 * dt));
    } else this.pivKick.set(0, 0, 0);
    const dir = aimDirection(yaw, pitch);
    // Sanft vom Drachen zum Gleitflug und zur Schulter wechseln. Kollisionen sofort berücksichtigen.
    const desired = drive ? (drive.type === 'moto' ? 5.8 : 7.8) : pass ? (pass.car.type === 'moto' ? 4.6 : 5.6) : riding ? 17 : freefall ? 6.5 : gliding ? 7.5 : this.myAlive ? CAM_DIST : 6;
    this.followDistance = THREE.MathUtils.damp(this.followDistance, desired, 6, dt);
    let dist = this.followDistance;
    const t = raycastWorld(this.world, piv.x, piv.y, piv.z, -dir.x, -dir.y, -dir.z, dist + 0.3);
    if (t !== Infinity) dist = Math.max(0.4, t - 0.3);
    // Sofort einziehen, nach Verlassen einer Wand sanft zurückfahren.
    dist = Math.min(dist, THREE.MathUtils.damp(this.camDist,dist,9,dt));
    this.camDist = dist;
    // Ich-Perspektive und Zielen: Kamera im Drehpunkt der Schusslinie, die Bildmitte ist genau dort,
    // wo der Schuss hingeht. Im freien Fall, am Schirm, am Steuer und beim Zuschauen: Augen der Figur (updateHeadCam).
    // Die Schulterkamera bleibt auf dem Drachen, als Ausgangslage für die Überblendung und im Siegesbild.
    const fpWanted = this.firstPerson && this.myAlive && !this.ended && !!this.local && !gliding && !riding && !drive;
    // Freier Fall, Schirm, Fahrersitz und Zuschauen: Kamera in den Augen der Figur (headCam). Auf dem Drachen bleibt
    // die Schulterkamera (Überblick über die Karte); nach dem Absprung fährt sie langsam in den Kopf (HEAD_BLEND_JUMP).
    this.headCamWanted = this.firstPerson && !this.ended && !fpWanted
      ? (this.myAlive ? (this.local && !riding && (gliding || drive) ? this.myId : null) : (this.players.get(this.spectateId)?.alive ? this.spectateId : null))
      : null;
    this.headJump = this.myAlive && gliding && !riding;
    this.fpT = THREE.MathUtils.clamp(this.fpT + (fpWanted ? dt * 4 : -dt * 3), 0, 1);
    const close = Math.max(THREE.MathUtils.smoothstep(this.fpT, 0, 1), this.scopeT > 0 ? THREE.MathUtils.smoothstep(this.scopeT, 0, 0.75) : 0);
    if (close > 0) dist = THREE.MathUtils.lerp(dist, 0, close);
    this.viewDist = dist;
    this.camera.position.set(piv.x - dir.x * dist, piv.y - dir.y * dist, piv.z - dir.z * dist);
    if (dist < 1 && !drive && !riding) {
      // Der Drehpunkt liegt rechts neben dem Kopf: steht dort eine Wand, rückt die Kamera zum Kopf hin
      // (sonst sähe man durch die Wand)
      const P = this.camera.position;
      const ex = P.x - target.x, ez = P.z - target.z;
      const len = Math.hypot(ex, ez);
      if (len > 0.01) {
        const hit = raycastWorld(this.world, target.x, P.y, target.z, ex / len, 0, ez / len, len + 0.2);
        if (hit < len + 0.2) {
          const k = Math.max(0, hit - 0.2) / len;
          P.set(target.x + ex * k, P.y, target.z + ez * k);
        }
      }
    }
    this.camera.rotation.set(pitch, yaw, 0, 'YXZ');
    this.updateHeadCam(dt);
    // Kamera-Feedback: kurze Erschütterung (klingt schnell ab) und weiteres Sichtfeld bei Tempo
    if (this.trauma > 0) {
      const tq = this.trauma * this.trauma * (this.graphics.shake / 100);
      const t = this.time * 38;
      this.camera.rotation.x += Math.sin(t * 1.3) * 0.012 * tq;
      this.camera.rotation.y += Math.sin(t * 1.7 + 1.3) * 0.012 * tq;
      this.camera.rotation.z = Math.sin(t * 2.1 + 2.1) * 0.016 * tq;
      this.trauma = Math.max(0, this.trauma - dt * 2.2);
    }
    const speed = this.myAlive && this.local ? Math.hypot(this.local.vx,this.local.vz) : 0;
    const sliding = this.myAlive && !!this.local?.sliding;
    const fovTarget = this.baseFov + (drive ? 12 * THREE.MathUtils.smoothstep(speed, 8, 30) : riding ? 6 : freefall ? 9 + 5 * THREE.MathUtils.smoothstep(-this.local.vy, 8, 30) : gliding ? 9 : sliding ? 10 : 6*THREE.MathUtils.smoothstep(speed,6,9.5));
    this.fovNow += (fovTarget - this.fovNow) * Math.min(1, dt * 5);
    const zoomT = this.scopeT * (1 - 0.75 * this.boltK); // beim Repetieren Zielfernrohr kurz abgesetzt
    const fov = zoomT > 0 ? THREE.MathUtils.lerp(this.fovNow, zoomFov(this.baseFov, this.scopeZoom), zoomT) : this.fovNow;
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.updateHeldGrenade(dt);
    this.updateViewModel(dt, fov);
    // Umsehen im Zielfernrohr so verlangsamen, dass es sich gleich schnell anfühlt wie ohne
    this.input.lookScale = Math.min(1, Math.tan(THREE.MathUtils.degToRad(fov / 2)) / Math.tan(THREE.MathUtils.degToRad(this.baseFov / 2)));
    // In der Lichtebene auf ganze Schattenpixel einrasten. Das stabilisiert
    // ruhende Kanten, wenn sich die Kamera langsam bewegt.
    const center = this.sun.target.position.copy(target);
    const texel = 96 / this.sun.shadow.mapSize.x;
    for (const axis of shadowAxes) {
      const along = center.dot(axis);
      center.addScaledVector(axis,Math.round(along/texel)*texel-along);
    }
    this.sun.position.copy(center).add(sunOffset);
    // Weltmatrix und Sichtmatrix jetzt rechnen: Die Szene rechnet Matrizen selbst (scene/matrices.js), dabei
    // bliebe matrixWorldInverse der Kamera auf dem Stand vom Anfang des Bilds (Bild käme ein Bild zu spät)
    this.camera.updateMatrixWorld();
  }

  // Ich-Sicht ohne Waffenbild: Kamera sitzt in den Augen der Figur (beim Absprung, am Steuer und beim Zuschauen).
  // Der Kopf der Figur wird ausgeblendet, Körper, Arme, Schirm, Drache und Fahrzeug bleiben sichtbar. Beim
  // Zuschauen folgt der Blick der beobachteten Figur. Wechsel blenden kurz über (headT).
  updateHeadCam(dt) {
    // Andere Figuren nur, solange sie gezeichnet werden (sonst stimmt ihre Lage nicht); bis dahin Schulterkamera
    const want = this.headCamWanted;
    const p = want != null && (want === this.myId || this.players.get(want)?.model?.root.visible) ? this.players.get(want) : null;
    const id = p ? want : null;
    if (id !== this.headCamId) {
      // Neue Figur (Absprung beginnt, Zuschauen wechselt): Kopf der alten wieder zeigen
      const old = this.headCamId != null ? this.players.get(this.headCamId) : null;
      if (old?.model?.head) old.model.head.visible = true;
      if (this.headCamId != null && id != null) this.headT = 0;
      this.headCamId = id;
      if (p && id !== this.myId) {
        this.headYaw = p.yaw;
        this.headPitch = p.pitch || 0;
      }
    }
    // Nach dem Absprung langsam vom Drachen-Überblick in die Augen, sonst kurz überblenden
    const rate = p && this.headJump ? 1 / HEAD_BLEND_JUMP : 4;
    this.headT = THREE.MathUtils.clamp(this.headT + (p ? dt * rate : -dt * 4), 0, 1);
    this.specFp = null;
    if (!p || !p.model?.head) {
      this.specEyeY = null;
      return;
    }
    const k = THREE.MathUtils.smoothstep(this.headT, 0, 1);
    if (id !== this.myId && p.onFoot) {
      // Zuschauen bei einer Figur zu Fuß: genau die Ich-Sicht, die die Figur selbst hat. Kamera im Drehpunkt der
      // Schusslinie (wie beim Spielen), die Figur selbst wird ausgeblendet und ihre Waffe als Waffenbild gezeigt.
      // Früher saß die Kamera im animierten Kopf: der wackelt beim Laufen und Schießen (Bild wirkte doppelt),
      // und man sah Arme und Waffe der Figur von innen bzw. gar nicht.
      const r = 1 - Math.exp(-14 * dt);
      this.headYaw = lerpAngle(this.headYaw, p.yaw, r);
      this.headPitch += ((p.pitch || 0) - this.headPitch) * r;
      _eyeQ.setFromEuler(_eyeEuler.set(this.headPitch, this.headYaw, 0, 'YXZ'));
      this.camera.quaternion.slerp(_eyeQ, k);
      const eyeY = eyeHeight({ crouching: p.crouching, downed: p.downed });
      this.specEyeY = this.specEyeY == null ? eyeY : THREE.MathUtils.damp(this.specEyeY, eyeY, 12, dt);
      const piv = aimPivot({ x: p.pos.x, y: p.pos.y + this.specEyeY - EYE_HEIGHT, z: p.pos.z }, this.headYaw);
      this.camera.position.lerp(_eye.set(piv.x, piv.y, piv.z), k);
      // Die Figur nicht von innen zeigen: auf dem Weg in den Kopf ab der Hälfte ganz ausblenden
      if (k > 0.5 || this.camera.position.distanceToSquared(_eye) < 1.6 ** 2) p.model.root.visible = false;
      if (k > 0.5) {
        this.viewDist = 0.5;
        if (!p.downed) this.specFp = p;
      }
      return;
    }
    this.specEyeY = null;
    if (id !== this.myId) {
      // Blick der beobachteten Figur, leicht geglättet (Schnappschüsse kommen 20-mal pro Sekunde); beim
      // Wechsel von der Schulterkamera her überblendet
      const r = 1 - Math.exp(-14 * dt);
      this.headYaw = lerpAngle(this.headYaw, p.yaw, r);
      this.headPitch += ((p.pitch || 0) - this.headPitch) * r;
      _eyeQ.setFromEuler(_eyeEuler.set(this.headPitch, this.headYaw, 0, 'YXZ'));
      this.camera.quaternion.slerp(_eyeQ, k);
    }
    const head = p.model.head;
    head.visible = this.headT < 0.5;
    p.model.root.updateMatrixWorld(true);
    // Kopfmitte plus ein Stück in Blickrichtung (so schaut man auch nach hinten nicht durch den eigenen Hinterkopf).
    // Richtung aus der Drehung: die Kamera hängt direkt an der Szene, ihre Weltmatrix wird erst am Ende gerechnet.
    const eye = head.localToWorld(_eye.copy(HEAD_EYE));
    _eyeDir.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    eye.addScaledVector(_eyeDir, EYE_AHEAD);
    this.camera.position.lerp(eye, k);
    // Auf dem Weg in den Kopf nicht mitten durch den eigenen Körper fahren: kurz vor dem Ziel ausblenden
    if (k < 1 && this.camera.position.distanceToSquared(eye) < 1.6 ** 2) p.model.root.visible = false;
    if (k > 0.5) this.viewDist = 0.5;
  }

  // Zielen mit Schusswaffen (Rechtsklick): Zoom und Visier je Waffe, nicht im Sprint, Slide,
  // Gleitflug, auf dem Drachen oder im Fahrzeug. Zielfernrohr (Falkenauge, Präzisionsgewehr): Blick durchs Glas.
  updateScope(dt, gliding, riding) {
    const held = this.myAlive && !this.ended ? this.me?.sl[this.activeSlot] : null;
    const W = held ? weaponStats(WEAPON_IDS[held[0]], held[2]) : null;
    const canScope = !!(W?.aim && this.local && !gliding && !riding && !this.local.downed && !this.local.climbing);
    // Beim Nachladen kommt die Waffe aus dem Visier
    const want = canScope && this.input.aiming && !this.local.sprinting && !this.local.sliding && !this.localReload;
    if (want) {
      this.scopeZoom = W.aim.zoom;
      if (this.sightShown !== W.id) {
        // Visier wechseln (z. B. nach Waffenwechsel): Klassen für das passende Overlay setzen
        this.sightShown = W.id;
        const el = document.getElementById('scope');
        if (el) {
          el.dataset.sight = W.aim.sight;
          el.dataset.weapon = W.id;
        }
      }
    }
    // Schnell rein, etwas schneller raus; Zielfernrohre brauchen etwas länger als offene Visiere
    const inRate = W?.aim?.sight === 'scope' ? 7 : 10;
    const aimNow = want && !this.heldGren.busy; // mit der Granate in der Hand wird nicht gezielt
    this.scopeT = THREE.MathUtils.clamp(this.scopeT + (aimNow ? dt * inRate : -dt * 11), 0, 1);
    // Repetieren (nur mit Zielfernrohr): Auge kurz vom Okular, damit man Hand und Verschluss sieht
    const cycling = this.vmBolt > 0 && this.vmBolt < 0.82 && W?.aim?.sight === 'scope';
    this.boltK = THREE.MathUtils.damp(this.boltK, cycling ? 1 : 0, cycling ? 14 : 9, dt);
    if (this.boltK < 0.005) this.boltK = 0;
    const shown = Math.round(THREE.MathUtils.smoothstep(this.scopeT, 0.6, 1) * (1 - this.boltK) * 100) / 100;
    if (shown !== this.scopeShown) {
      this.scopeShown = shown;
      const el = document.getElementById('scope');
      if (el) {
        el.style.opacity = String(shown);
        el.classList.toggle('hidden', shown === 0);
      }
      const hud = document.getElementById('hud');
      hud?.classList.toggle('aiming', shown > 0.5);
      hud?.classList.toggle('scoped', shown > 0.5 && document.getElementById('scope')?.dataset.sight === 'scope');
    }
    if (W?.aim?.sight === 'rocket' && shown > 0) this.updateRocketMarks();
    this.scopeState = { canScope, scoped: want };
    // Einmal pro Partie erklären, wie das Zielen geht
    if (canScope && !this.scopeHinted) {
      this.scopeHinted = true;
      this.hud.toast(`Aim: hold ${this.input.binds.label('aim')} (less spread)`);
    }
  }

  // Panzerfaust-Visier: Marken dort, wo die Rakete nach 50 bzw. 100 m ankommt (sie sinkt leicht ab)
  updateRocketMarks() {
    const half = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const h = window.innerHeight / 2;
    const m50 = Math.round((Math.tan(dropAngle(50)) / half) * h);
    const m100 = Math.round((Math.tan(dropAngle(100)) / half) * h);
    const key = m50 * 10000 + m100;
    if (key === this.rocketMarks) return;
    this.rocketMarks = key;
    const el = document.getElementById('scope');
    el?.style.setProperty('--m50', `${m50}px`);
    el?.style.setProperty('--m100', `${m100}px`);
  }

  // Waffe in der Ich-Sicht, gehalten von den Händen der eigenen Figur. In der Ich-Perspektive immer sichtbar
  // (aus der Hüfte, wippt beim Laufen, zieht beim Umsehen leicht nach), beim Zielen hebt sie sich vor das Auge:
  // Visierlinie in der Bildmitte. Beim Zielfernrohr verschwindet sie hinter dem Glas.
  updateViewModel(dt, fov) {
    // Beim Zuschauen: Waffe der beobachteten Figur (Code aus dem Snapshot: Waffe | Seltenheit << 4)
    const spec = !this.myAlive && !this.ended ? this.specFp : null;
    const specCode = spec ? spec.weapon ?? 0 : 0;
    const held = spec ? [specCode & 15, 0, specCode >> 4]
      : this.myAlive && !this.ended && !this.local?.downed ? this.me?.sl[this.activeSlot] : null;
    const id = held ? WEAPON_IDS[held[0]] : null;
    const aimable = !!(id && weaponStats(id, held[2]).aim);
    // Bei offener Karte hält die Figur den Bogen statt der Waffe
    // Granate in der Hand: Waffe senkt sich aus dem Bild (heldGrenade.js)
    // Klettern: beide Hände an der Wand (climbHands.js), die Waffe ist ganz weg
    const me0 = spec || this.players.get(this.myId);
    const climbing = !!(this.viewDist < 1.0 && this.heldMap.t <= 0 && !this.mapOpen && (spec ? spec.climb : this.myAlive && !this.ended && this.local?.climbing));
    this.climbHands.update(dt, { climbing, vy: spec ? spec.vy || 0 : this.local?.vy || 0, pitch: this.camera.rotation.x, def: me0?.model.def || null });
    // Heil-Item in den Händen (nur die eigene Figur, nicht beim Zuschauen)
    this.healAge = (this.healAge || 0) + dt;
    const healing = !spec && this.myAlive && !this.ended && this.me?.hl && this.viewDist < 1.0 && !this.mapOpen ? this.me.hl : null;
    if (healing) this.healShown = [healing[0], healing[1] + (this.healAge || 0), healing[2]];
    this.heldHeal.update(dt, healing ? this.healShown : null, (spec || this.players.get(this.myId))?.model.def || null);
    const down = Math.max(THREE.MathUtils.smootherstep(this.heldGren.weaponDown, 0, 1), THREE.MathUtils.smootherstep(this.climbHands.k, 0, 0.6), THREE.MathUtils.smootherstep(this.heldHeal.t, 0, 0.7));
    const show = !!(id && this.viewDist < 1.0 && !this.mapOpen && this.heldMap.t <= 0 && down < 0.98 && (spec || (this.scopeT > 0 && aimable) || this.fpT > 0.5));
    this.vmKick = Math.max(0, this.vmKick - dt * 9);
    this.vmSwing = Math.max(0, this.vmSwing - dt / 0.34);
    if (this.vmBolt !== 0) {
      const before = this.vmBolt;
      this.vmBolt += dt / BOLT_TIME;
      if (before < 0.4 && this.vmBolt >= 0.4) this.ejectCasing();
      if (this.vmBolt >= 1) this.vmBolt = 0;
    }
    this.updateCasings(dt);
    this.updateLocalReload(dt);
    const SR = this.specReload;
    if (SR && (!spec || SR.id !== spec.id || (SR.el += dt) >= SR.plan.time)) this.specReload = null;
    if (!show) {
      if (this.viewModel) this.viewModel.group.visible = false;
      this.vmSway.yaw = null;
      return;
    }
    const me = spec || this.players.get(this.myId);
    const def = me?.model.def || null;
    const key = `${id}:${held[2] || 0}:${def?.id}:${weaponModelEpoch()}`;
    if (this.viewModel?.key !== key) {
      if (this.viewModel) {
        this.camera.remove(this.viewModel.group);
        disposeObject(this.viewModel.group);
      }
      if (this.viewModel?.id !== id) this.vmBolt = 0; // Waffe gewechselt: Durchladen abgebrochen
      this.viewModel = { key, id, ...createViewModel(id, held[2] || 0, def) };
      this.camera.add(this.viewModel.group);
    }
    const vm = this.viewModel;
    vm.group.visible = !(vm.sight === 'scope' && this.scopeShown > 0.85);
    vm.group.scale.setScalar(1);
    // Laufen: Wippen; Sprinten: Waffe gesenkt und zur Seite; Umsehen: Waffe zieht kurz nach
    const L = spec ? { vx: 0, vz: 0, vy: spec.vy, sprinting: spec.sprinting } : this.local;
    const speed = spec ? spec.speed : L ? Math.hypot(L.vx, L.vz) : 0;
    const grounded = L && !L.gliding && Math.abs(L.vy || 0) < 0.5;
    this.vmBob += dt * speed * 1.35;
    this.vmSprint = THREE.MathUtils.damp(this.vmSprint, L?.sprinting && speed > 3 ? 1 : 0, 10, dt);
    const sw = this.vmSway;
    const lookYaw = spec ? this.headYaw : this.input.yaw;
    const lookPitch = spec ? this.headPitch : this.input.pitch;
    if (sw.yaw === null) { sw.yaw = lookYaw; sw.pitch = lookPitch; }
    let dy = lookYaw - sw.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const dp = lookPitch - sw.pitch;
    sw.yaw = lookYaw;
    sw.pitch = lookPitch;
    sw.x = THREE.MathUtils.damp(THREE.MathUtils.clamp(sw.x + dy * 0.6, -0.06, 0.06), 0, 9, dt);
    sw.y = THREE.MathUtils.damp(THREE.MathUtils.clamp(sw.y - dp * 0.6, -0.05, 0.05), 0, 9, dt);
    // Beim Repetieren mit Zielfernrohr sinkt die Waffe halb in die Hüfthaltung: Hand und Verschluss gut sichtbar
    // Nachladen: Waffe kommt aus dem Visier herunter
    this.vmReloadK = THREE.MathUtils.damp(this.vmReloadK || 0, (spec ? this.specReload : this.localReload) ? 1 : 0, 12, dt);
    const e = aimable ? THREE.MathUtils.smoothstep(this.scopeT, 0.25, 1) * (1 - 0.6 * this.boltK) * (1 - this.vmReloadK) : 0;
    const free = 1 - e; // Hüfthaltung: wippt und schwingt nach, im Visier ruhig
    const walk = free * (grounded ? THREE.MathUtils.smoothstep(speed, 0.5, 6) : 0);
    const bobX = Math.sin(this.vmBob) * 0.012 * walk;
    const bobY = -Math.abs(Math.cos(this.vmBob)) * 0.012 * walk;
    const run = this.vmSprint * free;
    // Waffenkamera: festes Sichtfeld, beim Zielen etwas enger (Visier rückt näher)
    const vf = viewFovFor(this.scopeZoom || 1, e);
    if (Math.abs(viewCamera.fov - vf) > 0.01) {
      viewCamera.fov = vf;
      viewCamera.updateProjectionMatrix();
    }
    if (vm.id === 'blade') {
      // Klinge rechts unten, Spitze nach vorn oben; Hieb schräg von rechts oben quer durchs Bild
      const sv = this.vmSwing > 0 ? Math.sin((1 - this.vmSwing) * Math.PI) : 0;
      vm.group.position.set(0.24 + bobX - sw.x * 0.5 - sv * 0.34, -0.3 + bobY - sw.y * 0.5 - run * 0.04 + sv * 0.06, -0.5 - sv * 0.05);
      vm.group.scale.setScalar(1);
      vm.group.rotation.set(0.25 - run * 0.4 - sv * 0.3, 0.35 + sv * 0.9, -0.25 + sv * 0.9);
      this.lowerViewModel(vm, down);
      return;
    }
    const bolt = this.vmBolt > 0 ? Math.min(1, this.vmBolt) : 0;
    const R = spec ? this.specReload : this.localReload;
    if (vm.gun.userData.reload?.key === 'warhead' && !R) setSpent(vm.gun, spec ? !!spec.rocketSpent : this.predictedMag <= 0);
    const reload = reloadPose(vm.gun, R?.plan, R ? R.el : -1, vm.fore || this.tmpV.set(0, 0, 0), this.vmReloadSt);
    poseViewModel(vm, { e, bob: [bobX, bobY], sway: [sw.x, sw.y], run: this.vmSprint * (1 - (this.vmReloadK || 0)), kick: this.vmKick, bolt, reload });
    this.lowerViewModel(vm, down);
  }

  // Waffenbild der beobachteten Figur, solange man ihr in der Ich-Sicht zuschaut (sonst null)
  specVm(p) {
    const vm = this.viewModel;
    return !this.myAlive && this.specFp === p && vm?.group.visible ? vm : null;
  }

  // Waffe nach unten aus dem Bild kippen (down 0…1), während die Hände die Granate halten
  lowerViewModel(vm, down) {
    if (down <= 0) return;
    vm.group.position.y -= down * 0.45;
    vm.group.rotateX(-down * 0.7);
  }

  // Leere Hülse fliegt beim Zurückziehen des Verschlusses rechts aus dem Auswurffenster (nur Ich-Sicht)
  ejectCasing() {
    const vm = this.viewModel;
    if (!vm?.group.visible || !vm.bolt) return;
    const m = new THREE.Mesh(casingGeo, casingMat);
    m.layers.set(VIEW_LAYER);
    m.frustumCulled = false;
    vm.group.updateMatrix();
    m.position.set(0.02, vm.bolt.axis[1] + 0.012, -0.04).applyMatrix4(vm.group.matrix);
    m.quaternion.copy(vm.group.quaternion);
    this.camera.add(m);
    const r = Math.random();
    this.casings.push({ m, life: 0.75, v: new THREE.Vector3(0.9 + r * 0.4, 1.0 + r * 0.3, 0.25), spin: new THREE.Vector3(9, 4 + r * 6, 2) });
  }

  updateCasings(dt) {
    for (let i = this.casings.length - 1; i >= 0; i--) {
      const c = this.casings[i];
      c.life -= dt;
      c.v.y -= 7 * dt;
      c.m.position.addScaledVector(c.v, dt);
      c.m.rotation.x += c.spin.x * dt;
      c.m.rotation.y += c.spin.y * dt;
      c.m.rotation.z += c.spin.z * dt;
      if (c.life <= 0) {
        c.m.removeFromParent();
        this.casings.splice(i, 1);
      }
    }
  }

  updateWorldFx(dt) {
    this.rockets.update(dt, this.world);
    this.grenades.update(dt, this.world);
    if (this.world) this.updateGrenadeView();
    this.effects.update(dt, this.camera.position, this.time);
    this.animateWorld(this.worldGroup);
    this.updateAmbienceSound(dt);
    if (this.zone && this.zoneMesh) {
      const w = this.zoneMesh.wall;
      w.visible = this.zone.r > 0.3;
      w.position.set(this.zone.cx, 40, this.zone.cz);
      w.scale.set(Math.max(0.3, this.zone.r), 1, Math.max(0.3, this.zone.r));
      this.zoneMesh.material.uniforms.uTime.value = this.time;
      this.zoneMesh.material.uniforms.uRadius.value = Math.max(1, this.zone.r);
    }
    for (const l of this.loot.values()) {
      const distance = l.mesh.position.distanceToSquared(this.camera.position);
      const [lootFar, lootNear] = this.quality.lootRange || [145, 55];
      l.mesh.visible = distance < lootFar ** 2;
      if (!l.mesh.visible) continue;
      const u = l.mesh.userData;
      u.holder.visible = distance < lootNear ** 2;
      u.holder.rotation.y += dt * 1.6;
      u.holder.position.y = 0.7 + Math.sin(this.time * 2.2 + u.phase) * 0.12;
    }
  }

  // Höhenmesser nach dem Absprung vom Drachen (nicht bei einem Schirm aus einem normalen Sprung): Höhe über dem
  // Boden und Fallgeschwindigkeit, bis die Figur gelandet ist. null = ausblenden.
  altimeter(dt) {
    const L = this.local;
    if (!this.myAlive || !L || this.ended) this.dropping = false;
    else if (this.riding) this.dropping = 'ready';
    else if (this.dropping === 'ready') this.dropping = !!L.gliding;
    else if (!L.gliding) this.dropping = false;
    if (this.dropping !== true) {
      this.fallKmh = 0;
      return null;
    }
    const ground = groundHeight(this.world, L.x, L.z, L.y);
    const h = Math.max(0, L.y - ground);
    // Fallgeschwindigkeit aus der angezeigten Höhe (glatter als die Serverwerte)
    const kmh = this.lastAltY != null && dt > 0 ? Math.max(0, (this.lastAltY - L.y) / dt) * 3.6 : 0;
    this.lastAltY = L.y;
    this.fallKmh = THREE.MathUtils.damp(this.fallKmh || 0, kmh, 5, dt);
    return { h, kmh: this.fallKmh, top: DRAGON_HEIGHT, chute: CHUTE_AUTO_HEIGHT, open: L.chute !== false };
  }

  // Hinweis unten in der Mitte: auf dem Drachen Absprung-Countdown, sonst Gleitsteuerung
  glideTip() {
    const key = (id) => {
      const name = id === 'move' ? this.input.binds.moveLabel() : this.input.binds.label(id);
      return `<kbd>${name.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])}</kbd>`;
    };
    const L = this.local;
    if (!this.riding && L?.gliding && L.chute === false) {
      // Freier Fall: Höhe über dem Boden, Schirm öffnen
      const auto = `opens at ${CHUTE_AUTO_HEIGHT} m`;
      return `${key('move')} steer · ${key('jump')} open parachute · ${key('sprint')} dive · ${auto}`;
    }
    if (!this.riding && L && !L.gliding) return `${key('jump')} open parachute`;
    if (!this.riding) return `${key('move')} glide · ${key('sprint')} descend faster`;
    const t = this.serverNow();
    const r = this.dragonRoute;
    if (t < r.open) return `The cloud dragon is flying over the ${this.world?.map?.kind === 'city' ? 'city' : 'valley'} · jump in ${Math.ceil(r.open - t)} s`;
    const auto = `automatic in ${Math.max(0, Math.ceil(r.forced - t))} s`;
    return `${key('jump')} jump · <kbd>Mouse</kbd> look around · ${auto}`;
  }

  updateHud(dt = 0) {
    const me = this.me;
    const hud = this.hud;
    const selfP = this.players.get(this.myId);
    const downed = !!(this.myAlive && this.local?.downed);
    if (me) {
      hud.setHealth(me.hp, me.ar, downed ? DOWN_HP : this.myStats?.hp, downed);
      hud.setReload(this.localReload ? Math.min(1, this.localReload.el / this.localReload.plan.time) : null);
      hud.setSlots(me.sl, this.activeSlot, [this.predictedMag, this.predictedAmmo], me.gr, [this.input.binds.label('frag'), this.input.binds.label('smoke')]);
      // Ausrüstung und Heil-Items (1.42.0)
      const b = this.input.binds;
      hud.setGear(me.eq ? me.eq[0] : 0, me.eq ? me.eq[1] : 0);
      hud.setHeals(me.hi || [0, 0, 0], [b.label('bandage'), b.label('medkit'), b.label('potion')], me.hl ? me.hl[0] : -1, b.label('heal'));
      const hl = this.myAlive && !this.ended ? me.hl : null;
      if (hl) {
        const H = HEALS[HEAL_KINDS[hl[0]]];
        const el = Math.min(hl[2], hl[1] + (this.healAge || 0));
        hud.setHealing({ name: H.name, left: Math.max(0, hl[2] - el), progress: el / hl[2], shield: hl[0] === 2 });
      } else hud.setHealing(null);
      if (me.hp < this.lastHp && me.out) hud.damageFlash(0.35);
      this.lastHp = me.hp;
      hud.setNavigation(this.zone, this.myAlive ? this.local : null, this.input.yaw, !!me.out);
    }
    // Fadenkreuz zeigt die aktuelle Streuung (Grundstreuung + Dauerfeuer)
    const held = me?.sl[this.activeSlot];
    const W = held ? weaponStats(WEAPON_IDS[held[0]], held[2]) : null;
    const aimF = W && this.local ? aimSpreadFactor(W, { ...this.local, aiming: this.scopeState.scoped }) : 1;
    const spread = W && W.type === 'gun' ? (W.spread * (this.myStats?.spread ?? 1) * (this.local ? spreadFactor(this.local) : 1) + (this.localBloom || 0)) * aimF : 0;
    // Klettern: Hände an der Wand, kein Fadenkreuz
    const climbing = !!(this.myAlive && this.local?.climbing);
    if (climbing !== this.crossClimb) {
      this.crossClimb = climbing;
      document.getElementById('hud')?.classList.toggle('climbing', climbing);
    }
    const gap = Math.round(7 + spread * 260);
    if (gap !== this.crossGap) {
      this.crossGap = gap;
      document.getElementById('crosshair')?.style.setProperty('--gap', `${gap}px`);
    }
    // Am Steuer oder als Mitfahrer: kein Aufnehmen, kein Wiederbeleben
    const drive = this.myAlive && !this.ended ? this.local?.drive || (this.local?.passenger ? this.myPassengerSeat()?.car : null) : null;
    hud.setSpeedLines(this.graphics.speedlines && this.myAlive && !!this.local && (this.local.sprinting || this.local.gliding || this.local.sliding || (!!drive && Math.abs(drive.speed) > 18)));
    hud.setZone(this.zone);
    hud.setAlive(this.aliveCount, this.total, selfP ? selfP.kills : 0, this.teamSize > 1 ? this.aliveTeams : null);
    hud.setMe(selfP?.name || '', this.teamSize > 1 ? this.mateColors.get(this.myId) : null);
    this.updateTeamHud(me);

    // Hinweis zum Aufnehmen von Waffen
    let prompt = null;
    const reviveMate = this.myAlive && !this.ended && this.local && !downed && !drive && !this.local.gliding && !me?.rv ? this.nearestDownedMate() : null;
    if (reviveMate) {
      // Wiederbeleben hat Vorrang vor dem Aufnehmen (gleiche Taste)
      prompt = `[${this.input.binds.label('use')}] Revive: ${reviveMate.name}`;
      hud.setPromptColor('#5ff2a0');
    } else if (this.myAlive && this.local && !this.local.gliding && !drive && !downed && me && this.airdrops?.nearest(this.local)) {
      // Versorgungskiste öffnen (gleiche Taste wie Aufnehmen)
      prompt = `[${this.input.binds.label('use')}] Open supply drop`;
      hud.setPromptColor('#ff8a7a');
    } else if (this.myAlive && this.local && !this.local.gliding && !drive && !downed && me) {
      let best = null;
      let bestD = (PICKUP_RANGE + 0.2) ** 2;
      for (const l of this.loot.values()) {
        if (l.data.t !== 'weapon') continue;
        const dx = l.data.x - this.local.x;
        const dz = l.data.z - this.local.z;
        const d = dx * dx + dz * dz;
        if (d < bestD && reachableLoot(this.world,this.local,l.data)) {
          bestD = d;
          best = l.data;
        }
      }
      if (best) {
        const label = weaponLabel(best.w, best.r);
        const own = me.sl.find((s) => s && WEAPON_IDS[s[0]] === best.w);
        const full = me.sl.every(Boolean);
        const key = `[${this.input.binds.label('use')}] `;
        const swap = me.sl[this.activeSlot >= 1 ? this.activeSlot : 1];
        prompt = own ? (best.r > (own[2] || 0) ? `${label}: upgraded automatically` : `${label}: ammo is picked up automatically`)
          : full ? `${key}Pick up ${label} (swaps ${weaponLabel(WEAPON_IDS[swap[0]], swap[2])})`
            : `${key}Pick up ${label}`;
        hud.setPromptColor(RARITY_COLORS[weaponStats(best.w, best.r).rarity]);
      }
    }
    // Fahrzeug: Einsteigen anbieten bzw. am Steuer Zustand und Tempo zeigen
    const pass = this.myPassengerSeat();
    const near = !drive && !downed && this.myAlive && !this.ended && this.local && !this.local.gliding && !this.riding ? this.nearestVehicle() : null;
    const key = (id) => `[${this.input.binds.label(id)}] `;
    if (near && !prompt) {
      prompt = `${key('vehicle')}Enter: ${vehicleStats(near.type).name}${near.driver ? ' (passenger)' : ''}`;
      hud.setPromptColor('#9fe4ff');
    }
    if (drive) {
      const v = pass ? pass.car : this.vehicles.get(drive.id);
      const T = vehicleStats(v ? v.type : drive.type);
      const kbd = (id) => `<kbd>${escapeKey(this.input.binds.label(id))}</kbd>`;
      const free = v ? v.seats.filter((id) => !id).length : 0;
      hud.setVehicle({
        name: pass ? `${T.name} · passenger` : T.name,
        hp: v ? v.hp / T.hp : 1,
        kmh: Math.round(Math.abs(drive.speed || 0) * 3.6),
        hint: `${free ? `${kbd('seat')} switch seat · ` : ''}${kbd('vehicle')} exit`,
      });
    } else hud.setVehicle(null);
    hud.setGliding(!!(this.myAlive && this.local?.gliding));
    const L = this.local;
    hud.setChuteReady(!!(this.myAlive && L && !drive && !this.riding && !L.passenger && L.vy < -1 && canOpenChute(this.world, L)));
    hud.setGlideTip(this.glideTip());
    hud.setAltimeter(this.altimeter(dt));
    hud.setPrompt(prompt);

    if (!this.myAlive && !this.ended) {
      const s = this.players.get(this.spectateId);
      const teamText = this.mates.has(this.spectateId) ? ' (your team)' : '';
      hud.setSpectate(s && s.alive ? `Spectating ${s.name}${teamText} · click: next player` : 'Spectator mode');
    } else {
      hud.setSpectate(null);
    }

    if (hud.scoreboardVisible) {
      hud.renderScoreboard([...this.players.values()].map((p) => ({ id: p.id, name: p.name, bot: p.bot, alive: p.alive, kills: p.kills, team: p.team, down: !!p.downed })), this.myId, this.teamSize > 1 ? this.myTeam : null);
    }

    const dragonPos = this.dragon && this.dragon.root.visible ? this.dragon.root.position : null;
    // Freie Fahrzeuge in Sichtweite als Punkte auf der Minikarte
    const markers = [];
    for (const v of this.vehicles.values()) {
      if (v.inView && !v.dead && !v.driver) markers.push({ x: v.pos.x, z: v.pos.z, color: v.type === 'car' ? '#5fc8ff' : v.type === 'sport' ? '#ff9f5f' : '#9fe4ff' });
    }
    // Teammitglieder als größere Punkte in ihrer Teamfarbe (am Boden rot)
    for (const id of this.mates) {
      const p = this.players.get(id);
      if (p && p.alive && p.seen) markers.push({ x: p.pos.x, z: p.pos.z, color: p.downed ? '#c4392f' : this.mateColors.get(id), r: 4.5, ring: true });
    }
    if (this.airdrops) markers.push(...this.airdrops.markers());
    this.minimap.draw(selfP && this.myAlive ? { x: selfP.pos.x, z: selfP.pos.z } : null, this.input.yaw, this.zone, markers, dragonPos);
    this.updateHeldMap(dt, selfP, markers, dragonPos);
  }

  // Große Karte in der Hand: Bogen heben/senken und (nur wenn sichtbar) den Inhalt auffrischen
  updateHeldMap(dt, selfP, markers, dragonPos) {
    if (this.mapOpen && (!this.myAlive || this.ended)) this.setMapOpen(false);
    const map = this.heldMap;
    if (!this.mapOpen && map.t <= 0) return;
    map.setFigure(selfP?.model.def || null);
    const me = selfP && this.myAlive ? { x: selfP.pos.x, z: selfP.pos.z } : null;
    const mates = [...this.mates].map((id) => {
      const p = this.players.get(id);
      return p ? { name: p.name, color: this.mateColors.get(id), alive: p.alive, down: !!p.downed, seen: p.seen, x: p.pos.x, z: p.pos.z } : null;
    }).filter(Boolean);
    const guide = me && this.zone ? zoneGuide(this.zone, me, 0, !!this.me?.out).text : '';
    const L = this.local;
    const state = {
      me, yaw: this.input.yaw, zone: this.zone, markers, dragon: dragonPos, route: this.dragonRoute, mates, guide,
      alive: this.aliveCount, total: this.total, teamMode: this.teamSize > 1, teams: this.aliveTeams,
    };
    map.update(dt, this.mapOpen, this.camera.fov, this.baseFov, state, !!L && Math.hypot(L.vx, L.vz) > 1);
  }

  // Nächstes Fahrzeug mit freiem Platz in Einstiegsweite der eigenen Figur (wie auf dem Server:
  // besetzte nur, wenn alle Insassen aus dem eigenen Team sind)
  nearestVehicle() {
    const L = this.local;
    let best = null;
    let bestD = ENTER_RANGE;
    for (const v of this.vehicles.values()) {
      if (!v.inView || v.dead || Math.abs(v.pos.y - L.y) > 1.8) continue;
      const seats = v.seats.length ? v.seats : [v.driver];
      if (seats.length >= vehicleStats(v.type).seats.length && seats.every((id) => id)) continue;
      if (seats.some((id) => id && !this.mates.has(id))) continue;
      const d = vehicleDistance({ type: v.type, x: v.pos.x, z: v.pos.z, h: v.h }, L.x, L.z);
      if (d <= bestD) {
        bestD = d;
        best = v;
      }
    }
    return best;
  }
}
