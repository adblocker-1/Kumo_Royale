// Minikarte: Arena, Hindernisse, aktuelle und nächste Zone, eigene Position.
import { ARENA_HALF } from '../../shared/constants.js';
import { STREET_LINES, streetWidth, riverZ, RIVER, PARK } from '../../shared/city.js';

export class Minimap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.bg = null;
  }

  setWorld(world) {
    this.half = world.half ?? ARENA_HALF;
    this.bg = drawMapBase(world, 512);
  }

  // Route des Drachen (Linie über die Karte), solange er fliegt
  setDragon(route) {
    this.dragonRoute = route;
  }

  draw(me, yaw, zone, markers = [], dragon = null) {
    const { ctx, canvas } = this;
    const W = canvas.width;
    ctx.clearRect(0, 0, W, W);
    if (this.bg) ctx.drawImage(this.bg, 0, 0, W, W);
    drawMapLayers(ctx, W, this.half ?? ARENA_HALF, { me, yaw, zone, markers, dragon, route: this.dragonRoute });
  }
}

// Grundkarte (Gelände, Häuser, Orte) in einem eigenen Canvas mit Kantenlänge out. Gezeichnet wird immer im
// Raster einer 512er-Karte und bei Bedarf hochskaliert (große Karte auf M: 1024).
export function drawMapBase(world, out = 512) {
    const size = 512;
    const bg = document.createElement('canvas');
    bg.width = out;
    bg.height = out;
    const ctx = bg.getContext('2d');
    ctx.scale(out / size, out / size);
    const H = world.half ?? ARENA_HALF;
    const s = size / (H * 2);
    const tx = (x) => (x + H) * s;
    if (world.map?.kind === 'city') drawCity(ctx, world, s, tx);
    else {
      ctx.fillStyle = '#54726a';
      ctx.fillRect(0, 0, size, size);
      // Höhenschattierung
      for (let y = 0; y < size; y += 6) {
        for (let x = 0; x < size; x += 6) {
          const h = world.heightAt(x / s - H, y / s - H);
          ctx.fillStyle = h > 0 ? `rgba(255,255,220,${Math.min(0.3, h * 0.035)})` : `rgba(20,60,40,${Math.min(0.25, -h * 0.05)})`;
          ctx.fillRect(x, y, 6, 6);
        }
      }
      ctx.fillStyle = '#eadcc2';
      ctx.beginPath();
      ctx.arc(tx(0), tx(0), 14 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const d of world.decor) {
      if (d.type === 'house') {
        ctx.fillStyle = d.door === 1 ? "#98544a" : "#263441";
        ctx.fillRect(tx(d.x - d.hx), tx(d.z - d.hz), d.hx * 2 * s, d.hz * 2 * s);
      } else if (d.type === 'crate') {
        ctx.fillStyle = '#b07a43';
        ctx.fillRect(tx(d.x - 0.7), tx(d.z - 0.7), 1.4 * s, 1.4 * s);
      } else if (d.type === 'wall') {
        ctx.fillStyle = '#9d97b0';
        ctx.fillRect(tx(d.x - d.hx), tx(d.z - d.hz), d.hx * 2 * s, d.hz * 2 * s);
      } else if (d.type === 'tree') {
        ctx.fillStyle = d.kind === 'cherry' ? '#d39a97' : '#264b4b';
        ctx.beginPath();
        ctx.arc(tx(d.x), tx(d.z), 1.8 * s, 0, Math.PI * 2);
        ctx.fill();
      } else if (d.type === 'well' || d.type === 'shrine' || d.type === 'cart') {
        ctx.fillStyle = d.type === 'shrine' ? '#e05a4a' : d.type === 'well' ? '#8fd0e0' : '#d9b860';
        ctx.fillRect(tx(d.x) - 1.5, tx(d.z) - 1.5, 3, 3);
      } else if (d.type === 'tower') {
        // Wachturm: kleines Dreieck als Orientierungspunkt
        const x = tx(d.x), y = tx(d.z);
        ctx.fillStyle = '#ffe6a6';
        ctx.strokeStyle = '#192334';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, y - 6);
        ctx.lineTo(x + 5, y + 4);
        ctx.lineTo(x - 5, y + 4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (d.type === 'ruin') {
        // eingestürztes Hochhaus: Stumpf und Schuttberg
        ctx.fillStyle = '#8a7a68';
        for (const t of d.tiers || []) ctx.fillRect(tx(t.x - t.hx), tx(t.z - t.hz), t.hx * 2 * s, t.hz * 2 * s);
        ctx.fillStyle = '#5d4d42';
        ctx.fillRect(tx(d.x - d.hx), tx(d.z - d.hz), d.hx * 2 * s, d.hz * 2 * s);
      } else if (d.type === 'debris' || d.type === 'houseRuin') {
        ctx.fillStyle = d.type === 'debris' ? '#8a7a68' : '#4e4039';
        ctx.fillRect(tx(d.x - d.hx), tx(d.z - d.hz), d.hx * 2 * s, d.hz * 2 * s);
      } else if (d.type === 'building') {
        ctx.fillStyle = d.lean ? '#5a4a44' : d.h > 30 ? '#33404f' : '#4b5866';
        ctx.fillRect(tx(d.x - d.hx), tx(d.z - d.hz), d.hx * 2 * s, d.hz * 2 * s);
      } else if (d.type === 'railway') {
        ctx.fillStyle = '#d8d2c4';
        ctx.fillRect(tx(d.x - d.half), tx(-d.len / 2), d.half * 2 * s, d.len * s);
        ctx.fillStyle = '#6e6a63';
        ctx.fillRect(tx(d.x) - 0.75, tx(-d.len / 2), 1.5, d.len * s);
      } else if (d.type === 'tvtower') {
        ctx.fillStyle = '#ec5a2c';
        ctx.fillRect(tx(d.x - d.deckHalf), tx(d.z - d.deckHalf), d.deckHalf * 2 * s, d.deckHalf * 2 * s);
      } else if (d.type === 'rock') {
        ctx.fillStyle = '#9ea3bd';
        ctx.beginPath();
        ctx.arc(tx(d.x), tx(d.z), d.r * s, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Brandstellen als kleine Flammenpunkte
    for (const f of world.fires || []) {
      const x = tx(f.x), y = tx(f.z);
      ctx.fillStyle = '#3a1d12';
      ctx.beginPath();
      ctx.arc(x, y, Math.max(3, f.r * s + 1.5), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ff8a2a';
      ctx.beginPath();
      ctx.arc(x, y, Math.max(2, f.r * s), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = '#efd5a2';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, size - 4, size - 4);
    for (const site of world.decor.filter(d => d.type === 'district')) {
      const x=tx(site.x), y=tx(site.z);
      ctx.fillStyle='#ffc176';
      ctx.fillRect(x-10,y-7,20,14);
      ctx.textAlign='center';
      ctx.font='bold 21px sans-serif';
      ctx.lineWidth=5;
      ctx.strokeStyle='#192334';
      ctx.strokeText(site.label,x,y-11);
      ctx.fillStyle='#fff6df';
      ctx.fillText(site.label,x,y-11);
    }
    // Hotspots (Burgruine, Markt, Steinbruch, Lager …) als Stern mit Namen
    for (const h of world.hotspots || []) {
      const x=tx(h.x), y=tx(h.z);
      ctx.fillStyle='#ff8f6b';
      ctx.beginPath();
      for (let i=0;i<10;i++) {
        const a=-Math.PI/2+i*Math.PI/5, r=i%2?5:11;
        ctx.lineTo(x+Math.cos(a)*r,y+Math.sin(a)*r);
      }
      ctx.closePath();
      ctx.fill();
      ctx.textAlign='center';
      ctx.font='bold 18px sans-serif';
      ctx.lineWidth=5;
      ctx.strokeStyle='#192334';
      ctx.strokeText(h.label,x,y-14);
      ctx.fillStyle='#ffe3d2';
      ctx.fillText(h.label,x,y-14);
    }
    return bg;
}

// Stadtplan: Gehwege, Straßen, Park und Fluss
function drawCity(ctx, world, s, tx) {
    const H = world.half;
    ctx.fillStyle = '#9b958a';
    ctx.fillRect(0, 0, tx(H), tx(H));
    ctx.fillStyle = '#5b5f66';
    for (const l of STREET_LINES) {
      const w = streetWidth(l);
      ctx.fillRect(tx(l - w / 2), 0, w * s, tx(H));
      ctx.fillRect(0, tx(l - w / 2), tx(H), w * s);
    }
    ctx.fillStyle = '#5f8a46';
    ctx.fillRect(tx(PARK.x0), tx(PARK.z0), (PARK.x1 - PARK.x0) * s, (PARK.z1 - PARK.z0) * s);
    ctx.fillStyle = '#4f86a8';
    ctx.beginPath();
    for (let x = -H; x <= H; x += 8) ctx.lineTo(tx(x), tx(riverZ(x) - RIVER.half - 1));
    for (let x = H; x >= -H; x -= 8) ctx.lineTo(tx(x), tx(riverZ(x) + RIVER.half + 1));
    ctx.closePath();
    ctx.fill();
    // Erdspalten und Krater
    if (world.ruins) {
      ctx.strokeStyle = '#2a2420';
      ctx.lineCap = 'round';
      for (const f of world.ruins.fissures) {
        ctx.lineWidth = Math.max(1.5, f.w * 2 * s);
        ctx.beginPath();
        for (const [x, z] of f.pts) ctx.lineTo(tx(x), tx(z));
        ctx.stroke();
      }
      ctx.fillStyle = '#2a2420';
      for (const c of world.ruins.craters) {
        ctx.beginPath();
        ctx.arc(tx(c.x), tx(c.z), c.r * s, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

// Zone, Drachenroute, Markierungen und eigener Pfeil über der Grundkarte (Kantenlänge W, Kartenhälfte H).
// k skaliert Linien und Symbole (Minikarte 1, große Karte größer).
export function drawMapLayers(ctx, W, H, { me, yaw, zone, markers = [], dragon = null, route = null, k = 1 }) {
  const s = W / (H * 2);
  const tx = (x) => (x + H) * s;
  if (zone) {
    // Außenbereich abdunkeln
    ctx.save();
    ctx.fillStyle = 'rgba(120,40,200,0.35)';
    ctx.beginPath();
    ctx.rect(0, 0, W, W);
    ctx.arc(tx(zone.cx), tx(zone.cz), Math.max(0, zone.r) * s, 0, Math.PI * 2, true);
    ctx.fill('evenodd');
    ctx.restore();
    ctx.strokeStyle = '#c58bff';
    ctx.lineWidth = 2 * k;
    ctx.beginPath();
    ctx.arc(tx(zone.cx), tx(zone.cz), Math.max(0, zone.r) * s, 0, Math.PI * 2);
    ctx.stroke();
    if (zone.st !== 'final' && zone.tr > 0) {
      ctx.setLineDash([5 * k, 4 * k]);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5 * k;
      ctx.beginPath();
      ctx.arc(tx(zone.tx), tx(zone.tz), Math.max(0.5, zone.tr) * s, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  if (route && dragon) {
    // Gestrichelte Flugroute und Drachensymbol
    const ax = route.x0 + route.dx * (route.sStart - 50), az = route.z0 + route.dz * (route.sStart - 50);
    const bx = route.x0 + route.dx * (route.sStart + 2000), bz = route.z0 + route.dz * (route.sStart + 2000);
    ctx.save();
    ctx.setLineDash([7 * k, 5 * k]);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2 * k;
    ctx.beginPath();
    ctx.moveTo(tx(ax), tx(az));
    ctx.lineTo(tx(bx), tx(bz));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.translate(tx(dragon.x), tx(dragon.z));
    ctx.rotate(Math.atan2(route.dx, -route.dz));
    ctx.scale(k, k);
    ctx.fillStyle = '#9fd0ff';
    ctx.strokeStyle = '#1d1530';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(8, 2);
    ctx.lineTo(2, 1);
    ctx.lineTo(0, 7);
    ctx.lineTo(-2, 1);
    ctx.lineTo(-8, 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  for (const m of markers) {
    if (m.kind === 'drop') {
      // Versorgungskiste: rote Kiste mit weißem Rand, im Fall mit kleinem Schirm darüber
      const x = tx(m.x), y = tx(m.z), s = 4.5 * k;
      ctx.fillStyle = '#ff4d4d';
      ctx.strokeStyle = '#fff4e0';
      ctx.lineWidth = 1.6 * k;
      ctx.fillRect(x - s, y - s, s * 2, s * 2);
      ctx.strokeRect(x - s, y - s, s * 2, s * 2);
      if (m.falling) {
        ctx.beginPath();
        ctx.arc(x, y - s * 1.6, s * 1.4, Math.PI, 0);
        ctx.fill();
      }
      continue;
    }
    ctx.fillStyle = m.color;
    ctx.beginPath();
    ctx.arc(tx(m.x), tx(m.z), (m.r || 3) * k, 0, Math.PI * 2);
    ctx.fill();
    if (m.ring) {
      // Teammitglieder mit dunklem Rand (besser sichtbar auf der Karte)
      ctx.strokeStyle = '#1d1530';
      ctx.lineWidth = 1.5 * k;
      ctx.stroke();
    }
  }
  if (me) {
    ctx.save();
    ctx.translate(tx(me.x), tx(me.z));
    ctx.rotate(-yaw);
    ctx.scale(k, k);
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
}
