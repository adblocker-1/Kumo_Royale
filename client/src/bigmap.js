// Große Karte (Taste M): Inhalt des Papierbogens, den die Figur in den Händen hält. Gezeichnet wird in ein
// 2D-Canvas, das als Textur auf dem Bogen liegt (scene/heldMap.js). Der feste Teil (Papier, Gelände, Raster,
// Legende) entsteht einmal je Partie, der Rest (Zone, Pfeil, Team, Fahrzeuge, Texte) nur ein paar Mal pro
// Sekunde und nur, solange die Karte offen ist.
import { ARENA_HALF } from '../../shared/constants.js';
import { drawMapBase, drawMapLayers } from './minimap.js';

// Logisches Raster des Bogens (gezeichnet wird mit SCALE verkleinert, das spart Speicher und Upload)
export const PAPER_W = 1408;
export const PAPER_H = 1024;
export const SCALE = 0.875;
export const MAP = { x: 64, y: 104, size: 860 };
export const GRID = 8; // 8 × 8 Felder, Spalten A–H, Zeilen 1–8
const SIDE_X = 984; // linke Kante der Seitenspalte

const INK = '#2a2118';
const INK_2 = '#5b4a36';
const PAPER = '#efe3c6';
const TYPE = '"Courier New", "Courier Prime", ui-monospace, monospace';
const SERIF = 'Georgia, "Times New Roman", serif';

export function fmtTime(s) {
  const t = Math.max(0, Math.ceil(s || 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

// Planquadrat einer Weltposition, z. B. „C5“
export function gridCell(x, z, half) {
  const col = Math.min(GRID - 1, Math.max(0, Math.floor(((x + half) / (2 * half)) * GRID)));
  const row = Math.min(GRID - 1, Math.max(0, Math.floor(((z + half) / (2 * half)) * GRID)));
  return `${String.fromCharCode(65 + col)}${row + 1}`;
}

// Zustandstext der Zone für die Kopfzeile der Seitenspalte
export function zoneLines(z) {
  if (!z) return ['Zone', '–'];
  if (z.st === 'wait') return [`Zone ${z.ph}/${z.n}`, `shrinks in ${fmtTime(z.t)}`];
  if (z.st === 'shrink') return [`Zone ${z.ph}/${z.n}`, `shrinking! ${fmtTime(z.t)}`];
  if (z.st === 'move') return ['Final zone', `moving! ${fmtTime(z.t)}`];
  return ['Zone', 'closed'];
}

function text(ctx, str, x, y, font, color = INK, align = 'left') {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(str, x, y);
}

// Papier mit leichten Flecken, Rand und Faltkanten (zwei senkrechte, eine waagrechte)
function drawPaper(ctx, seed) {
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, PAPER_W, PAPER_H);
  let r = seed || 1;
  const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 70; i++) {
    const x = rnd() * PAPER_W, y = rnd() * PAPER_H, rad = 20 + rnd() * 90;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, `rgba(150,110,60,${0.03 + rnd() * 0.05})`);
    g.addColorStop(1, 'rgba(150,110,60,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  // Rand dunkler (gealtert)
  const edge = ctx.createLinearGradient(0, 0, PAPER_W, 0);
  edge.addColorStop(0, 'rgba(120,80,40,0.22)');
  edge.addColorStop(0.05, 'rgba(120,80,40,0)');
  edge.addColorStop(0.95, 'rgba(120,80,40,0)');
  edge.addColorStop(1, 'rgba(120,80,40,0.22)');
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, PAPER_W, PAPER_H);
  const edgeV = ctx.createLinearGradient(0, 0, 0, PAPER_H);
  edgeV.addColorStop(0, 'rgba(120,80,40,0.2)');
  edgeV.addColorStop(0.06, 'rgba(120,80,40,0)');
  edgeV.addColorStop(0.94, 'rgba(120,80,40,0)');
  edgeV.addColorStop(1, 'rgba(120,80,40,0.2)');
  ctx.fillStyle = edgeV;
  ctx.fillRect(0, 0, PAPER_W, PAPER_H);
}

// Faltkanten über alles (auch über die Karte), damit der Bogen wie gefaltetes Papier wirkt
function drawFolds(ctx) {
  for (const x of [PAPER_W / 3, (PAPER_W * 2) / 3]) {
    const g = ctx.createLinearGradient(x - 14, 0, x + 14, 0);
    g.addColorStop(0, 'rgba(255,250,235,0)');
    g.addColorStop(0.45, 'rgba(255,250,235,0.16)');
    g.addColorStop(0.5, 'rgba(70,45,20,0.16)');
    g.addColorStop(1, 'rgba(70,45,20,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - 14, 0, 28, PAPER_H);
  }
  const y = PAPER_H / 2;
  const g = ctx.createLinearGradient(0, y - 12, 0, y + 12);
  g.addColorStop(0, 'rgba(255,250,235,0)');
  g.addColorStop(0.45, 'rgba(255,250,235,0.14)');
  g.addColorStop(0.5, 'rgba(70,45,20,0.14)');
  g.addColorStop(1, 'rgba(70,45,20,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, y - 12, PAPER_W, 24);
}

function legendRow(ctx, y, draw, label) {
  ctx.save();
  ctx.translate(SIDE_X + 18, y - 8);
  draw(ctx);
  ctx.restore();
  text(ctx, label, SIDE_X + 46, y, `bold 21px ${TYPE}`, INK_2);
}

// Fester Teil: Papier, Titel, Gelände, Raster mit Beschriftung, Kompass, Maßstab, Legende
export function drawStatic(ctx, world, mapName) {
  const H = world.half ?? ARENA_HALF;
  drawPaper(ctx, (world.seed || 7) + 11);
  text(ctx, mapName || 'Map', MAP.x, 62, `italic bold 44px ${SERIF}`);
  text(ctx, `${Math.round(H * 2)} × ${Math.round(H * 2)} m`, MAP.x + MAP.size, 62, `bold 22px ${TYPE}`, INK_2, 'right');
  // Gelände (Grundkarte der Minikarte, doppelt so fein)
  const base = drawMapBase(world, 1024);
  ctx.save();
  ctx.shadowColor = 'rgba(60,40,20,0.35)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 3;
  ctx.drawImage(base, MAP.x, MAP.y, MAP.size, MAP.size);
  ctx.restore();
  // Raster mit Spalten A–H und Zeilen 1–8
  const cell = MAP.size / GRID;
  ctx.strokeStyle = 'rgba(30,20,10,0.32)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 1; i < GRID; i++) {
    ctx.moveTo(MAP.x + i * cell, MAP.y);
    ctx.lineTo(MAP.x + i * cell, MAP.y + MAP.size);
    ctx.moveTo(MAP.x, MAP.y + i * cell);
    ctx.lineTo(MAP.x + MAP.size, MAP.y + i * cell);
  }
  ctx.stroke();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.strokeRect(MAP.x, MAP.y, MAP.size, MAP.size);
  for (let i = 0; i < GRID; i++) {
    text(ctx, String.fromCharCode(65 + i), MAP.x + (i + 0.5) * cell, MAP.y - 10, `bold 22px ${TYPE}`, INK_2, 'center');
    text(ctx, String(i + 1), MAP.x - 14, MAP.y + (i + 0.5) * cell + 8, `bold 22px ${TYPE}`, INK_2, 'right');
  }
  // Maßstab: 100 m
  const s = MAP.size / (H * 2);
  const bar = 100 * s;
  const by = MAP.y + MAP.size + 38;
  ctx.fillStyle = INK;
  ctx.fillRect(MAP.x, by - 6, bar, 6);
  ctx.fillStyle = PAPER;
  ctx.fillRect(MAP.x + bar / 2, by - 5, bar / 2 - 1, 4);
  text(ctx, '0', MAP.x, by + 22, `18px ${TYPE}`, INK_2, 'center');
  text(ctx, '100 m', MAP.x + bar, by + 22, `18px ${TYPE}`, INK_2, 'center');
  // Kompassrose rechts unten auf der Seitenspalte
  const cx = PAPER_W - 92, cy = PAPER_H - 104;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 46, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < 4; i++) {
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = i === 3 ? '#b5432f' : INK;
    ctx.beginPath();
    ctx.moveTo(0, -58);
    ctx.lineTo(9, 0);
    ctx.lineTo(-9, 0);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  text(ctx, 'N', cx, cy - 66, `bold 24px ${SERIF}`, '#b5432f', 'center');
  // Legende
  let y = 640;
  text(ctx, 'Legend', SIDE_X, y, `italic bold 28px ${SERIF}`);
  y += 36;
  legendRow(ctx, y, (c) => {
    c.fillStyle = '#fff3a8'; c.strokeStyle = '#1d1530'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, -10); c.lineTo(7, 8); c.lineTo(0, 4); c.lineTo(-7, 8); c.closePath(); c.fill(); c.stroke();
  }, 'You');
  y += 32;
  legendRow(ctx, y, (c) => {
    c.fillStyle = '#4fd1a5'; c.strokeStyle = '#1d1530'; c.lineWidth = 2;
    c.beginPath(); c.arc(0, 0, 8, 0, Math.PI * 2); c.fill(); c.stroke();
  }, 'Team');
  y += 32;
  legendRow(ctx, y, (c) => {
    c.fillStyle = '#5fc8ff'; c.beginPath(); c.arc(0, 0, 7, 0, Math.PI * 2); c.fill();
  }, 'Vehicle (spotted)');
  y += 32;
  legendRow(ctx, y, (c) => {
    c.strokeStyle = '#a868f0'; c.lineWidth = 4; c.beginPath(); c.arc(0, 14, 16, -2.3, -0.84); c.stroke();
  }, 'Current zone');
  y += 32;
  legendRow(ctx, y, (c) => {
    c.strokeStyle = '#ffffff'; c.lineWidth = 3; c.setLineDash([6, 4]); c.beginPath(); c.arc(0, 14, 16, -2.3, -0.84); c.stroke();
    c.strokeStyle = INK; c.lineWidth = 1; c.setLineDash([]); c.beginPath(); c.arc(0, 14, 18, -2.3, -0.84); c.stroke();
  }, 'Next zone');
  y += 32;
  legendRow(ctx, y, (c) => {
    c.fillStyle = '#ff8f6b';
    c.beginPath();
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? 4 : 9; c.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); }
    c.closePath(); c.fill();
  }, 'Location');
  y += 32;
  legendRow(ctx, y, (c) => {
    c.fillStyle = '#4fd1a5'; c.strokeStyle = '#1d1530'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, -9); c.lineTo(9, 0); c.lineTo(0, 9); c.lineTo(-9, 0); c.closePath(); c.fill(); c.stroke();
  }, 'Marker (ping)');
}

// Beweglicher Teil über dem festen: Zone, Laufweg, Drache, Team, Fahrzeuge, eigener Pfeil und Seitenspalte
export function drawDynamic(ctx, st) {
  const H = st.half ?? ARENA_HALF;
  const s = MAP.size / (H * 2);
  const tx = (x) => MAP.x + (x + H) * s;
  const tz = (z) => MAP.y + (z + H) * s;
  ctx.save();
  ctx.beginPath();
  ctx.rect(MAP.x, MAP.y, MAP.size, MAP.size);
  ctx.clip();
  ctx.translate(MAP.x, MAP.y);
  drawMapLayers(ctx, MAP.size, H, { me: null, yaw: 0, zone: st.zone, markers: st.markers, dragon: st.dragon, route: st.route, k: 2.2 });
  ctx.restore();
  const z = st.zone;
  // Laufweg zur nächsten Zone (gerade Linie vom Pfeil zum Rand), wenn man außerhalb liegt
  if (st.me && z && z.st !== 'final' && z.tr > 0) {
    const dx = z.tx - st.me.x, dz = z.tz - st.me.z;
    const d = Math.hypot(dx, dz);
    if (d > z.tr) {
      const ex = z.tx - (dx / d) * z.tr, ez = z.tz - (dz / d) * z.tr;
      ctx.save();
      ctx.setLineDash([3, 9]);
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#fff6d8';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(tx(st.me.x), tz(st.me.z));
      ctx.lineTo(tx(ex), tz(ez));
      ctx.stroke();
      ctx.restore();
    }
  }
  // Namen der Teammitglieder neben ihrem Punkt (stehen mehrere beieinander, nur der erste Name)
  const labels = [];
  for (const m of st.mates || []) {
    if (!m.seen || !m.alive) continue;
    const x = tx(m.x) + 16, y = tz(m.z) + 30;
    if (labels.some(([lx, ly]) => Math.abs(lx - x) < 110 && Math.abs(ly - y) < 26)) continue;
    labels.push([x, y]);
    ctx.font = `bold 20px ${TYPE}`;
    ctx.textAlign = 'left';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(244,236,217,0.9)';
    ctx.strokeText(m.name, x, y);
    ctx.fillStyle = INK;
    ctx.fillText(m.name, x, y);
  }
  // Eigener Pfeil mit Blickkegel
  if (st.me) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(MAP.x, MAP.y, MAP.size, MAP.size);
    ctx.clip();
    ctx.translate(tx(st.me.x), tz(st.me.z));
    ctx.rotate(-st.yaw);
    const cone = ctx.createRadialGradient(0, 0, 0, 0, 0, 90);
    cone.addColorStop(0, 'rgba(255,243,168,0.55)');
    cone.addColorStop(1, 'rgba(255,243,168,0)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 90, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5);
    ctx.closePath();
    ctx.fill();
    // heller Hof, damit der Pfeil zwischen Ortsnamen und Teampunkten sofort auffällt
    ctx.fillStyle = 'rgba(255,250,230,0.75)';
    ctx.strokeStyle = '#b5432f';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.scale(2.6, 2.6);
    ctx.fillStyle = '#fff3a8';
    ctx.strokeStyle = '#1d1530';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5.5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5.5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  // Seitenspalte: Zone, Standort, Überlebende, Team
  let y = 140;
  const [z1, z2] = zoneLines(z);
  text(ctx, z1, SIDE_X, y, `italic bold 34px ${SERIF}`);
  y += 38;
  text(ctx, z2, SIDE_X, y, `bold 26px ${TYPE}`, z && z.st !== 'wait' ? '#a3321f' : INK);
  if (st.guide) {
    y += 34;
    text(ctx, st.guide, SIDE_X, y, `22px ${TYPE}`, INK_2);
  }
  y += 56;
  text(ctx, 'Position', SIDE_X, y, `italic bold 28px ${SERIF}`);
  y += 34;
  text(ctx, st.me ? `Grid square ${gridCell(st.me.x, st.me.z, H)}` : '–', SIDE_X, y, `bold 24px ${TYPE}`);
  y += 56;
  text(ctx, 'Still alive', SIDE_X, y, `italic bold 28px ${SERIF}`);
  y += 34;
  text(ctx, st.teamMode ? `${st.alive} players · ${st.teams} teams` : `${st.alive} of ${st.total}`, SIDE_X, y, `bold 24px ${TYPE}`);
  if (st.mates?.length) {
    y += 56;
    text(ctx, 'Your team', SIDE_X, y, `italic bold 28px ${SERIF}`);
    for (const m of st.mates) {
      y += 32;
      ctx.fillStyle = m.color;
      ctx.strokeStyle = '#1d1530';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(SIDE_X + 10, y - 8, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const state = !m.alive ? 'out' : m.down ? 'down' : '';
      const name = m.name.length > 13 ? `${m.name.slice(0, 12)}…` : m.name;
      text(ctx, name, SIDE_X + 28, y, `bold 21px ${TYPE}`, m.alive ? INK : INK_2);
      if (state) text(ctx, state, PAPER_W - 40, y, `21px ${TYPE}`, m.alive ? '#a3321f' : INK_2, 'right');
    }
  }
  drawFolds(ctx);
}

// Hält den festen Teil zwischengespeichert und zeichnet den Bogen neu
export class BigMapCanvas {
  constructor(doc = document) {
    this.canvas = doc.createElement('canvas');
    this.canvas.width = Math.round(PAPER_W * SCALE);
    this.canvas.height = Math.round(PAPER_H * SCALE);
    this.ctx = this.canvas.getContext('2d');
    this.doc = doc;
    this.base = null;
    this.world = null;
  }

  setWorld(world, mapName) {
    this.world = world;
    this.mapName = mapName;
    this.base = null;
    // Fester Teil kostet einmalig etwa 60 ms: nicht beim Laden, sondern kurz danach in einer ruhigen Pause
    // zeichnen, damit das erste M nicht ruckelt
    const idle = globalThis.requestIdleCallback || ((fn) => setTimeout(fn, 1));
    clearTimeout(this.prepTimer);
    this.prepTimer = setTimeout(() => idle(() => this.prepare(), { timeout: 4000 }), 4000);
  }

  prepare() {
    if (this.base || !this.world) return;
    this.base = this.doc.createElement('canvas');
    this.base.width = PAPER_W;
    this.base.height = PAPER_H;
    drawStatic(this.base.getContext('2d'), this.world, this.mapName);
  }

  draw(state) {
    if (!this.world) return;
    this.prepare();
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.base, 0, 0, canvas.width, canvas.height);
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    drawDynamic(ctx, { ...state, half: this.world.half ?? ARENA_HALF });
  }
}
