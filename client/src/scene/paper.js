// Papierlook (Bastelpapier-Bühne) für die ganze 3D-Welt:
// - Figuren als flache Pappfiguren (siehe CharacterModel.paperFacing)
// - klare, kräftige Farben mit wenigen harten Licht-Stufen, dunkelbraune dünne Konturen
// - Himmel aus blauem Tonpapier mit ausgeschnittenen Wolkenschichten und einer Papiersonne
// - Wolken aus Pappe, die an Fäden vom Himmel hängen (Papiertheater)
// - feine Papierstruktur in der Farbkorrektur, sonst kein Filter über dem Bild
import * as THREE from 'three';

export const PAPER = {
  paper: new THREE.Color('#f4ecd9'),
  ink: new THREE.Color('#2a2118'),
  fog: '#d9eaf3',
  skyTop: '#5fa8e8',
  skyBottom: '#cfe8f7',
};

const NOISE_GLSL = `
  float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p){
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { v += a * noise(p); p *= 2.07; a *= 0.5; } return v; }
`;

// Farbkorrektur für den Papierlook (vor dem OutputPass, lineare Farben):
// klare, kräftige Bastelpapier-Farben, helle Schatten und eine sehr feine Papierstruktur – nichts, was die Sicht stört.
export const PaperShader = {
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uTime: { value: 0 },
    uDetail: { value: 1 },
    uPaper: { value: PAPER.paper },
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform vec2 uRes; uniform float uDetail; uniform vec3 uPaper;
    varying vec2 vUv;
    ${NOISE_GLSL}
    void main(){
      vec4 t = texture2D(tDiffuse, vUv);
      vec3 c = t.rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      // kräftigere Farben, Schatten angehoben (Papier ist nie schwarz)
      c = max(vec3(0.0), mix(vec3(l), c, 1.18));
      c = c * 0.93 + vec3(0.016, 0.014, 0.01);
      // sehr feine Faserstruktur, fest auf dem Bildschirm
      vec2 fc = gl_FragCoord.xy;
      float fiber = noise(vec2(fc.x * 0.9, fc.y * 0.08)) * 0.5 + noise(fc * 0.45) * 0.5;
      c *= 1.0 - (fiber - 0.5) * 0.045 * uDetail;
      gl_FragColor = vec4(c, t.a);
    }`,
};

// Himmel aus Tonpapier: Blau oben, Creme am Horizont, drei ausgeschnittene Wolkenbänder mit Schlagschatten, Papiersonne
export function buildPaperSky() {
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(990, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTop: { value: new THREE.Color(PAPER.skyTop) },
        uBottom: { value: new THREE.Color(PAPER.skyBottom) },
        // Tageszeit und Wetter (scene/weather.js): Richtung von Sonne bzw. Mond, Mond statt Sonne, Sterne,
        // Wolkenfarbe und wie viel Himmel der Dunst verdeckt (Regen, Nebel)
        uSunDir: { value: new THREE.Vector3(-60, 48, -50).normalize() },
        uDisc: { value: 1 },
        uMoon: { value: 0 },
        uStars: { value: 0 },
        uCloud: { value: new THREE.Color(1, 1, 1) },
        uHaze: { value: 0 },
        uHazeCol: { value: new THREE.Color(PAPER.fog) },
        uGround: { value: new THREE.Color(0.62, 0.78, 0.5) },
      },
      vertexShader: 'varying vec3 vPos; void main(){ vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform vec3 uTop; uniform vec3 uBottom; varying vec3 vPos;
        uniform vec3 uSunDir; uniform float uDisc; uniform float uMoon; uniform float uStars; uniform vec3 uCloud;
        uniform float uHaze; uniform vec3 uHazeCol; uniform vec3 uGround;
        ${NOISE_GLSL}
        float band(float u, float v, float seed, float base, float amp){
          // Wolkenkante: wellige Linie aus Bögen wie mit der Schere geschnitten
          float bumps = abs(sin(u * (5.0 + seed) + seed * 3.0)) * 0.55 + abs(sin(u * (11.0 + seed * 2.0) + seed)) * 0.3;
          float f = base + amp * bumps + 0.012 * noise(vec2(u * 30.0, seed)) - v;
          // weiche Schnittkante (Kantenglättung), an der atan-Naht begrenzt
          float w = min(fwidth(f), 0.004) + 0.0008;
          return smoothstep(-w, w, f);
        }
        void main(){
          vec3 d = normalize(vPos);
          float v = d.y;
          float u = atan(d.z, d.x);
          // Tonpapier in drei harten Stufen statt eines weichen Verlaufs
          vec3 c = mix(uBottom, uTop, smoothstep(-0.02, 0.6, v));
          // Wolkenbänder (hinten blasser, vorne weiß) mit Schattenkante darunter
          vec3 cloudCol[3];
          cloudCol[0] = vec3(0.84, 0.9, 0.96) * uCloud; cloudCol[1] = vec3(0.93, 0.96, 0.99) * uCloud; cloudCol[2] = uCloud;
          // Sterne: kleine Papierpunkte, nur oberhalb der Wolken, funkeln nicht (Papier)
          if (uStars > 0.0 && v > 0.05) {
            vec2 sp = vec2(u * 60.0, v * 60.0);
            vec2 cell = floor(sp);
            float h = hash(cell);
            vec2 c2 = fract(sp) - vec2(hash(cell + 3.1), hash(cell + 7.7)) * 0.8 - 0.1;
            float star = step(0.82, h) * (1.0 - smoothstep(0.03, 0.07 + 0.05 * (h - 0.82) * 5.0, length(c2)));
            c = mix(c, vec3(1.0, 0.97, 0.86), star * uStars * smoothstep(0.05, 0.25, v));
          }
          for (int i = 0; i < 3; i++) {
            float fi = float(i);
            float base = 0.16 - fi * 0.05;
            float amp = 0.1 - fi * 0.02;
            float sh = band(u + 0.02, v + 0.012, fi + 1.0, base, amp);
            c = mix(c, c * 0.8, sh * (1.0 - band(u, v, fi + 1.0, base, amp)));
            c = mix(c, cloudCol[i], band(u, v, fi + 1.0, base, amp));
          }
          // Papiersonne mit Zacken und Tuscherand
          vec3 sunDir = normalize(uSunDir);
          float a = acos(clamp(dot(d, sunDir), -1.0, 1.0));
          vec3 side = normalize(cross(sunDir, vec3(0.0, 1.0, 0.0)));
          vec3 up = cross(side, sunDir);
          float ang = atan(dot(d, up), dot(d, side));
          float rays = 0.13 + 0.03 * step(0.5, fract(ang * 12.0 / 6.2831853));
          // Mond: blasse Scheibe mit Sichel-Schatten und Schein statt Zacken
          vec3 disc = mix(vec3(0.98, 0.81, 0.38), vec3(0.95, 0.94, 0.86), uMoon);
          float crater = uMoon * step(length(vec2(dot(d, side), dot(d, up)) - vec2(0.045, 0.03)), 0.075);
          disc = mix(disc, disc * 0.82, crater);
          c = mix(c, mix(vec3(0.96, 0.72, 0.33), c + vec3(0.07, 0.08, 0.12), uMoon), step(a, rays) * uDisc);
          c = mix(c, disc, step(a, 0.1) * uDisc);
          c = mix(c, vec3(0.17, 0.13, 0.09), step(abs(a - 0.1), 0.004) * uDisc);
          // Dunst (Regen, Nebel): der Himmel verschwindet zum Horizont hin im Grau
          c = mix(c, uHazeCol, uHaze * (1.0 - 0.45 * smoothstep(0.0, 0.9, v)));
          // Untere Hälfte: Pappe des Bühnenbodens
          c = mix(uGround, c, smoothstep(-0.06, -0.01, v));
          // Ausgabe in sRGB wie das übrige Bild (lineare Farbe für die Pipeline)
          gl_FragColor = vec4(pow(c, vec3(2.2)), 1.0);
        }`,
    }),
  );
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  return sky;
}

// Wolken aus Pappe an Fäden: eine Geometrie, ein Material (ein Zeichenaufruf für Wolken, einer für Fäden)
function cloudTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d');
  const shapes = [
    [[90, 160, 70], [170, 120, 90], [270, 110, 100], [360, 140, 80], [430, 170, 55]],
    [[110, 170, 60], [200, 130, 85], [310, 150, 75], [400, 175, 50]],
  ];
  // zwei Formen übereinander (obere und untere Bildhälfte)
  shapes.forEach((circles, row) => {
    const oy = row * 128;
    const draw = (fill, grow, dx, dy) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      for (const [x, y, r] of circles) {
        const s = 0.5;
        ctx.moveTo(x + dx + (r + grow) * s, oy + (y * s) + dy);
        ctx.arc(x + dx, oy + y * s + dy, (r + grow) * s, 0, Math.PI * 2);
      }
      ctx.rect(70 + dx, oy + 85 + dy - grow * 0.5, 380, 20 + grow);
      ctx.fill();
    };
    draw('rgba(42,33,24,0.35)', 0, 6, 6); // Schlagschatten
    draw('#2a2118', 3, 0, 0); // Tuscherand
    draw('#fbf6ea', 0, 0, 0);
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildPaperClouds() {
  const group = new THREE.Group();
  const rand = mulberry(7);
  const quads = [];
  const lines = [];
  const alpha = [];
  const count = 16;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + rand() * 0.25;
    const r = 640 + rand() * 220;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const y = 230 + rand() * 110;
    const w = 110 + rand() * 90;
    const h = w * 0.5;
    const row = rand() < 0.5 ? 0 : 1;
    const geo = new THREE.PlaneGeometry(w, h);
    // Zum Zentrum ausrichten (die Karte liegt in der Mitte der Bühne)
    geo.rotateY(-a - Math.PI / 2);
    geo.translate(x, y, z);
    const uv = geo.attributes.uv;
    for (let k = 0; k < uv.count; k++) uv.setY(k, row * 0.5 + uv.getY(k) * 0.5);
    quads.push(geo);
    // zwei Fäden nach oben
    for (const s of [-0.28, 0.28]) {
      const fx = x + Math.cos(a + Math.PI / 2) * w * s;
      const fz = z + Math.sin(a + Math.PI / 2) * w * s;
      // Faden läuft nach oben aus (Alpha 0), damit er aus der Luft nicht wie ein Strahl wirkt
      lines.push(fx, y + h * 0.3, fz, fx, y + h * 0.3 + 160, fz);
      alpha.push(0.5, 0);
    }
  }
  const merged = mergeQuads(quads);
  const clouds = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ map: cloudTexture(), transparent: true, alphaTest: 0.5, side: THREE.DoubleSide, fog: false }));
  clouds.renderOrder = -9;
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
  const rgba = [];
  for (const a of alpha) rgba.push(0.97, 0.95, 0.91, a);
  lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(rgba, 4));
  const strings = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ vertexColors: true, fog: false, transparent: true, depthWrite: false }));
  group.add(clouds, strings);
  group.userData.animate = (t) => {
    // sanftes Schaukeln an den Fäden
    clouds.position.y = Math.sin(t * 0.4) * 1.5;
    clouds.rotation.y = Math.sin(t * 0.05) * 0.01;
  };
  return group;
}

function mergeQuads(list) {
  let n = 0;
  for (const g of list) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), idx = [];
  let o = 0;
  for (const g of list) {
    pos.set(g.attributes.position.array, o * 3);
    uv.set(g.attributes.uv.array, o * 2);
    for (const i of g.index.array) idx.push(i + o);
    o += g.attributes.position.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

function mulberry(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Licht, Dunst und Himmel der Szene auf den Papierlook einstellen (einmal beim Start)
export function applyPaperScene(game) {
  game.scene.fog.color.set(PAPER.fog);
  game.scene.fog.density *= 0.8;
  game.hemi.color.set('#e9f3ff');
  game.hemi.groundColor.set('#d8c7a4');
  game.hemi.intensity *= 1.25;
  game.sun.color.set('#fff6e4');
  game.sun.intensity *= 0.9;
  game.paperSky = buildPaperSky();
  game.paperClouds = buildPaperClouds();
  game.scene.add(game.paperSky, game.paperClouds);
}
