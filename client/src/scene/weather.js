// Tageszeit und Wetter (shared/conditions.js): Licht, Dunst, Papierhimmel, Wasser und Bergpanorama je Partie,
// dazu Regen um die Kamera und Blitze. Alles Werte und ein einziger Zeichenaufruf für den Regen, damit es auch
// auf schwachen Geräten nichts kostet. Nebel spart sogar: Ferne Teile der Welt werden früher ausgeblendet.
import * as THREE from 'three';
import { sanitizeConditions } from '../../../shared/conditions.js';

const C = (hex) => new THREE.Color(hex);

// Tageszeiten. Faktoren beziehen sich auf den hellen Tag (Grundwerte aus pipeline.js + paper.js).
const TIMES = {
  day: {
    sunDir: [-60, 48, -50], sun: null, sunK: 1, hemi: null, hemiGround: null, hemiK: 1, bounceK: 1,
    fog: null, fogK: 1, skyTop: null, skyBottom: null, cloud: '#ffffff', disc: 1, moon: 0, stars: 0,
    waterLow: [0.95, 0.65, 0.43], waterHigh: [0.19, 0.4, 0.58], glint: [1, 0.71, 0.38],
    mountains: '#f7d8c6', mountainsK: 0.72, outer: null, skyGround: [0.62, 0.78, 0.5],
  },
  morning: {
    sunDir: [72, 26, -38], sun: '#ffd4a6', sunK: 0.82, hemi: '#f4e3dc', hemiGround: '#cdb69c', hemiK: 0.92, bounceK: 0.9,
    fog: '#f1dccd', fogK: 1.2, skyTop: '#84b0de', skyBottom: '#ffdcbc', cloud: '#fff1e6', disc: 1, moon: 0, stars: 0,
    waterLow: [1, 0.76, 0.6], waterHigh: [0.34, 0.5, 0.68], glint: [1, 0.8, 0.56],
    mountains: '#f2cbb9', mountainsK: 0.74, outer: null, skyGround: [0.66, 0.74, 0.52],
  },
  evening: {
    sunDir: [-82, 19, 28], sun: '#ffa267', sunK: 0.86, hemi: '#e6c1d1', hemiGround: '#b49a8e', hemiK: 0.8, bounceK: 0.75,
    fog: '#ecc0a8', fogK: 1.2, skyTop: '#5a69aa', skyBottom: '#ffb27e', cloud: '#ffd2bd', disc: 1, moon: 0, stars: 0,
    waterLow: [1, 0.56, 0.36], waterHigh: [0.3, 0.3, 0.52], glint: [1, 0.56, 0.26],
    mountains: '#d6a2a2', mountainsK: 0.8, outer: '#2c3b42', skyGround: [0.56, 0.6, 0.46],
  },
  // Mondnacht: blau, aber hell genug, dass man Gegner erkennt; leuchtende Laternen, Schilder und Fenster
  night: {
    sunDir: [38, 56, 42], sun: '#aac0ff', sunK: 0.34, hemi: '#8196d2', hemiGround: '#3f4566', hemiK: 0.48, bounceK: 0.4,
    fog: '#1f2a4a', fogK: 0.9, skyTop: '#0a1534', skyBottom: '#273d6c', cloud: '#3b4669', disc: 1, moon: 1, stars: 1,
    waterLow: [0.11, 0.15, 0.27], waterHigh: [0.05, 0.08, 0.19], glint: [0.5, 0.56, 0.72],
    mountains: '#55628c', mountainsK: 0.85, outer: '#141c26', skyGround: [0.12, 0.17, 0.2],
  },
};

// Wetter: verändert die Tageszeit-Werte
const WEATHER = {
  clear: { sunK: 1, hemiK: 1, grey: 0, density: null, densityK: 1, haze: 0, disc: 1, clouds: 1, glintK: 1, mountainsK: 1, rangeK: 1, rain: 0 },
  // Landregen: grauer, dichterer Dunst, Sonne hinter Wolken, gedämpftes Licht
  rain: { sunK: 0.38, hemiK: 0.88, grey: 0.6, density: null, densityK: 2.5, haze: 0.72, disc: 0, clouds: 0.55, glintK: 0.18, mountainsK: 0.35, rangeK: 0.85, rain: 1 },
  // Dichter Nebel: halbe Sicht nach ~80 m, ab ~200 m sieht man fast nichts mehr
  fog: { sunK: 0.55, hemiK: 0.95, grey: 0.55, density: 0.0105, densityK: 1, haze: 1, disc: 0, clouds: 0, glintK: 0.3, mountainsK: 0, rangeK: 0.6, rain: 0 },
};

// Verwüstetes Tokio: warmer Rauchdunst über allem (wie bisher SMOKE_MOOD in paper.js)
const SMOKE = { tint: '#d3c6b6', k: 0.55, densityK: 1.05, sunK: 0.88 };

const _a = new THREE.Color();
const _b = new THREE.Color();
const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

// Farbe in Richtung eines Tons verschieben, Helligkeit bleibt
function tintKeepLum(c, tint, k) {
  _a.copy(tint);
  const l = lum(c);
  _a.multiplyScalar(l / Math.max(1e-4, lum(_a)));
  return c.lerp(_a, k);
}

function greyOut(c, k, lift = 1) {
  const l = lum(c) * lift;
  _b.setRGB(l * 0.96, l, l * 1.05);
  return c.lerp(_b, k);
}

// Grundwerte (heller, klarer Tag) einmalig von den Lichtern ablesen
function baseOf(game) {
  if (!game.atmoBase) {
    const sky = game.paperSky?.material?.uniforms;
    game.atmoBase = {
      fog: game.scene.fog.color.clone(), density: game.scene.fog.density,
      sun: game.sun.color.clone(), sunI: game.sun.intensity,
      hemi: game.hemi.color.clone(), hemiGround: game.hemi.groundColor.clone(), hemiI: game.hemi.intensity,
      bounce: game.bounce?.color.clone(), bounceI: game.bounce?.intensity ?? 0,
      skyTop: sky?.uTop.value.clone(), skyBottom: sky?.uBottom.value.clone(),
    };
  }
  return game.atmoBase;
}

/**
 * Alle Werte für Tageszeit + Wetter (+ Rauch im verwüsteten Tokio) ausrechnen. Rein rechnerisch, damit es
 * sich testen lässt. base: Grundwerte des hellen Tages (siehe baseOf).
 */
export function atmosphere(base, cond, smoky = false) {
  const c = sanitizeConditions(cond);
  const T = TIMES[c.time];
  const W = WEATHER[c.weather];
  const col = (hex, fallback) => (hex ? C(hex) : fallback.clone());
  const out = {
    cond: c,
    sunDir: new THREE.Vector3(...T.sunDir),
    sun: col(T.sun, base.sun), sunI: base.sunI * T.sunK * W.sunK,
    hemi: col(T.hemi, base.hemi), hemiGround: col(T.hemiGround, base.hemiGround), hemiI: base.hemiI * T.hemiK * W.hemiK,
    bounce: base.bounce ? (c.time === 'night' ? C('#6f86c8') : base.bounce.clone()) : null, bounceI: base.bounceI * T.bounceK * W.hemiK,
    fog: col(T.fog, base.fog), density: W.density ?? base.density * T.fogK * W.densityK,
    skyTop: col(T.skyTop, base.skyTop), skyBottom: col(T.skyBottom, base.skyBottom),
    cloud: C(T.cloud), disc: T.disc * W.disc, moon: T.moon, stars: T.stars * W.disc,
    haze: W.haze,
    waterLow: new THREE.Color(...T.waterLow), waterHigh: new THREE.Color(...T.waterHigh), glint: new THREE.Color(...T.glint).multiplyScalar(W.glintK),
    mountains: C(T.mountains), mountainsK: T.mountainsK * W.mountainsK, outer: T.outer ? C(T.outer) : null,
    skyGround: new THREE.Color(...T.skyGround), clouds: W.clouds, rangeK: W.rangeK, rain: W.rain,
  };
  if (c.time === 'night' && c.weather === 'fog') out.density = 0.0085; // nachts etwas lichter, sonst sieht man gar nichts
  if (W.grey > 0) {
    // Wolkendecke: Dunst und Licht grauer, Nachts dunkler
    const lift = c.time === 'night' ? 1 : 1.08;
    greyOut(out.fog, W.grey, lift);
    greyOut(out.skyTop, W.grey, lift);
    greyOut(out.skyBottom, W.grey, lift);
    greyOut(out.hemi, W.grey * 0.6);
    greyOut(out.sun, W.grey * 0.5);
    greyOut(out.waterLow, W.grey);
    greyOut(out.waterHigh, W.grey);
    greyOut(out.mountains, W.grey);
    out.cloud.lerp(_a.setRGB(0.62, 0.65, 0.7).multiplyScalar(c.time === 'night' ? 0.45 : 1), W.grey);
  }
  if (smoky) {
    const tint = C(SMOKE.tint);
    tintKeepLum(out.fog, tint, SMOKE.k);
    tintKeepLum(out.skyTop, tint, SMOKE.k * 0.8);
    tintKeepLum(out.skyBottom, tint, SMOKE.k);
    tintKeepLum(out.sun, C('#ffd9a8'), 0.5);
    out.density *= SMOKE.densityK;
    out.sunI *= SMOKE.sunK;
  }
  // Der Himmels-Shader rechnet mit sRGB-Werten (pow 2.2 am Ende), der Dunst der Szene ist linear
  out.hazeCol = out.fog.clone().convertLinearToSRGB();
  return out;
}

/**
 * Tageszeit und Wetter auf die Szene anwenden (beim Partiestart; im Menü und ohne Angabe: Tag, klar).
 * group: Weltgruppe aus buildWorldMesh (Wasser, Bergpanorama).
 */
export function applyConditions(game, world, group, cond) {
  const base = baseOf(game);
  const A = atmosphere(base, cond, Boolean(world?.ruins));
  game.atmo = A;
  game.scene.fog.color.copy(A.fog);
  game.scene.fog.density = A.density;
  game.sun.color.copy(A.sun);
  game.sun.intensity = A.sunI;
  game.hemi.color.copy(A.hemi);
  game.hemi.groundColor.copy(A.hemiGround);
  game.hemi.intensity = A.hemiI;
  if (game.bounce && A.bounce) {
    game.bounce.color.copy(A.bounce);
    game.bounce.intensity = A.bounceI;
  }
  game.setSunDirection?.(A.sunDir);
  const sky = game.paperSky?.material?.uniforms;
  if (sky) {
    sky.uTop.value.copy(A.skyTop);
    sky.uBottom.value.copy(A.skyBottom);
    sky.uSunDir.value.copy(A.sunDir).normalize();
    sky.uDisc.value = A.disc;
    sky.uMoon.value = A.moon;
    sky.uStars.value = A.stars;
    sky.uCloud.value.copy(A.cloud);
    sky.uHaze.value = A.haze;
    sky.uHazeCol.value.copy(A.hazeCol);
    sky.uGround.value.copy(A.skyGround);
  }
  if (game.paperClouds) {
    game.paperClouds.visible = A.clouds > 0.05;
    const clouds = game.paperClouds.children[0];
    clouds?.material.color.copy(A.cloud);
  }
  const water = group?.userData.water?.material?.uniforms;
  if (water?.uSunDir) {
    water.uSunDir.value.copy(A.sunDir).normalize();
    water.uSkyLow.value.copy(A.waterLow);
    water.uSkyHigh.value.copy(A.waterHigh);
    water.uGlint.value.copy(A.glint);
  }
  const mountains = group?.userData.mountains;
  if (mountains) {
    mountains.material.color.copy(A.mountains);
    mountains.material.opacity = A.mountainsK;
    mountains.visible = A.mountainsK > 0.02;
  }
  const outer = group?.userData.outerGround;
  if (outer) {
    if (!outer.userData.baseColor) outer.userData.baseColor = outer.material.color.clone();
    outer.material.color.copy(A.outer ?? outer.userData.baseColor);
  }
  game.rain?.setAmount(A.rain);
  return A;
}

// ---------- Regen ----------

const RAIN_BOX = 36; // m: Würfel um die Kamera, in dem es regnet
const RAIN_DROPS = 7000; // bei „Viele“ (Partikel-Menge), weniger bei kleineren Stufen

/**
 * Regen als ein einziges Mesh: jeder Tropfen ist ein schmales Rechteck, das der Vertex-Shader aus Zeit und
 * Zufallswert an die richtige Stelle rund um die Kamera legt (kein Rechnen auf der CPU pro Bild).
 */
export class RainView {
  constructor(scene) {
    this.scene = scene;
    this.mesh = null;
    this.amount = 0;
    this.drops = 0;
    this.indoor = 0;
  }

  build(drops) {
    this.dispose();
    this.drops = drops;
    const seed = new Float32Array(drops * 4 * 3);
    const corner = new Float32Array(drops * 4 * 2);
    const index = new Uint32Array(drops * 6);
    let s = 12345;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < drops; i++) {
      const a = rnd(), b = rnd(), c = rnd();
      for (let k = 0; k < 4; k++) {
        const v = i * 4 + k;
        seed.set([a, b, c], v * 3);
        corner.set([k & 1 ? 1 : -1, k & 2 ? 1 : 0], v * 2);
      }
      index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(drops * 4 * 3), 3)); // wird im Shader gesetzt
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
    geo.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        uTime: { value: 0 },
        uBox: { value: RAIN_BOX },
        uSpeed: { value: 15 },
        uWind: { value: new THREE.Vector2(1.6, 0.9) },
        uColor: { value: new THREE.Color(0.78, 0.84, 0.92) },
        uAlpha: { value: 0.32 },
      }]),
      vertexShader: `
        uniform float uTime; uniform float uBox; uniform float uSpeed; uniform vec2 uWind;
        attribute vec3 aSeed; attribute vec2 aCorner;
        varying float vFade; varying float vX;
        #include <fog_pars_vertex>
        void main() {
          float speed = uSpeed * (0.85 + 0.3 * aSeed.x);
          vec3 vel = vec3(uWind.x, -speed, uWind.y);
          vec3 p = aSeed * uBox + vel * uTime;
          // Würfel wandert mit der Kamera: Tropfen immer rund um den Betrachter
          vec3 rel = mod(p - cameraPosition, uBox) - 0.5 * uBox;
          vec3 world = cameraPosition + rel;
          vec3 dir = normalize(vel);
          vec3 toCam = normalize(cameraPosition - world);
          vec3 side = normalize(cross(dir, toCam));
          float len = 0.55 + 0.35 * aSeed.z;
          world += dir * aCorner.y * len + side * aCorner.x * 0.012 * (1.0 + length(rel) * 0.05);
          vX = aCorner.x;
          float d = length(rel);
          // nah an der Kamera und am Rand des Würfels ausblenden (kein Aufblitzen, keine Kante)
          vFade = smoothstep(0.6, 2.5, d) * (1.0 - smoothstep(uBox * 0.32, uBox * 0.5, d));
          vec4 mvPosition = viewMatrix * vec4(world, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: `
        uniform vec3 uColor; uniform float uAlpha;
        varying float vFade; varying float vX;
        #include <fog_pars_fragment>
        void main() {
          float a = uAlpha * vFade * (1.0 - abs(vX));
          if (a < 0.004) discard;
          gl_FragColor = vec4(uColor, a);
          #include <fog_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    this.mesh.name = 'rain';
    this.scene.add(this.mesh);
  }

  // amount: 0 = kein Regen, 1 = Landregen. quality: Partikel-Menge der Grafik-Einstellungen (0,4–1)
  setAmount(amount, quality = this.quality ?? 1) {
    this.amount = amount;
    this.quality = quality;
    const drops = Math.round(RAIN_DROPS * quality);
    if (amount > 0 && (!this.mesh || this.drops !== drops)) this.build(drops);
    if (this.mesh) this.mesh.visible = amount > 0;
  }

  // Farbe passend zum Licht (nachts dunkler), unter Dächern fast unsichtbar
  update(dt, time, light = 1, indoor = false) {
    if (!this.mesh?.visible) return;
    this.indoor = THREE.MathUtils.damp(this.indoor, indoor ? 1 : 0, 4, dt);
    const u = this.mesh.material.uniforms;
    u.uTime.value = time % 1000;
    u.uAlpha.value = 0.32 * this.amount * (1 - 0.85 * this.indoor) * (0.55 + 0.45 * light);
    u.uColor.value.setRGB(0.78, 0.84, 0.92).multiplyScalar(0.35 + 0.65 * light);
  }

  dispose() {
    if (!this.mesh) return;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh = null;
    this.drops = 0;
  }
}

// ---------- Blitze (nur bei Regen) ----------

// Zeitpunkt des nächsten Blitzes und Verlauf eines Blitzes (zwei kurze Zuckungen, dann abklingend)
export function nextLightning(rand = Math.random) {
  return 14 + rand() * 26;
}

export function lightningCurve(t) {
  if (t < 0 || t > 0.9) return 0;
  const a = Math.exp(-t * 18);
  const b = t > 0.16 ? 0.75 * Math.exp(-(t - 0.16) * 9) : 0;
  return Math.min(1, a + b);
}
