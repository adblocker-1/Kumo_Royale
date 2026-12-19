import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { addInterior } from './interiors.js';
// Sichtbare Arena im Anime-Stil, aufgebaut aus der gemeinsamen, deterministischen Weltbeschreibung:
// gemaltes Gelände, flache Teiche, Gras im Wind, weich schattierte Bäume, japanisch anmutende Häuser,
// Himmel mit gezeichneten Wolken und dunstigen Bergen. Gleiche Materialien werden zu wenigen Meshes zusammengefasst.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { plantValley, wildflowers, foothills, landscapeMap, shrineFlags } from './valley.js';
import { toon, canvasTexture } from './toon.js';
import { realisticSurfaces, surfaceMaterial, plainMaterial, bindSurface, SURFACES } from './surfaces.js';
import { WATER_LEVEL } from '../../../shared/constants.js';
import { CITY_TERRAIN_GLSL } from '../../../shared/city.js';
import { buildCityGround, addCityDecor, buildCitySkyline, cityGlowMaterials } from './city.js';
import { buildAmbience, buildFires } from './ambience.js';
import { mulberry32 } from '../../../shared/rng.js';
import { HILL_BASE, HILL_VAR } from '../../../shared/world.js';

// GLSL-Portierung von shared/world.js -> terrainHeight (für Gras und Wasser), je Karte erzeugt
const MAX_HILLS = 24;
function terrainGlsl(world) {
  if (world.map?.kind === 'city') return `uniform vec2 uOff;\n${CITY_TERRAIN_GLSL}`;
  return `
  uniform vec2 uOff;
  uniform vec4 uHills[${MAX_HILLS}];
  uniform float uHillTop[${MAX_HILLS}];
  float terrainH(vec2 p) {
    float X = p.x + uOff.x;
    float Z = p.y + uOff.y;
    float h = sin(X * 0.031) * 1.7 + cos(Z * 0.027) * 1.5 + sin((X + Z) * 0.017) * 2.0 + cos((X - Z) * 0.047) * 0.6;
    float t = clamp((length(p) - 10.0) / 24.0, 0.0, 1.0);
    float v = h * (0.2 + 0.8 * t * t * (3.0 - 2.0 * t));
    float hills = smoothstep(${world.hillStart.toFixed(1)}, ${world.hillFull.toFixed(1)}, length(p))
      * (${HILL_BASE.toFixed(2)} + ${HILL_VAR.toFixed(2)} * sin(X * 0.0105 + 1.3) * cos(Z * 0.0093 - 0.7));
    float edge;
    ${world.districts.map(d => `
      edge = max(abs(p.x - ${d.x.toFixed(1)} )-19.,abs(p.y - ${d.z.toFixed(1)} )-14.);
      v *= smoothstep(0.,22.,edge);
      hills *= smoothstep(0.,80.,edge);
    `).join('\n')}
    ${(world.flats || []).map(f => `
      edge = max(abs(p.x - ${f.x.toFixed(1)}) - ${f.hx.toFixed(1)}, abs(p.y - ${f.z.toFixed(1)}) - ${f.hz.toFixed(1)});
      v *= smoothstep(0., 22., edge);
      hills *= smoothstep(0., 40., edge);
    `).join('\n')}
    v += hills;
    for (int i = 0; i < ${MAX_HILLS}; i++) {
      vec4 k = uHills[i];
      if (k.z <= 0.0) break;
      float d = length(p - k.xy);
      if (d < k.z) v += k.w * smoothstep(k.z, k.z * uHillTop[i], d);
    }
    float f = ${(WATER_LEVEL - 0.05).toFixed(3)};
    if (v < f) v = f - 0.45 * (1.0 - exp((v - f) * 1.5));
    return v;
  }
`;
}

// Kuppen der Welt als Shader-Uniforms (gleiche Formel wie shared/world.js -> terrainHeight)
function hillUniforms(world) {
  const hills = (world.hills || []).slice(0, MAX_HILLS);
  return {
    uHills: { value: Array.from({ length: MAX_HILLS }, (_, i) => hills[i] ? new THREE.Vector4(hills[i].x, hills[i].z, hills[i].r, hills[i].h) : new THREE.Vector4(0, 0, 0, 0)) },
    uHillTop: { value: Array.from({ length: MAX_HILLS }, (_, i) => hills[i]?.top ?? 0) },
  };
}

// Fasst Geometrie je Material zusammen. Mit `tile` zusätzlich nach Kartenkacheln getrennt (Kantenlänge
// in Metern), damit Three.js Kacheln außerhalb des Sichtfelds auslässt; `range` blendet Kacheln jenseits
// dieser Entfernung aus (skaliert mit der Qualitätsstufe, siehe game.js -> animateWorld).
class Batcher {
  constructor({ tile = 0, range = 0 } = {}) {
    this.tile = tile;
    this.range = range;
    this.byMaterial = new Map();
  }

  add(geometry, matrix, material) {
    const mat = typeof material === 'string' ? (realisticSurfaces() ? realColor(material) : toon(material)) : material;
    const g = (geometry.index ? geometry.toNonIndexed() : geometry.clone()).applyMatrix4(matrix);
    const e = matrix.elements;
    const key = this.tile ? Math.floor((e[12] + 2048) / this.tile) * 64 + Math.floor((e[14] + 2048) / this.tile) : 0;
    if (!this.byMaterial.has(mat)) this.byMaterial.set(mat, new Map());
    const tiles = this.byMaterial.get(mat);
    if (!tiles.has(key)) tiles.set(key, []);
    tiles.get(key).push(g);
  }

  build(group, { castShadow = true, receiveShadow = true } = {}) {
    for (const [mat, tiles] of this.byMaterial) {
      for (const list of tiles.values()) {
        const merged = mergeGeometries(list, false);
        list.forEach((g) => g.dispose());
        if (!merged) continue;
        const m = new THREE.Mesh(merged, mat);
        m.castShadow = castShadow;
        m.receiveShadow = receiveShadow;
        if (this.range) {
          merged.computeBoundingSphere();
          m.boundingSphere = merged.boundingSphere;
          m.userData.range = this.range;
        }
        group.add(m);
      }
    }
  }
}

const M = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const E = new THREE.Euler();
const P = new THREE.Vector3();
const S = new THREE.Vector3();

function mat(x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  return M.clone().compose(P.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), S.set(sx, sy, sz));
}

// Einfarbige Bauteile bei realistischen Texturen: Holzfarben bekommen echte Holzmaserung
// (Balken, Rahmen, Pfosten), alles andere ein glattes, weich beleuchtetes Material.
const WOOD_COLORS = new Set(['#4f302a', '#724336', '#c99655', '#812f23', '#6a4636', '#8d6a50', '#5b3a2a', '#7a5236', '#9c6b43', '#9c6b34', '#5a4034']);
function realColor(color) {
  if (WOOD_COLORS.has(color.toLowerCase())) return surfaceMaterial('wood', { tint: color, keepTint: true, scale: 1 });
  return plainMaterial(color);
}

// ---------- Gezeichnete Texturen ----------

const ASSET_BASE = import.meta.env.BASE_URL || '/';
const textureLoader = new THREE.TextureLoader();
const loadedTextures = new Map();

// Lädt eine Bilddatei aus client/public/textures (einmalig, danach aus dem Zwischenspeicher)
function loadTexture(name, setup) {
  if (!loadedTextures.has(name)) {
    const tex = textureLoader.load(`${ASSET_BASE}textures/${name}`);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    setup?.(tex);
    loadedTextures.set(name, tex);
  }
  return loadedTextures.get(name);
}

// Kachelbare, gemalte Textur
function tile(name) {
  return loadTexture(name, (t) => {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  });
}

// Gemalte Textur -> realistische Oberfläche: [Oberfläche, Meter je UV-Einheit, Farbton beibehalten]
const REAL = {
  'roof.jpg': ['roof', 3.4, true],
  'wall.jpg': ['plaster', 3.6, true],
  'stonewall.jpg': ['stonewall', 2.6, true, '#b9b2a4'],
  'rock.jpg': ['rock', 4.2, true],
  'paving.jpg': ['cobble', 4.2, false],
  'crate.jpg': ['wood', 1.4, false],
  'bark.jpg': ['wood', 1.6, true],
};

// Toon-Material mit gemalter Textur; die Farbe tönt die Textur ab. Bei realistischen Texturen
// stattdessen das passende PBR-Material (real überschreibt Oberfläche/Maßstab/Farbton).
function painted(name, color = '#ffffff', opts = {}, real = null) {
  if (realisticSurfaces()) {
    const [id, scale, keepTint, tint = color] = real || REAL[name];
    const { soft, ...rest } = opts;
    return surfaceMaterial(id, { tint: keepTint ? tint : '#ffffff', keepTint, scale, ...rest });
  }
  return toon(color, { map: tile(name), ...opts });
}

let shojiTexture = null;
function getShojiTexture() {
  if (shojiTexture) return shojiTexture;
  shojiTexture = canvasTexture(128, 128, (ctx, w, h) => {
    ctx.fillStyle = '#fff7e2';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#6a4636';
    ctx.lineWidth = 12;
    ctx.strokeRect(0, 0, w, h);
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#8d6a50';
    for (let i = 1; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo((w / 3) * i, 0);
      ctx.lineTo((w / 3) * i, h);
      ctx.stroke();
    }
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(0, (h / 4) * i);
      ctx.lineTo(w, (h / 4) * i);
      ctx.stroke();
    }
  });
  return shojiTexture;
}

function roofMaterial(color) {
  return painted('roof.jpg', color);
}

// ---------- Hauptaufbau ----------

export function buildWorldMesh(world, { grass = 60000, reflections = false, terrainStep = 1.5, ambience = 1, particles = 1 } = {}) {
  const group = new THREE.Group();
  const rand = mulberry32(world.seed ^ 0xabcdef);
  // Gebäude und Hindernisse in 300-m-Kacheln, kleine Details ohne Schattenwurf in 150-m-Kacheln bis 160 m
  const b = new Batcher({ tile: 300 });
  const fine = new Batcher({ tile: 150, range: 160 });
  const shojiMat = toon('#ffdfaa', { map: getShojiTexture(), emissive: '#59341e' });
  const crateMat = realisticSurfaces() ? painted('crate.jpg') : toon('#ffffff', { map: loadTexture('crate.jpg') });
  const stoneMat = painted('stonewall.jpg');
  const animated = [];

  const city = world.map?.kind === 'city';
  // Stadt: gemalter Straßenplan statt Wiese, kein Gras und keine Wildblumen
  if (city) grass = 0;
  const land = city ? null : landscapeMap(world);
  if (city) {
    const ground = buildCityGround(world, terrainStep);
    group.userData.land = ground.userData.map;
    group.add(ground);
  } else {
    group.userData.land = land;
    group.add(buildTerrain(world, land, terrainStep));
    shrineFlags(group, animated, world);
  }
  plantValley(group, world, animated, grass === 0, tile('bark.jpg'));
  if (grass > 0) wildflowers(world,group,land);
  const water = buildWater(world, reflections);
  group.userData.water = water;
  group.add(water);
  animated.push(water.material);
  const outer = buildOuterLand(world);
  group.userData.mountains = outer.userData.mountains; // Tageszeit und Wetter tönen das Bergpanorama (weather.js)
  group.userData.outerGround = outer.userData.ground;
  group.add(outer);
  const boundary = buildBoundary(world);
  group.add(boundary);
  animated.push(boundary.userData.material);
  if (grass > 0) {
    const g = buildGrass(world, grass, land);
    group.add(g);
    animated.push(g.material);
    group.userData.grass = g;
  }

  // Gepflasterter Platz in der Mitte (folgt dem Gelände, gemaltes Pflaster)
  if (!city) {
    const geo = new THREE.RingGeometry(0, 13.5, 80, 16);
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    const base = world.heightAt(0, 0);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      pos.setZ(i, world.heightAt(x, -y) - base);
      uv.setXY(i, x / 4.2, y / 4.2);
    }
    geo.computeVertexNormals();
    const plaza = new THREE.Mesh(geo, painted('paving.jpg', '#aea7aa', { soft: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    plaza.rotation.x = -Math.PI / 2;
    plaza.position.y = base + 0.05;
    plaza.receiveShadow = true;
    group.add(plaza);
    // Randsteine
    const rim = new THREE.Mesh(new THREE.TorusGeometry(13.5, 0.16, 6, 72), toon('#70656a'));
    rim.rotation.x = Math.PI / 2;
    rim.position.y = base + 0.05;
    group.add(rim);
  }

  for (const d of world.decor) {
    switch (d.type) {
      case 'district':
        addInterior(b, fine, d, mat);
        break;
      case 'house':
        addHouse(b, fine, d, shojiMat);
        break;
      case 'crate': {
        const s = d.hx * 2;
        b.add(new THREE.BoxGeometry(s, d.h - 0.35, s), mat(d.x, d.y0 + 0.35 + (d.h - 0.35) / 2, d.z), crateMat);
        break;
      }
      case 'wall': {
        const g = new THREE.BoxGeometry(d.hx * 2, d.h, d.hz * 2);
        scaleUv(g, Math.max(d.hx, d.hz) / 1.3, 0.55);
        b.add(g, mat(d.x, d.y0 + d.h / 2, d.z), stoneMat);
        b.add(new THREE.BoxGeometry(d.hx * 2 + 0.2, 0.16, d.hz * 2 + 0.2), mat(d.x, d.y0 + d.h + 0.02, d.z), '#6e6571');
        break;
      }
      case 'rock':
        addRock(b, d, rand);
        break;
      case 'lantern': {
        b.add(new THREE.CylinderGeometry(0.36, 0.46, 0.3, 8), mat(d.x, d.y0 + 0.45, d.z), '#b7b2c6');
        b.add(new THREE.CylinderGeometry(0.11, 0.14, 0.9, 8), mat(d.x, d.y0 + 1.0, d.z), '#b7b2c6');
        b.add(new THREE.BoxGeometry(0.56, 0.1, 0.56), mat(d.x, d.y0 + 1.42, d.z), '#a49fb6');
        fine.add(new THREE.BoxGeometry(0.4, 0.36, 0.4), mat(d.x, d.y0 + 1.64, d.z), GLOW);
        b.add(new THREE.ConeGeometry(0.52, 0.34, 4), mat(d.x, d.y0 + 2.0, d.z, 0, Math.PI / 4, 0), '#7c768f');
        break;
      }
      case 'gate':
        addGate(b, d);
        break;
      case 'well':
        addWell(b, fine, d, stoneMat);
        break;
      case 'tower':
        addTower(b, fine, d);
        break;
      case 'shrine':
        addShrine(b, fine, d);
        break;
      case 'cart':
        addCart(b, fine, d);
        break;
      case 'stall':
        addStall(b, fine, d);
        break;
      case 'tent':
        addTent(b, d);
        break;
      case 'hay':
        b.add(new THREE.CylinderGeometry(d.r, d.r, d.h - 0.3, 14), mat(d.x, d.y0 + 0.3 + (d.h - 0.3) / 2, d.z), '#e3c068');
        fine.add(new THREE.TorusGeometry(d.r * 0.98, 0.04, 4, 18), mat(d.x, d.y0 + 0.3 + (d.h - 0.3) * 0.65, d.z, Math.PI / 2), '#9c6b34');
        fine.add(new THREE.TorusGeometry(d.r * 0.98, 0.04, 4, 18), mat(d.x, d.y0 + 0.3 + (d.h - 0.3) * 0.3, d.z, Math.PI / 2), '#9c6b34');
        break;
      default:
        if (city) addCityDecor(b, fine, d, { mat, scaleUv, shojiMat, crateMat, stoneMat });
        break;
    }
  }
  b.build(group);
  fine.build(group, { castShadow: false, receiveShadow: false });
  // Belebende Details (Vögel, Blüten, Rauch, Enten …) und pulsierende Leuchtschilder in Tokio
  group.add(buildAmbience(world, animated, ambience));
  if (city) {
    animated.push(...cityGlowMaterials());
    group.add(buildFires(world, animated, particles));
  }
  group.userData.animated = animated;
  group.userData.boundary = boundary;
  return group;
}

const LANTERN = new THREE.MeshBasicMaterial({ color: '#ff5a4d' });
const MARKER = new THREE.MeshBasicMaterial({ color: '#9ff4ff' });
const GLOW = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.1,1.28,0.38) });

function scaleUv(geo, su, sv, swap = false) {
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    const u = swap ? uv.getY(i) : uv.getX(i);
    const v = swap ? uv.getX(i) : uv.getY(i);
    uv.setXY(i, u * su, v * sv);
  }
  return geo;
}

function addHouse(b, fine, d, shojiMat) {
  const wallH = d.h - 1.6;
  const alongX = d.hx >= d.hz;
  const lh = alongX ? d.hx : d.hz; // halbe Länge (Firstrichtung)
  const sh = alongX ? d.hz : d.hx; // halbe Breite
  const wood = '#4f302a';
  const y0 = d.y0;

  // Sockel, Wände, Fachwerk
  b.add(new THREE.BoxGeometry(d.hx * 2 + 0.35, 0.5, d.hz * 2 + 0.35), mat(d.x, y0 + 0.25, d.z), '#b9b2c6');
  const wallMat = painted('wall.jpg', d.wall);
  b.add(scaleUv(new THREE.BoxGeometry(d.hx * 2, wallH, d.hz * 2), Math.max(d.hx, d.hz) / 1.8, wallH / 3.6), mat(d.x, y0 + wallH / 2, d.z), wallMat);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      b.add(new THREE.BoxGeometry(0.26, wallH, 0.26), mat(d.x + sx * d.hx, y0 + wallH / 2, d.z + sz * d.hz), wood);
    }
  }
  for (const yy of [0.62, wallH - 0.12]) {
    fine.add(new THREE.BoxGeometry(d.hx * 2 + 0.08, 0.16, d.hz * 2 + 0.08), mat(d.x, y0 + yy, d.z), wood);
  }

  // Fassaden mit zurückgesetzten Fensterfeldern, Lamellen und Wetterschutz.
  for (const sign of [-1,1]) {
    for (const axis of [0,1]) {
      const half = axis ? d.hz : d.hx;
      const wall = axis ? d.hx : d.hz;
      const trim = (u,h,out,w,t,depth,col) => {
        const x = d.x + (axis ? sign*(wall+out) : u);
        const z = d.z + (axis ? u : sign*(wall+out));
        fine.add(new THREE.BoxGeometry(w,t,depth),mat(x,y0+h,z,0,axis*Math.PI/2),col);
      };
      for (const f of [-0.8,-0.23,0.23,0.8]) trim(f*half,wallH/2,0.035,0.11,wallH,0.12,wood);
      trim(0,wallH-0.64,0.08,half*2,0.14,0.2,wood);
      for (let k=0;k<4;k++) trim(0,0.68+k*0.15,0.028,half*2,0.14,0.055,'#724336');
      for (let i=0;i<13;i++) trim(half*(i/6-1),wallH-0.32,0.3,0.12,0.15,0.76,wood);
    }
  }

  // Satteldach mit Überstand
  const over = 0.8;
  const rise = 1.75;
  const ang = Math.atan2(rise, sh);
  const slabW = (sh + over) / Math.cos(ang);
  const len = lh * 2 + 1.3;
  const roofMat = roofMaterial(d.door === 1 ? '#98544a' : '#435369');
  const ridgeY = y0 + wallH + rise;
  for (const s of [-1, 1]) {
    const cy = ridgeY - Math.tan(ang) * (sh + over) * 0.5 + 0.1;
    const off = s * (sh + over) * 0.5;
    // Ziegelreihen laufen immer vom First zur Traufe
    if (alongX) b.add(scaleUv(new THREE.BoxGeometry(len, 0.18, slabW), len / 3.4, slabW / 3.4), mat(d.x, cy, d.z + off, s * ang, 0, 0), roofMat);
    else b.add(scaleUv(new THREE.BoxGeometry(slabW, 0.18, len), len / 3.4, slabW / 3.4, true), mat(d.x + off, cy, d.z, 0, 0, -s * ang), roofMat);
  }
  for(const s of [-1,1]) {
    const y = y0+wallH-0.18;
    const z = (sh+over)*s;
    const off = alongX ? [d.x,y,d.z+z] : [d.x+z,y,d.z];
    b.add(new THREE.BoxGeometry(len+0.12,0.16,0.24),mat(...off,0,alongX?0:Math.PI/2),wood);
    for(const f of [-1,1]) {
      fine.add(new THREE.BoxGeometry(0.15,0.2,0.27),
        mat(off[0]+(alongX?f*len*0.47:0),y,off[2]+(alongX?0:f*len*0.47),0,alongX?0:Math.PI/2),'#c99655');
    }
  }
  // Firstbalken
  if (alongX) b.add(new THREE.BoxGeometry(len + 0.2, 0.24, 0.34), mat(d.x, ridgeY + 0.16, d.z), '#292c3b');
  else b.add(new THREE.BoxGeometry(0.34, 0.24, len + 0.2), mat(d.x, ridgeY + 0.16, d.z), '#292c3b');
  // Giebeldreiecke
  const tri = new THREE.Shape();
  tri.moveTo(-sh, 0);
  tri.lineTo(sh, 0);
  tri.lineTo(0, rise);
  tri.closePath();
  for (const s of [-1, 1]) {
    const g = new THREE.ExtrudeGeometry(tri, { depth: 0.18, bevelEnabled: false });
    g.translate(0, 0, -0.09);
    scaleUv(g, 1 / 3.6, 1 / 3.6);
    if (alongX) b.add(g, mat(d.x + s * (lh - 0.1), y0 + wallH, d.z, 0, Math.PI / 2, 0), wallMat);
    else b.add(g, mat(d.x, y0 + wallH, d.z + s * (lh - 0.1)), wallMat);
  }

  // Schiebetür (Shoji) und Fenster
  const side = d.door % 4;
  const onX = side < 2;
  const sgn = side % 2 === 0 ? 1 : -1;
  const doorPos = onX ? [d.x + sgn * (d.hx + 0.04), d.z] : [d.x, d.z + sgn * (d.hz + 0.04)];
  const doorGeo = onX ? new THREE.BoxGeometry(0.08, 2.15, 1.7) : new THREE.BoxGeometry(1.7, 2.15, 0.08);
  fine.add(doorGeo, mat(doorPos[0], y0 + 0.5 + 1.08, doorPos[1]), shojiMat);
  for (const [fx, fz, wx] of [[1, 0, true], [-1, 0, true], [0, 1, false], [0, -1, false]]) {
    const isDoorSide = (wx === onX) && (wx ? fx === sgn : fz === sgn);
    const offsets = isDoorSide ? [0.62] : [-0.45, 0.45];
    for (const o of offsets) {
      const along = (wx ? d.hz : d.hx) * o;
      const wxPos = wx ? d.x + fx * (d.hx + 0.04) : d.x + along;
      const wzPos = wx ? d.z + along : d.z + fz * (d.hz + 0.04);
      const g = wx ? new THREE.BoxGeometry(0.08, 1.0, 1.15) : new THREE.BoxGeometry(1.15, 1.0, 0.08);
      const y = y0 + wallH * 0.6;
      fine.add(g, mat(wxPos, y, wzPos), shojiMat);
      // Schattenleiste und kleine, mit Dachziegeln gedeckte Fenstervordächer
      const frame=(height,out,width,t,depth,col) => {
        b.add(new THREE.BoxGeometry(width,t,depth),mat(wxPos+fx*out,y+height,wzPos+fz*out,0,wx?Math.PI/2:0),col);
      };
      frame(-0.54,0.08,1.46,0.095,0.24,wood);
      frame(0.6,0.16,1.68,0.13,0.47,wood);
      frame(0.68,0.17,1.75,0.075,0.51,roofMat);
      for(const f of [-1,1]) {
        fine.add(new THREE.BoxGeometry(0.075,1.12,0.13),
          mat(wxPos+fx*0.05+(wx?0:f*0.59),y,wzPos+fz*0.05+(wx?f*0.59:0),0,wx?Math.PI/2:0),wood);
      }
    }
  }
  // Rote Papierlaterne neben der Tür
  const lx = onX ? doorPos[0] + sgn * 0.25 : doorPos[0] + 1.25;
  const lz = onX ? doorPos[1] + 1.25 : doorPos[1] + sgn * 0.25;
  fine.add(new THREE.SphereGeometry(0.2, 10, 8), mat(lx, y0 + wallH - 0.75, lz, 0, 0, 0, 1, 1.25, 1), LANTERN);
  fine.add(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 8), mat(lx, y0 + wallH - 0.47, lz), '#2c2433');
  fine.add(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 8), mat(lx, y0 + wallH - 1.03, lz), '#2c2433');
}

function addRock(b, d, rand) {
  const g = new THREE.SphereGeometry(1, 9, 7);
  const p = g.attributes.position;
  const jitter = new Map();
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    if (!jitter.has(key)) jitter.set(key, 0.78 + rand() * 0.44);
    const k = jitter.get(key);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k);
  }
  g.computeVertexNormals();
  scaleUv(g, Math.max(1, Math.round(d.r * 1.6)), Math.max(1, Math.round(d.h * 0.5)));
  b.add(g, mat(d.x, d.y0 + d.h * 0.42, d.z, 0, d.rot, 0, d.r * 1.08, d.h * 0.62, d.r * 1.08), painted('rock.jpg', '#f4f1ff', {}, ['rock', 4.2, true, '#a8a296']));

}

function addGate(b, d) {
  const red = painted('bark.jpg','#ff795d',{emissive:'#5c160f'},['wood',1.6,true]);
  const brass = '#da9e45';
  const points = [];
  for(let i=0;i<=24;i++) {
    const t=i/12-1;
    const y=d.y0+4.52+0.74*t*t;
    points.push(new THREE.Vector3(d.x+t*3.35,y,d.z+0.15));
    if(i%3===0 && i>0 && i<24){
      const x=d.x+t*3.35;
      b.add(new THREE.CylinderGeometry(0.018,0.018,0.35,5),mat(x,y-0.16,d.z+0.15),brass);
      b.add(new THREE.SphereGeometry(0.155,12,8),mat(x,y-0.5,d.z+0.15,0,0,0,1,1.36,1),GLOW);
      for(const side of [-1,1]) b.add(new THREE.CylinderGeometry(0.095,0.095,0.055,8),mat(x,y-0.5+side*0.19,d.z+0.15),'#36232a');
      b.add(new THREE.ConeGeometry(0.05,0.22,7),mat(x,y-0.8,d.z+0.15),red);
    }
  }
  b.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points),32,0.057,6),mat(0,0,0),brass);
  for(const sign of [-1,1]){
    for(const y of [0.96,1.14,5.08,5.89,6.51]){
      b.add(new THREE.CylinderGeometry(0.434,0.434,0.095,20),mat(d.x+sign*(3.4-(y-3.4)*0.03),d.y0+y,d.z),brass);
    }
    for(let i=0;i<8;i++){
      const a=i*Math.PI/4;
      b.add(new THREE.SphereGeometry(0.043,7,5),mat(d.x+sign*3.4+0.57*Math.cos(a),d.y0+0.49,d.z+0.57*Math.sin(a)),brass);
    }
    const px=sign*3.39;
    b.add(new THREE.BoxGeometry(1.72,0.076,0.35),mat(sign*4.07,d.y0+4.99,0),brass);
    for(const h of [1.32,4.92]) b.add(new THREE.TorusGeometry(0.42-h*0.011,0.022,5,24),mat(sign*(3.4-(h-3.4)*0.03),d.y0+h,0,Math.PI/2),brass);
    for (const face of [-1,1]) {
      for(let j=-1;j<=1;j++){
        b.add(new THREE.BoxGeometry(0.14,0.14,0.044),mat(px,d.y0+3.06+j*0.23,face*0.38,0,0,Math.PI/4),brass);
      }
    }
    b.add(new THREE.BoxGeometry(1.95,0.105,0.89),mat(d.x+sign*4.68,d.y0+7.61,d.z,0,0,sign*0.2),brass);
  }
  b.add(new THREE.BoxGeometry(7.5,0.085,0.89),mat(d.x,d.y0+7.395,d.z),brass);
  for(const face of [-1,1]){
    b.add(new THREE.TorusGeometry(0.2,0.034,6,20),mat(d.x,d.y0+6.1,d.z+face*0.17),brass);
  }
  const black = '#2c2433';
  for (const sx of [-1, 1]) {
    b.add(new THREE.CylinderGeometry(0.34, 0.42, 6.8, 14), mat(d.x + sx * 3.4, d.y0 + 3.4, d.z, 0, 0, sx * 0.03), red);
    b.add(new THREE.CylinderGeometry(0.56, 0.6, 0.6, 14), mat(d.x + sx * 3.4, d.y0 + 0.3, d.z), black);
    // nach oben geschwungene Enden des oberen Balkens
    b.add(new THREE.BoxGeometry(2.4, 0.42, 0.86), mat(d.x + sx * 4.6, d.y0 + 7.36, d.z, 0, 0, sx * 0.2), black);
    b.add(new THREE.BoxGeometry(2.3, 0.4, 0.66), mat(d.x + sx * 4.5, d.y0 + 6.98, d.z, 0, 0, sx * 0.2), red);
  }
  b.add(new THREE.BoxGeometry(7.4, 0.42, 0.86), mat(d.x, d.y0 + 7.14, d.z), black);
  b.add(new THREE.BoxGeometry(7.3, 0.4, 0.66), mat(d.x, d.y0 + 6.76, d.z), red);
  b.add(new THREE.BoxGeometry(8.4, 0.36, 0.44), mat(d.x, d.y0 + 5.5, d.z), red);
  b.add(new THREE.BoxGeometry(0.6, 0.95, 0.3), mat(d.x, d.y0 + 6.1, d.z), black);
}

// ---------- Wahrzeichen der großen Karte ----------

const WOOD = '#8a5a3c';
const DARK_WOOD = '#5a3a2c';
const SHRINE_RED = '#d9473a';

// Dorfbrunnen: Steinring (Hindernis r = 1 m, 1 m hoch), Wasserspiegel, Holzgestell mit Dach, Eimer
function addWell(b, fine, d, stoneMat) {
  const y = d.y0;
  const ring = new THREE.CylinderGeometry(1.0, 1.08, 1.0, 18, 1, true);
  scaleUv(ring, 3, 0.45);
  b.add(ring, mat(d.x, y + 0.5, d.z), stoneMat);
  b.add(new THREE.TorusGeometry(0.98, 0.12, 6, 24), mat(d.x, y + 1.0, d.z, Math.PI / 2), '#8f8794');
  fine.add(new THREE.CircleGeometry(0.9, 18), mat(d.x, y + 0.72, d.z, -Math.PI / 2), '#2d5f6e');
  const c = Math.cos(d.rot), sn = Math.sin(d.rot);
  for (const side of [-1, 1]) {
    b.add(new THREE.BoxGeometry(0.14, 2.2, 0.14), mat(d.x + c * side * 0.95, y + 1.1, d.z - sn * side * 0.95, 0, d.rot, 0), WOOD);
  }
  b.add(new THREE.CylinderGeometry(0.07, 0.07, 2.1, 6), mat(d.x, y + 1.85, d.z, 0, d.rot, Math.PI / 2), DARK_WOOD);
  // Satteldach: zwei Bretter parallel zum Querbalken, nach außen abfallend (erst kippen, dann drehen)
  for (const side of [-1, 1]) {
    const board = new THREE.BoxGeometry(2.5, 0.08, 0.95).rotateX(side * 0.5);
    b.add(board, mat(d.x + sn * side * 0.42, y + 2.42, d.z + c * side * 0.42, 0, d.rot, 0), '#3f5c86');
  }
  b.add(new THREE.BoxGeometry(2.6, 0.1, 0.12), mat(d.x, y + 2.64, d.z, 0, d.rot, 0), DARK_WOOD);
  fine.add(new THREE.CylinderGeometry(0.008, 0.008, 0.6, 4), mat(d.x, y + 1.52, d.z), '#d9cbb0');
  fine.add(new THREE.CylinderGeometry(0.17, 0.13, 0.26, 8), mat(d.x, y + 1.12, d.z), WOOD);
}

// Wachturm: vier Pfosten, Plattform (zum Landen), Geländer, Spitzdach, Leiter und Laterne
function addTower(b, fine, d) {
  const y = d.y0;
  const top = d.deck + 2.6;
  for (const [px, pz] of [[-1.8, -1.8], [1.8, -1.8], [-1.8, 1.8], [1.8, 1.8]]) {
    b.add(new THREE.CylinderGeometry(0.2, 0.25, top, 7), mat(d.x + px, y + top / 2, d.z + pz), WOOD);
  }
  // Kreuzstreben auf zwei Höhen
  for (const h of [1.6, 4.2]) {
    for (const [ax, az, rot] of [[0, -1.8, 0], [0, 1.8, 0], [-1.8, 0, Math.PI / 2], [1.8, 0, Math.PI / 2]]) {
      b.add(new THREE.BoxGeometry(3.6, 0.14, 0.14), mat(d.x + ax, y + h, d.z + az, 0, rot, 0), DARK_WOOD);
      fine.add(new THREE.BoxGeometry(4.1, 0.09, 0.09), mat(d.x + ax, y + h + 1.2, d.z + az, 0, rot, 0.6), DARK_WOOD);
    }
  }
  // Plattform: Oberkante = Kollisionskante (y0 + deck + 0,3)
  const deck = new THREE.BoxGeometry(4.6, 0.3, 4.6);
  scaleUv(deck, 2, 2);
  b.add(deck, mat(d.x, y + d.deck + 0.15, d.z), painted('bark.jpg', '#c7925f'));
  for (const [ax, az, rot] of [[0, -2.25, 0], [0, 2.25, 0], [-2.25, 0, Math.PI / 2], [2.25, 0, Math.PI / 2]]) {
    b.add(new THREE.BoxGeometry(4.6, 0.1, 0.1), mat(d.x + ax, y + d.deck + 1.25, d.z + az, 0, rot, 0), WOOD);
    for (const t of [-1.5, -0.5, 0.5, 1.5]) {
      const ox = rot ? 0 : t, oz = rot ? t : 0;
      fine.add(new THREE.BoxGeometry(0.07, 0.95, 0.07), mat(d.x + ax + ox, y + d.deck + 0.78, d.z + az + oz), WOOD);
    }
  }
  // Spitzdach mit überstehender Traufe
  b.add(new THREE.ConeGeometry(3.6, 1.9, 4, 1), mat(d.x, y + top + 0.9, d.z, 0, Math.PI / 4 + d.rot, 0), roofMaterial('#3f5c86'));
  b.add(new THREE.BoxGeometry(4.9, 0.12, 4.9), mat(d.x, y + top, d.z, 0, d.rot, 0), DARK_WOOD);
  fine.add(new THREE.SphereGeometry(0.2, 8, 6), mat(d.x, y + top + 1.95, d.z), '#e3b04b');
  // Leiter an der Seite
  const lx = Math.cos(d.rot) * 2.35, lz = Math.sin(d.rot) * 2.35;
  for (const side of [-0.35, 0.35]) {
    b.add(new THREE.BoxGeometry(0.08, d.deck + 1, 0.08), mat(d.x + lx - Math.sin(d.rot) * side, y + (d.deck + 1) / 2, d.z + lz + Math.cos(d.rot) * side), WOOD);
  }
  for (let h = 0.4; h < d.deck; h += 0.45) {
    fine.add(new THREE.BoxGeometry(0.06, 0.06, 0.74), mat(d.x + lx, y + h, d.z + lz, 0, d.rot, 0), WOOD);
  }
  // Laterne unter dem Dach als Orientierungspunkt
  fine.add(new THREE.BoxGeometry(0.34, 0.42, 0.34), mat(d.x, y + top - 0.45, d.z), GLOW);
  fine.add(new THREE.CylinderGeometry(0.01, 0.01, 0.4, 4), mat(d.x, y + top - 0.12, d.z), DARK_WOOD);
}

// Wegschrein: Steinsockel, kleines Holzhaus mit rotem Rahmen, Dach, Glocke und Opferkasten
function addShrine(b, fine, d) {
  const y = d.y0;
  const alongX = d.facing === 1;
  const rot = alongX ? 0 : -Math.PI / 2; // Front zeigt nach +Z bzw. +X (dort liegt die Beute)
  const fx = alongX ? 0 : 1, fz = alongX ? 1 : 0;
  const w = 1.6, dep = 1.2;
  b.add(new THREE.BoxGeometry(w + 0.2, 0.45, dep + 0.2), mat(d.x, y + 0.22, d.z, 0, rot, 0), '#9b95a1');
  b.add(new THREE.BoxGeometry(w - 0.3, 0.8, dep - 0.35), mat(d.x, y + 0.85, d.z, 0, rot, 0), DARK_WOOD);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const lx = sx * (w / 2 - 0.12), lz = sz * (dep / 2 - 0.12);
      const px = alongX ? lx : lz, pz = alongX ? lz : -lx;
      b.add(new THREE.BoxGeometry(0.1, 0.95, 0.1), mat(d.x + px, y + 0.92, d.z + pz), SHRINE_RED);
    }
  }
  for (const side of [-1, 1]) {
    const ox = alongX ? 0 : side * 0.36, oz = alongX ? side * 0.36 : 0;
    b.add(new THREE.BoxGeometry(alongX ? 2.1 : 0.85, 0.08, alongX ? 0.85 : 2.1), mat(d.x + ox, y + 1.58, d.z + oz, alongX ? side * 0.55 : 0, 0, alongX ? 0 : -side * 0.55), roofMaterial('#2d3c5c'));
  }
  b.add(new THREE.BoxGeometry(alongX ? 2.2 : 0.12, 0.1, alongX ? 0.12 : 2.2), mat(d.x, y + 1.78, d.z), DARK_WOOD);
  // Front: weißes Papier, Strohseil, Glocke, Opferkasten
  fine.add(new THREE.PlaneGeometry(0.9, 0.55), mat(d.x + fx * 0.44, y + 0.9, d.z + fz * 0.44, 0, alongX ? 0 : Math.PI / 2, 0), '#f4ead4');
  fine.add(new THREE.CylinderGeometry(0.05, 0.05, 1.3, 6), mat(d.x + fx * 0.58, y + 1.36, d.z + fz * 0.58, alongX ? 0 : Math.PI / 2, 0, alongX ? Math.PI / 2 : 0), '#e2c27a');
  fine.add(new THREE.SphereGeometry(0.09, 8, 6), mat(d.x + fx * 0.62, y + 1.18, d.z + fz * 0.62), '#e3b04b');
  fine.add(new THREE.BoxGeometry(alongX ? 0.7 : 0.4, 0.32, alongX ? 0.4 : 0.7), mat(d.x + fx * 0.98, y + 0.16, d.z + fz * 0.98), WOOD);
}

// Heukarren: Ladefläche, zwei Räder, Heuhaufen und Deichsel
function addCart(b, fine, d) {
  const y = d.y0;
  const alongX = d.hx > d.hz;
  const rot = alongX ? 0 : Math.PI / 2;
  const L = 2.2, W = 1.3;
  b.add(new THREE.BoxGeometry(L, 0.16, W), mat(d.x, y + 0.62, d.z, 0, rot, 0), WOOD);
  for (const side of [-1, 1]) {
    const ox = alongX ? 0 : side * (W / 2), oz = alongX ? side * (W / 2) : 0;
    b.add(new THREE.BoxGeometry(alongX ? L : 0.08, 0.38, alongX ? 0.08 : L), mat(d.x + ox, y + 0.88, d.z + oz), DARK_WOOD);
    // Räder
    const wx = alongX ? 0 : side * (W / 2 + 0.1), wz = alongX ? side * (W / 2 + 0.1) : 0;
    b.add(new THREE.CylinderGeometry(0.55, 0.55, 0.1, 12), mat(d.x + wx, y + 0.55, d.z + wz, alongX ? Math.PI / 2 : 0, 0, alongX ? 0 : Math.PI / 2), DARK_WOOD);
    fine.add(new THREE.CylinderGeometry(0.12, 0.12, 0.16, 8), mat(d.x + wx * 1.06, y + 0.55, d.z + wz * 1.06, alongX ? Math.PI / 2 : 0, 0, alongX ? 0 : Math.PI / 2), '#3a2a24');
    // Deichsel
    const sx = alongX ? 1.75 : side * 0.4, sz = alongX ? side * 0.4 : 1.75;
    fine.add(new THREE.BoxGeometry(alongX ? 1.4 : 0.07, 0.07, alongX ? 0.07 : 1.4), mat(d.x + sx, y + 0.38, d.z + sz, alongX ? 0 : 0.28, 0, alongX ? -0.28 : 0), WOOD);
  }
  b.add(new THREE.SphereGeometry(1, 10, 7), mat(d.x, y + 1.0, d.z, 0, rot, 0, 1.0, 0.42, 0.58), toon('#e0bb5c'));
  fine.add(new THREE.SphereGeometry(1, 8, 6), mat(d.x + (alongX ? 0.35 : 0), y + 1.28, d.z + (alongX ? 0 : 0.35), 0, rot, 0, 0.55, 0.22, 0.38), '#efcf72');
}

// Marktstand: Theke (Kollision), vier Pfosten und ein gestreiftes Sonnendach
function addStall(b, fine, d) {
  const y = d.y0 + 0.35;
  b.add(new THREE.BoxGeometry(d.hx * 2, d.h - 0.35, d.hz * 2), mat(d.x, y + (d.h - 0.35) / 2, d.z), WOOD);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    fine.add(new THREE.BoxGeometry(0.1, 2.5, 0.1), mat(d.x + sx * (d.hx - 0.08), y + 1.25, d.z + sz * (d.hz + 0.6)), DARK_WOOD);
  }
  // Dach als Streifen in zwei Farben, zur Gasse hin geneigt
  const stripes = 5;
  const along = d.hx > d.hz;
  for (let i = 0; i < stripes; i++) {
    const t = (i + 0.5) / stripes - 0.5;
    const w = (along ? d.hx : d.hz) * 2 / stripes;
    const color = i % 2 ? '#fff6e8' : d.color;
    const ox = along ? t * d.hx * 2 : 0, oz = along ? 0 : t * d.hz * 2;
    b.add(new THREE.BoxGeometry(along ? w : d.hx * 2 + 1.4, 0.06, along ? d.hz * 2 + 1.4 : w),
      mat(d.x + ox, y + 2.5, d.z + oz, along ? 0.18 * (d.facing || 1) : 0, 0, along ? 0 : -0.18 * (d.facing || 1)), color);
  }
  fine.add(new THREE.BoxGeometry(0.5, 0.3, 0.4), mat(d.x - d.hx * 0.4, y + d.h - 0.2, d.z), '#e8623d');
  fine.add(new THREE.SphereGeometry(0.18, 8, 6), mat(d.x + d.hx * 0.3, y + d.h - 0.18, d.z), '#f2c14e');
}

// Zelt: Satteldach aus Stoff über der Kollisionsbox
function addTent(b, d) {
  const along = d.hx > d.hz;
  const L = (along ? d.hx : d.hz) * 2, W = (along ? d.hz : d.hx) * 2;
  const geo = new THREE.CylinderGeometry(W * 0.62, W * 0.62, L, 3, 1);
  b.add(geo, mat(d.x, d.y0 + 0.35 + W * 0.3, d.z, along ? 0 : Math.PI / 2, 0, along ? Math.PI / 2 : 0, 1, 1, 1), d.color);
}

// ---------- Gelände ----------

const GRASS_TILE = 9; // Kantenlänge einer Texturkachel in Metern
// Realistisches Gelände: Gras, Erdweg, Kopfsteinpflaster und Ufersand als fotografierte Texturen mit
// Normal-Maps, gemischt nach derselben Wegekarte wie der gemalte Boden. Gras in zwei Größen gegen
// sichtbare Wiederholung.
function getRealTerrainMaterial(land, span) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: SURFACES.grass.rough, metalness: 0 });
  material.userData.transient = true;
  const uniforms = {
    uLand: { value: land },
    uDirt: { value: null }, uDirtN: { value: null },
    uCobble: { value: null }, uCobbleN: { value: null },
    uSand: { value: null }, uSandN: { value: null },
  };
  bindSurface('grass', 'color', (t) => { material.map = t; });
  bindSurface('grass', 'normal', (t) => { material.normalMap = t; });
  for (const [id, u] of [['dirt', 'uDirt'], ['cobble', 'uCobble'], ['sand', 'uSand']]) {
    bindSurface(id, 'color', (t) => { uniforms[u].value = t; });
    bindSurface(id, 'normal', (t) => { uniforms[`${u}N`].value = t; });
  }
  const k = (v) => (GRASS_TILE / v).toFixed(5);
  const S = SURFACES;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aSand;\nvarying float vSand;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSand = aSand;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float vSand;
        uniform sampler2D uLand, uDirt, uDirtN, uCobble, uCobbleN, uSand, uSandN;
        vec3 nrm(sampler2D t, vec2 uv) { return texture2D(t, uv).xyz * 2.0 - 1.0; }`)
      .replace('#include <map_fragment>', `
        vec3 tN = vec3(0.0, 0.0, 1.0);
        #ifdef USE_MAP
          vec2 uvG = vMapUv * ${k(S.grass.size)};
          vec2 uvG2 = vMapUv * ${k(S.grass.size * 3.7)} + vec2(0.37, 0.11);
          vec2 uvD = vMapUv * ${k(S.dirt.size)};
          vec2 uvC = vMapUv * ${k(S.cobble.size)};
          vec2 uvS = vMapUv * ${k(S.sand.size)};
          vec3 grassNear = texture2D(map, uvG).rgb;
          vec3 grassFar = texture2D(map, uvG2).rgb;
          vec2 luv = vMapUv * ${(GRASS_TILE / span).toFixed(7)} + 0.5;
          vec2 land = texture2D(uLand, luv + (grassFar.rg - 0.3) * 0.0016).rg;
          // große, ruhige Farbwechsel (trockener/satter) gegen Kachelmuster
          float macro = sin(vMapUv.x * 0.82 + sin(vMapUv.y * 1.6)) * cos(vMapUv.y * 0.69);
          vec3 grass = mix(grassNear, grassFar, 0.4) * vec3(0.95, 1.2, 0.85) * mix(vec3(0.9, 1.0, 0.85), vec3(1.15, 1.1, 0.9), 0.5 + 0.5 * macro);
          vec3 dirt = texture2D(uDirt, uvD).rgb;
          vec3 stones = texture2D(uCobble, uvC).rgb;
          float grain = dot(grassNear, vec3(0.26, 0.6, 0.14));
          float wear = smoothstep(0.42, 0.78, land.g + grassFar.g * 0.49 - grassNear.g * 0.38);
          float onPath = smoothstep(0.16, 0.83, land.g + grain * 0.16);
          vec3 path = mix(dirt, stones, wear);
          vec3 sand = texture2D(uSand, uvS).rgb;
          diffuseColor.rgb = mix(mix(grass, path, onPath), sand, vSand) * mix(1.0, land.r, 0.8);
          vec3 nG = normalize(mix(nrm(normalMap, uvG), nrm(normalMap, uvG2), 0.3));
          vec3 nP = mix(nrm(uDirtN, uvD), nrm(uCobbleN, uvC), wear);
          tN = mix(mix(nG, nP, onPath), nrm(uSandN, uvS), vSand);
        #endif`)
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= mix(vec3(1.0), vColor.rgb, 0.55 * (1.0 - vSand));')
      .replace('vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;', 'vec3 mapN = tN;');
  };
  material.normalScale.set(S.grass.normal, S.grass.normal);
  material.customProgramCacheKey = () => `terrain-real-${span}`;
  return material;
}

function getTerrainMaterial(land, span) {
  if (realisticSurfaces()) return getRealTerrainMaterial(land, span);
  const map = tile('grass.jpg');
  const terrainMaterial = new THREE.MeshLambertMaterial({ map, vertexColors: true });
  terrainMaterial.userData.transient = true;
  terrainMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uLand = { value: land };
    shader.uniforms.uPaving = { value: tile('paving.jpg') };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aSand;\nvarying float vSand;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSand = aSand;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vSand;')
      .replace('#include <map_pars_fragment>', '#include <map_pars_fragment>\nuniform sampler2D uLand; uniform sampler2D uPaving;')
      .replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec3 grassNear = texture2D(map, vMapUv).rgb;
          vec3 grassFar = texture2D(map, vMapUv * 0.31 + vec2(0.37, 0.11)).rgb;
          vec2 uv = vMapUv * ${(GRASS_TILE/span).toFixed(7)} + 0.5;
          vec2 land = texture2D(uLand,uv+(grassFar.rg-0.3)*0.0016).rg;
          float grain = dot(mix(grassNear,grassFar,0.36),vec3(0.26,0.6,0.14));
          float noise = sin(vMapUv.x*0.82+sin(vMapUv.y*1.6))*cos(vMapUv.y*0.69);
          vec3 meadow = mix(vec3(0.045,0.156,0.107),vec3(0.3,0.38,0.102),0.48+0.39*noise);
          vec3 stones = texture2D(uPaving, vMapUv*1.78).rgb;
          float wear = smoothstep(0.42,0.78,land.g + grassFar.g*0.49 - grassNear.g*0.38);
          vec3 path = mix(vec3(0.38,0.255,0.147), stones*vec3(1.05,0.98,0.94),wear);
          diffuseColor.rgb = mix(meadow,path,smoothstep(0.16,0.83,land.g+grain*0.16)) * (0.46+grain*1.12) * land.r;
        #endif`)
      .replace('#include <color_fragment>', 'diffuseColor.rgb = mix(diffuseColor.rgb * vColor.rgb, vColor.rgb, vSand);');
  };
  terrainMaterial.customProgramCacheKey = () => `terrain-grass-${span}`;
  return terrainMaterial;
}

// step: Abstand der Geländepunkte in Metern (Qualitätsstufe). Das Gelände besteht aus 6 x 6 Kacheln,
// damit Three.js Kacheln außerhalb des Sichtfelds (Kamera und Schatten) auslässt. Die Normalen werden
// aus der Höhenfunktion berechnet, so passen die Kanten benachbarter Kacheln nahtlos zusammen.
const TERRAIN_TILES = 6;
function buildTerrain(world, land, step = 1.5) {
  const H = world.half;
  const size = H * 2 + 24;
  const tileSize = size / TERRAIN_TILES;
  const seg = Math.max(8, Math.ceil(tileSize / step));
  const material = getTerrainMaterial(land, size);
  const group = new THREE.Group();
  // Farbstiche über der Textur: große, gemalte Flecken (heller/gelblicher bzw. dunkler/kühler)
  const tints = [new THREE.Color(1, 1, 1), new THREE.Color(1.1, 1.08, 0.9), new THREE.Color(0.84, 0.92, 0.9), new THREE.Color(1.14, 1.12, 0.84)];
  const sand = new THREE.Color('#b99b78');
  const wet = new THREE.Color('#716d5a');
  const c = new THREE.Color();
  const n = new THREE.Vector3();
  const e = Math.min(0.5, step * 0.5);
  for (let tx = 0; tx < TERRAIN_TILES; tx++) {
    for (let tz = 0; tz < TERRAIN_TILES; tz++) {
      const cx = -size / 2 + (tx + 0.5) * tileSize;
      const cz = -size / 2 + (tz + 0.5) * tileSize;
      const geo = new THREE.PlaneGeometry(tileSize, tileSize, seg, seg);
      geo.rotateX(-Math.PI / 2);
      geo.translate(cx, 0, cz);
      const pos = geo.attributes.position;
      const uv = geo.attributes.uv;
      const normal = geo.attributes.normal;
      const colors = new Float32Array(pos.count * 3);
      const sandAmount = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const y = world.heightAt(x, z);
        pos.setY(i, y);
        uv.setXY(i, x / GRASS_TILE, z / GRASS_TILE);
        n.set(world.heightAt(x - e, z) - world.heightAt(x + e, z), 2 * e, world.heightAt(x, z - e) - world.heightAt(x, z + e)).normalize();
        normal.setXYZ(i, n.x, n.y, n.z);
        const n1 = Math.sin(x * 0.045 + world.ox) * Math.cos(z * 0.052 + world.oz);
        const n2 = Math.sin((x + z) * 0.11 + world.oz * 0.7) * Math.cos((x - z) * 0.09);
        c.copy(tints[n1 > 0.35 ? 1 : n1 < -0.4 ? 2 : 0]);
        if (n2 > 0.6) c.lerp(tints[3], 0.6);
        if (Math.abs(x) > H || Math.abs(z) > H) c.multiplyScalar(0.86);
        const s = Math.min(1, Math.max(0, (WATER_LEVEL + 0.45 - y) / 0.35));
        if (s > 0) {
          c.lerp(sand, s);
          if (y < WATER_LEVEL - 0.05) c.lerp(wet, 0.7);
        }
        sandAmount[i] = s;
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.setAttribute('aSand', new THREE.BufferAttribute(sandAmount, 1));
      geo.computeBoundingSphere();
      geo.computeBoundingBox();
      const m = new THREE.Mesh(geo, material);
      m.receiveShadow = true;
      group.add(m);
    }
  }
  return group;
}

function buildWater(world, reflections) {
  const size = world.half * 2 + 24;
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      { tDiffuse: { value: null }, textureMatrix: { value: new THREE.Matrix4() },
        wake: { value: Array.from({length:6},()=>new THREE.Vector4(0,0,-10,0)) },
        mirror: { value: 0 }, uTime: { value: 0 }, uOff: { value: new THREE.Vector2(world.ox, world.oz) }, ...hillUniforms(world),
        // Himmel im Wasser und Sonnenglanz, je nach Tageszeit und Wetter (weather.js -> applyConditions)
        uSunDir: { value: new THREE.Vector3(-60, 48, -50).normalize() }, uSkyLow: { value: new THREE.Color(0.95, 0.65, 0.43) },
        uSkyHigh: { value: new THREE.Color(0.19, 0.4, 0.58) }, uGlint: { value: new THREE.Color(1, 0.71, 0.38) } },
    ]),
    vertexShader: `
      varying vec4 projected;
      varying vec2 vWorld;
      uniform mat4 textureMatrix;
      #include <fog_pars_vertex>
      void main() {
        projected = textureMatrix * vec4(position,1.);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xz;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform float uTime;
      varying vec4 projected;
      varying vec2 vWorld;
      uniform sampler2D tDiffuse;
      uniform float mirror;
      uniform vec4 wake[6];
      uniform vec3 uSunDir; uniform vec3 uSkyLow; uniform vec3 uSkyHigh; uniform vec3 uGlint;
      ${terrainGlsl(world)}
      #include <fog_pars_fragment>
      void main() {
        float depth = ${WATER_LEVEL.toFixed(2)} - terrainH(vWorld);
        if (depth < 0.0) discard;
        vec2 p = vWorld + 0.63 * sin(vWorld.yx * 0.71 + sin(vWorld*0.37)) + 0.17 * cos(vWorld * 4.2 + uTime*0.42);
        vec2 swell = vec2(sin(dot(p,vec2(1.7,2.1))+uTime*1.2), cos(dot(p,vec2(-2.2,0.8))-uTime));
        vec2 ripples = sin(p.yx*10.0 + 2.4*swell + uTime*1.7);
        float foam = 0.;
        if(distance(cameraPosition.xz,vWorld)<35.){
          for(int i=0;i<6;i++) {
            float age = uTime-wake[i].z;
            if(age<0. || age>1.3) continue;
            vec2 radial = vWorld-wake[i].xy;
            float radius = length(radial);
            float ring = radius-0.18-age*1.5;
            float strength = wake[i].w * (1.-age/1.3) * exp(-ring*ring*42.);
            swell += radial/max(radius,0.01)*strength*cos(ring*36.)*2.;
            foam += strength*smoothstep(0.38,1.,cos(ring*44.));
          }
        }
        vec3 normal = normalize(vec3(0.036*swell.x+0.016*ripples.x,1.,0.048*swell.y+0.015*ripples.y));
        vec3 V = normalize(cameraPosition-vec3(p.x,${WATER_LEVEL.toFixed(2)},p.y));
        vec3 R = reflect(-V,normal);
        float fresnel = pow(1.-clamp(dot(normal,V),0.,1.),3.);
        vec3 bed = mix(vec3(0.13,0.27,0.22),vec3(0.016,0.147,0.16),smoothstep(0.,0.39,depth));
        vec3 sky = mix(uSkyLow,uSkyHigh,smoothstep(0.,0.58,R.y));
        if (mirror > 0. && projected.w > 0.) {
          vec2 uv = projected.xy / projected.w;
          vec2 drift = 0.19*normal.xz;
          vec3 reflection = texture2D(tDiffuse, clamp(uv+drift,0.002,0.998)).rgb;
          sky = mix(sky, reflection, mirror*0.94);
        }
        float sun = max(dot(R,uSunDir),0.);
        vec3 col = mix(bed,sky,0.21+0.68*fresnel)+uGlint*(pow(sun,450.)*1.85+pow(sun,18.)*0.45);
        col += vec3(0.55,0.77,0.83)*foam;
        float bank = 1.-smoothstep(0.012,0.047,depth+0.013*swell.x);
        col += vec3(0.33,0.49,0.47)*bank*(0.6+0.4*ripples.x);
        col += uGlint*vec3(1.7,1.8,1.84)*smoothstep(0.96,1.,ripples.y)*pow(sun,60.);
        gl_FragColor = vec4(col,0.48+0.49*smoothstep(0.,0.22,depth));
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const plane = new THREE.PlaneGeometry(size, size);
  let m;
  if (reflections) {
    // Die Spiegelkamera rendert nur am Ufer. Im Flug und fern vom Wasser
    // genügt das analytische Himmelsmodell, auch auf niedrigeren Stufen.
    m = new Reflector(plane, { textureWidth:512, textureHeight:288, multisample:0 });
    const { textureMatrix, tDiffuse } = m.material.uniforms;
    m.material.dispose();
    m.material = material;
    Object.assign(material.uniforms,{ textureMatrix, tDiffuse });
    const reflect = m.onBeforeRender;
    m.onBeforeRender = function(renderer, scene, camera) {
      const {x,y,z} = camera.position;
      let distance = 28;
      if (y > WATER_LEVEL && y < WATER_LEVEL+17) {
        // Weltfestes Raster verhindert Sprünge beim Überqueren der Uferlinie.
        const cx = Math.round(x/6)*6, cz = Math.round(z/6)*6;
        for(let i=-5;i<=5;i++) for(let j=-5;j<=5;j++) {
          const u = cx+6*i, v = cz+6*j;
          const d = Math.hypot(u-x,v-z);
          if(d < distance && world.heightAt(u,v)<WATER_LEVEL) distance=d;
        }
      }
      material.uniforms.mirror.value = (1-THREE.MathUtils.smoothstep(distance,12,28))
        * (1-THREE.MathUtils.smoothstep(y-WATER_LEVEL,9,17));
      if(material.uniforms.mirror.value>0) reflect.call(this,renderer,scene,camera);
    };
  } else m = new THREE.Mesh(plane, material);
  let index=0;
  m.userData.step=(x,z,t,force)=>{
    const waves=material.uniforms.wake.value;
    waves[index].set(x,z,t,force);
    index=(index+1)%waves.length;
  };
  m.rotation.x = -Math.PI / 2;
  m.position.y = WATER_LEVEL;
  m.renderOrder = 2;
  return m;
}

// ---------- Gras (Instanzen, folgen der Kamera, wiegen im Wind) ----------

function buildGrass(world, count, land) {
  const AREA = 72;
  const blade = new THREE.BufferGeometry();
  const w = 0.019;
  blade.setAttribute('position', new THREE.Float32BufferAttribute([
    -w, 0, 0, w, 0, 0, -w * 0.62, 0.5, 0, w * 0.62, 0.5, 0, 0, 1, 0,
  ], 3));
  blade.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = blade.index;
  geo.setAttribute('position', blade.attributes.position);
  const rand = mulberry32(world.seed ^ 0x77aa);
  const off = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    off[i * 4] = (rand() - 0.5) * AREA;
    off[i * 4 + 1] = (rand() - 0.5) * AREA;
    off[i * 4 + 2] = rand();
    off[i * 4 + 3] = rand();
  }
  geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(off, 4));
  geo.instanceCount = count;

  // Maske: kein Gras in Gebäuden, auf dem Platz und außerhalb der Arena
  const N = 1024;
  const H = world.half;
  const size = H * 2;
  const mask = canvasTexture(N, N, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, N, N);
    ctx.fillStyle = '#fff';
    const s = N / (size + 16);
    const tx = (v) => (v + size / 2 + 8) * s;
    ctx.fillRect(tx(-H), tx(-H), size * s, size * s);
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(tx(0), tx(0), 14 * s, 0, Math.PI * 2);
    ctx.fill();
    for (const d of world.districts) ctx.fillRect(tx(d.x-17),tx(d.z-12),34*s,24*s);
    for (const c of world.colliders) {
      if (c.t === 'b') {
        if (c.hx < 0.6 && c.hz < 0.6) continue;
        ctx.fillRect(tx(c.x - c.hx - 0.2), tx(c.z - c.hz - 0.2), (c.hx * 2 + 0.4) * s, (c.hz * 2 + 0.4) * s);
      } else if (c.r > 0.9) {
        ctx.beginPath();
        ctx.arc(tx(c.x), tx(c.z), c.r * s, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });
  mask.colorSpace = THREE.NoColorSpace;
  mask.flipY = false;

  const material = new THREE.ShaderMaterial({
    lights: true,
    side: THREE.DoubleSide,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.lights, THREE.UniformsLib.fog,
      {
        uTime: { value: 0 },
        uCam: { value: new THREE.Vector3() },
        uOff: { value: new THREE.Vector2(world.ox, world.oz) },
        ...hillUniforms(world),
        uArea: { value: AREA },
        uMaskSize: { value: size + 16 },
      },
    ]),
    vertexShader: `
      #include <common>
      #include <shadowmap_pars_vertex>
      attribute vec4 aOffset;
      uniform float uTime;
      uniform vec3 uCam;
      uniform float uArea;
      uniform float uMaskSize;
      uniform sampler2D uMask;
      uniform sampler2D uLand;
      varying vec3 vColor;
      ${terrainGlsl(world)}
      #include <fog_pars_vertex>
      void main() {
        // Halme "wandern" mit der Kamera: Position wird in ein Kachelraster um die Kamera gefaltet
        vec2 p = aOffset.xy + floor((uCam.xz - aOffset.xy) / uArea + 0.5) * uArea;
        float h = terrainH(p);
        float dist = length(p - uCam.xz);
        float fade = 1.0 - smoothstep(uArea * 0.36, uArea * 0.48, dist);
        fade *= smoothstep(0.6, 2.2, distance(vec3(p.x, h, p.y), uCam)); // direkt vor der Kamera keine Riesenhalme
        float allowed = texture2D(uMask, p / uMaskSize + 0.5).r;
        vec2 ground = texture2D(uLand,p / ${(H*2+24).toFixed(1)} + 0.5).rg;
        allowed *= 1.0-smoothstep(0.1,0.6,ground.g);
        allowed *= step(${(WATER_LEVEL + 0.12).toFixed(2)}, h);
        // Halme stehen in Büscheln: Höhe hängt von einem groben Muster ab
        float clump = 0.55 + 0.45 * sin(p.x * 1.7 + sin(p.y * 1.3) * 2.0) * sin(p.y * 1.9 + aOffset.w * 3.0);
        float height = (0.10 + aOffset.z * 0.32 * clump + 0.085 * clump) * fade * step(0.5, allowed);
        float a = aOffset.w * 6.2831;
        vec3 pos = position;
        pos.y *= height;
        float wind = sin(uTime * 1.7 + p.x * 0.32 + p.y * 0.27) * 0.5 + sin(uTime * 2.9 + p.x * 0.11) * 0.25;
        float bend = position.y * position.y * height * 1.4;
        vec3 world = vec3(p.x, h - 0.02, p.y);
        world.x += cos(a) * pos.x + sin(a) * bend * 0.45 + wind * bend * 0.55;
        world.z += sin(a) * pos.x - cos(a) * bend * 0.45 + wind * bend * 0.3;
        world.y += pos.y;
        // gemalte Farbflecken wie beim Gelände, Spitzen heller
        float n1 = sin(p.x * 0.045 + uOff.x) * cos(p.y * 0.052 + uOff.y);
        vec3 base = mix(vec3(0.027,0.078,0.052),vec3(0.17,0.20,0.052),n1*0.5+0.5);
        vec3 tip = base + vec3(0.135,0.129,0.048) * (0.25+aOffset.z);
        vColor = mix(base * 0.62, tip, position.y) * ground.r;
        vec3 transformedNormal = mat3(viewMatrix)*vec3(0.,1.,0.);
        vec4 worldPosition = vec4(world,1.);
        #include <shadowmap_vertex>
        vec4 mvPosition = viewMatrix * worldPosition;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      varying vec3 vColor;
      #include <common>
      #include <packing>
      #include <lights_pars_begin>
      #include <shadowmap_pars_fragment>
      #include <shadowmask_pars_fragment>
      #include <fog_pars_fragment>
      void main() {
        gl_FragColor = vec4(vColor*mix(vec3(0.28,0.4,0.54),vec3(1.12,1.14,0.94),getShadowMask()),1.);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  material.uniforms.uMask = { value: mask };
  const m = new THREE.Mesh(geo, material);
  m.frustumCulled = false;
  material.uniforms.uLand = { value: land };
  m.receiveShadow = true;
  m.name = 'grass';
  return m;
}

// ---------- Umland, Grenze, Himmel ----------

// Mehrstöckige Tempel auf den Anhöhen außerhalb der begehbaren Arena.
function addPagoda(batch,x,z,levels) {
  const box = (u,y,v,w,h,l,c) => batch.add(new THREE.BoxGeometry(w,h,l),mat(x+u,y,z+v),c);
  const timber='#812f23', bronze='#d28a3f', tile='#233144';
  batch.add(new THREE.CylinderGeometry(14,32,41,12),mat(x,10,z),painted('rock.jpg','#7b7784',{},['rock',12,true]));
  for(let i=0;i<levels;i++) {
    const h=30+i*6, r=8-i*0.94;
    box(0,h+2,0,r*2,5,r*2,'#efe0c8');
    box(0,h+0.45,0,r*2+3,0.75,r*2+3,tile);
    for(const sign of [-1,1]) {
      for(let j=-3;j<=3;j++) {
        box(sign*r,h+2.6,j*r/3,0.48,4.7,0.48,timber);
        box(j*r/3,h+2.6,sign*r,0.48,4.7,0.48,timber);
      }
      box(sign*(r+1),h+1.6,0,0.22,0.35,2*r+2,timber);
      box(0,h+1.6,sign*(r+1),2*r+2,0.35,0.22,timber);
    }
    // Geschwungene Traufe aus quadratischen, sich verjüngenden Ringen.
    for(let j=0;j<3;j++) {
      const top=j===2 && i===levels-1;
      const outer=r+4.5-2*j;
      const roof = new THREE.CylinderGeometry(top?0.25:(outer-2)*Math.SQRT2,outer*Math.SQRT2,top?4:1.04,4,1,false,Math.PI/4);
      const pos=roof.attributes.position;
      for(let k=0;k<pos.count;k++){
        if(pos.getY(k)<0) pos.setY(k,pos.getY(k)+0.4-j*0.2);
      }
      roof.computeVertexNormals();
      batch.add(roof,mat(x,h+4.3+j+(top?1.5:0),z),tile);
    }
    box(0,h+3.99,0,2*r+9,0.14,2*r+9,bronze);
  }
  const cap=30+levels*6+2;
  batch.add(new THREE.ConeGeometry(0.58,8,10),mat(x,cap+3,z),bronze);
  for(let i=0;i<6;i++) batch.add(new THREE.CylinderGeometry(1-i*0.1,1-i*0.1,0.26,12),mat(x,cap+i*0.85,z),bronze);
}

function buildOuterLand(world) {
  const g = new THREE.Group();
  const ground = new THREE.Mesh(new THREE.CircleGeometry(1100, 64), new THREE.MeshBasicMaterial({ color: '#314f4b' }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -3.6;
  g.add(ground);

  const skyline = new Batcher();
  if (world.map?.kind === 'city') {
    ground.material.color.set('#4b5058');
    buildCitySkyline(skyline, world);
  } else {
    foothills(g,world);
    addPagoda(skyline,-80,-world.half-49,5);
    addPagoda(skyline,world.half+41,53,3);
  }
  skyline.build(g,{castShadow:false,receiveShadow:false});
  // Gemaltes Bergpanorama als Ring um die Arena (viermal, abwechselnd gespiegelt => nahtlos)
  const mtex = loadTexture('mountains.webp', (t) => {
    t.wrapS = THREE.MirroredRepeatWrapping;
    t.repeat.set(4, 1);
  });
  const R = Math.max(760, world.half * 1.5 + 30);
  const H = 400;
  const ring = new THREE.Mesh(
    new THREE.CylinderGeometry(R, R, H, 96, 1, true),
    new THREE.MeshBasicMaterial({ map: mtex, transparent: true, depthWrite: false, fog: false, side: THREE.BackSide, color: '#f7d8c6', opacity:0.72 }),
  );
  ring.position.y = H / 2 - 62;
  ring.renderOrder = -8;
  g.add(ring);
  g.userData.mountains = ring;
  g.userData.ground = ground;
  return g;
}

export const HEX_GLSL = `
  // Abstand zur nächsten Wabenkante (0 = Kante, 0.5 = Zellmitte)
  float hexEdge(vec2 uv) {
    vec2 r = vec2(1.0, 1.7320508);
    vec2 h = r * 0.5;
    vec2 a = mod(uv, r) - h;
    vec2 b = mod(uv - h, r) - h;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    gv = abs(gv);
    return 0.5 - max(dot(gv, vec2(0.5, 0.8660254)), gv.x);
  }
  float hexLine(vec2 p) {
    return 1.0 - smoothstep(0.02, 0.07, hexEdge(p));
  }
`;

function buildBoundary(world) {
  const g = new THREE.Group();
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color('#7df0ff') } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform float uTime; uniform vec3 uColor; varying vec2 vUv;
      ${HEX_GLSL}
      void main(){
        float hex = hexLine(vec2(vUv.x * 80.0, vUv.y * 6.0 - uTime * 0.15));
        float fade = pow(1.0 - vUv.y, 2.2);
        float a = fade * (0.026 + hex * 0.085) + smoothstep(0.035, 0.0, vUv.y) * 0.5;
        gl_FragColor = vec4(mix(uColor, vec3(1.0), hex * 0.5), a);
      }`,
  });
  const H = world.half;
  const len = H * 2;
  const h = 18;
  // Die Wand folgt dem Gelände am Kartenrand (dort liegen die Hügel des Außenbereichs)
  for (const [x, z, ry] of [[0, -H, 0], [0, H, Math.PI], [-H, 0, Math.PI / 2], [H, 0, -Math.PI / 2]]) {
    const geo = new THREE.PlaneGeometry(len, h, 96, 1);
    const m = new THREE.Mesh(geo, material);
    m.position.set(x, 0, z);
    m.rotation.y = ry;
    m.updateMatrixWorld();
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), 0, 0).applyMatrix4(m.matrixWorld);
      pos.setY(i, world.heightAt(v.x, v.z) - 4 + (pos.getY(i) > 0 ? h : 0));
    }
    geo.computeBoundingSphere();
    m.renderOrder = 3;
    g.add(m);
  }
  const posts = new Batcher();
  for (let i = 0; i <= 12; i++) {
    const t = -H + (i / 12) * len;
    for (const [x, z] of [[t, -H], [t, H], [-H, t], [H, t]]) {
      const y = world.heightAt(x, z);
      posts.add(new THREE.CylinderGeometry(0.3, 0.42, 9, 8), mat(x, y + 0.5, z), '#e9e4f5');
      posts.add(new THREE.OctahedronGeometry(0.62), mat(x, y + 5.9, z), MARKER);
    }
  }
  posts.build(g, { castShadow: false, receiveShadow: false });
  g.userData.material = material;
  g.name = 'boundary';
  return g;
}
