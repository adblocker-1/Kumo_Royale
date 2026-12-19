// Waffenmodelle (zeigen entlang −Z, Ursprung etwa an der Griffhand). Im Spiel kommen echte 3D-Modelle aus
// freien Quellen zum Einsatz (client/public/models/weapons, Quellen und Lizenzen in LIZENZ.txt, Aufbau mit
// scripts/weapons). Bis sie geladen sind oder falls das Laden scheitert, gibt es die prozeduralen Modelle unten.
// Die Formen entstehen aus Seitenrissen (ausgestanzte Umrisse mit gerundeten Ecken, auf Breite gezogen)
// und aus gedrehten Profilen (Läufe, Mündungen, Zielfernrohre). So bleiben Läufe rund, Griffe schräg
// und Magazine gebogen, der flache Papier-/Lackfarben-Look bleibt erhalten.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { addOutline } from './toon.js';
import { RARITY_COLORS, weaponStats } from '../../../shared/weapons.js';
import { weaponSkin } from '../../../shared/skins.js';

const box = (w,h,d) => new RoundedBoxGeometry(w,h,d,1,Math.min(w,h,d)*0.16);
const cyl = (r,h,s=12) => new THREE.CylinderGeometry(r,r,h,s);
const enamel = new THREE.MeshStandardMaterial({vertexColors:true,metalness:0.22,roughness:0.38});
const luminous = new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide});
const gold = '#ffc273', midnight = '#202b45', steel = '#1c1e29', brass = '#d9a441';

// Lauf je Waffe: [Höhe der Seele, Mitte der Leuchtringe, Ringradius]. Die Höhe nutzt auch das Mündungsfeuer.
export const BARREL = {
  pistol: [0.045,-0.13,0.033], revolver: [0.05,-0.19,0.024], smg: [0.035,-0.34,0.022], shotgun: [0.035,-0.58,0.028],
  autoshotgun: [0.035,-0.44,0.04], rifle: [0.04,-0.56,0.02], lmg: [0.045,-0.66,0.024], dmr: [0.04,-0.7,0.02], sniper: [0.04,-0.9,0.022],
  rocket: [0.02,-0.52,0.072],
};
// Haltung je Waffe. grip: Mitte des Pistolengriffs auf Höhe der Faust [y, z], halbe Breite a, halbe Tiefe b
// (für die Fingerlage) und Neigung des Griffs nach hinten (rad). fore: Stelle für die Stützhand
// [x, y, z], Querschnitt a×b und Achse des umfassten Teils ('z' = Handschutz entlang des Laufs,
// 'y' = senkrechter Griff; bei Pistole und Revolver umfasst sie die Schusshand).
// Langwaffen: Arm näher am Körper (pose = Änderung an Schulter x, Schulter z, Ellbogen) und linke Schulter
// vorgedreht (blade, rad), damit die Stützhand den Handschutz erreicht.
const LONG = { pose: [-1.2, -0.6, 1.5], blade: -0.6 };
export const HOLD = {
  pistol: { grip: [-0.052, 0.024, 0.024, 0.031, 0.24], fore: { at: [-0.05, -0.06, 0.03], a: 0.03, b: 0.036, axis: 'y' } },
  revolver: { grip: [-0.064, 0.034, 0.024, 0.027, 0.24], fore: { at: [-0.05, -0.07, 0.04], a: 0.03, b: 0.034, axis: 'y' } },
  smg: { ...LONG, short: true, grip: [-0.042, 0.05, 0.024, 0.022, 0.23], fore: { at: [0, 0.03, -0.28], a: 0.038, b: 0.03, axis: 'z' } },
  shotgun: { ...LONG, grip: [-0.02, 0.215, 0.026, 0.03, 0.9], fore: { at: [0, -0.006, -0.17], a: 0.036, b: 0.038, axis: 'z' } },
  autoshotgun: { ...LONG, grip: [-0.075, 0.15, 0.025, 0.02, 0.25], fore: { at: [0, 0.035, -0.25], a: 0.036, b: 0.036, axis: 'z' } },
  rifle: { ...LONG, grip: [-0.075, 0.09, 0.023, 0.02, 0.25], fore: { at: [0, 0.045, -0.26], a: 0.038, b: 0.038, axis: 'z' } },
  lmg: { ...LONG, grip: [-0.08, 0.12, 0.025, 0.02, 0.25], fore: { at: [0, 0.035, -0.25], a: 0.042, b: 0.042, axis: 'z' } },
  dmr: { ...LONG, grip: [-0.068, 0.1, 0.029, 0.034, 0.14], fore: { at: [0, 0.008, -0.24], a: 0.031, b: 0.032, axis: 'z' } },
  sniper: { ...LONG, grip: [-0.08, 0.095, 0.031, 0.032, 0.1], fore: { at: [0, 0.0, -0.24], a: 0.033, b: 0.034, axis: 'z' } },
  rocket: { ...LONG, grip: [-0.075, 0.0, 0.025, 0.024, -0.04], fore: { at: [0, -0.08, -0.297], a: 0.023, b: 0.022, axis: 'y' } },
};

// Echte Modelle: Haltung (wie HOLD), Seele (bore = Höhe des Laufs), Mündung (z), Lage des Sternmotivs
// [Höhe, z, Größe] und Visier (mount: line/front/rear = Kimme und Korn des Modells selbst; y/mid = Schiene für
// Rotpunkt und Leuchtkreis; y allein = Mitte des Zielfernrohrs). Werte passen zu scripts/weapons/weapons.json.
const REAL = {
  pistol: { grip: [-0.052, 0.024, 0.021, 0.034, 0.18], fore: HOLD.pistol.fore,
    bore: 0.0515, muzzle: -0.216, flank: [0.043, -0.101, 0.35], mount: { line: 0.07, front: -0.206, rear: -0.001 },
    mag: { box: [-0.012, 0.012, -0.1, 0.045, -0.03, 0.05], dir: [0, -1, 0.2], charge: [0, 0.06, 0.05] } },
  revolver: { grip: [-0.064, 0.034, 0.024, 0.028, 0.4], fore: HOLD.revolver.fore,
    bore: 0.065, muzzle: -0.216, flank: [0.006, -0.086, 0.3], mount: { line: 0.081, front: -0.197, rear: -0.041 },
    cyl: { box: [-0.032, 0.032, 0.008, 0.076, -0.13, -0.052], axis: [-0.018, 0.014], rear: -0.052 } },
  smg: { ...LONG, short: true, grip: [-0.042, 0.05, 0.018, 0.034, 0.1], fore: { at: [0, 0.0286, -0.1171], a: 0.03, b: 0.03, axis: 'z' },
    bore: 0.0815, muzzle: -0.1994, flank: [0.0756, 0.0359, 0.5], mount: { y: 0.1309, mid: 0.0241 },
    mag: { box: [-0.011, 0.011, -0.25, 0.02, 0.01, 0.07], dir: [0, -1, 0.2], charge: [-0.035, 0.11, -0.02], chargeDir: [0, 0, 0.05] } },
  shotgun: { ...LONG, grip: [-0.02, 0.215, 0.024, 0.03, 0.9], fore: { at: [0, 0.0084, -0.1733], a: 0.035, b: 0.03, axis: 'z' },
    bore: 0.0482, muzzle: -0.7045, flank: [0.0236, 0.0824, 0.5], mount: { line: 0.0652, front: -0.6941, rear: 0.3 },
    port: [0, -0.01, 0.06] },
  autoshotgun: { ...LONG, grip: [-0.075, 0.15, 0.024, 0.03, 0.8], fore: { at: [0, -0.0366, -0.2436], a: 0.035, b: 0.035, axis: 'z' },
    bore: -0.0136, muzzle: -0.7514, flank: [-0.0241, -0.0036, 0.55], mount: { y: 0.0085, mid: -0.1476 },
    mag: { box: [-0.01, 0.01, -0.21, -0.05, -0.17, -0.04], dir: [0, -1, -0.15], charge: [0.03, 0.005, -0.06] } },
  rifle: { ...LONG, grip: [-0.075, 0.09, 0.02, 0.026, 0.46], fore: { at: [0, -0.045, -0.315], a: 0.02, b: 0.022, axis: 'y' },
    bore: 0.0642, muzzle: -0.6819, flank: [0.0618, -0.0324, 0.55], mount: { y: 0.102, mid: -0.1281, rear: 0.15 },
    mag: { box: [-0.022, 0.022, -0.18, -0.02, -0.17, -0.05], dir: [0, -1, -0.12], charge: [-0.04, 0.0, -0.035], chargeDir: [0.035, 0, 0] } },
  lmg: { ...LONG, grip: [-0.08, 0.12, 0.02, 0.025, 0.35], fore: { at: [0, 0.0162, -0.2598], a: 0.035, b: 0.035, axis: 'z' },
    bore: 0.0354, muzzle: -0.7963, flank: [0.0065, -0.0098, 0.6], mount: { y: 0.0767, mid: -0.0771 },
    mag: { box: [-0.11, 0.11, -0.21, 0.005, -0.155, -0.02], dir: [0, -1, -0.15], charge: [0.03, 0.04, -0.06] } },
  dmr: { ...LONG, grip: [-0.068, 0.1, 0.025, 0.03, 0.35], fore: { at: [0, -0.0063, -0.3083], a: 0.03, b: 0.032, axis: 'z' },
    bore: 0.0028, muzzle: -0.875, flank: [0.0103, -0.0417, 0.55], mount: { y: 0.0737 },
    mag: { box: [-0.016, 0.013, -0.13, -0.02, -0.15, -0.05], dir: [0, -1, -0.1], charge: [0.03, 0.02, -0.06] } },
  sniper: { ...LONG, grip: [-0.08, 0.095, 0.026, 0.03, 0.6], fore: { at: [0, -0.0547, -0.2934], a: 0.03, b: 0.035, axis: 'z' },
    bore: -0.0303, muzzle: -0.9256, flank: [-0.0593, -0.0676, 0.5], mount: { y: 0.0067 },
    mag: { box: [-0.02, 0.004, -0.14, -0.07, -0.09, 0.0035], dir: [0, -1, 0] },
    // Kammerstängel (Repetieren): Dreiecke ganz in box [x0,x1,y0,y1,z0,z1] werden ein eigenes Teil, das sich um
    // die Verschlussachse axis [x, y] dreht (lift, rad) und zurückgleitet (pull, m); knob = Knauf
    bolt: { box: [0.01, 1, -0.08, -0.012, -0.04, 0.012], axis: [-0.005, -0.031], knob: [0.03, -0.064, -0.015], lift: 1.45, pull: 0.075 } },
  rocket: { ...LONG, grip: [-0.075, 0.0, 0.02, 0.022, -0.05], fore: { at: [0, -0.1124, -0.1721], a: 0.02, b: 0.022, axis: 'y' },
    bore: 0.0167, muzzle: -0.8036, flank: [0.0185, -0.0318, 0.6], mount: { y: 0.0167, mid: -0.32, side: -0.17, rear: 0.2 },
    warhead: { box: [-0.07, 0.07, -0.2, 0.2, -0.81, -0.2] } },
};

// Lackierte Flanke mit Sternmotiv: [Abstand zur Mitte, Höhe, Lage entlang des Laufs, Größe]
const FLANK = {
  pistol: [0.03,0.041,-0.09,0.6], revolver: [0.026,0.032,0.01,0.45], smg: [0.036,0.04,-0.08,0.75],
  shotgun: [0.033,0.018,0.04,0.75], autoshotgun: [0.044,0.022,-0.02,0.9], rifle: [0.033,0.048,-0.03,0.8],
  lmg: [0.046,0.045,-0.02,0.95], dmr: [0.031,0.035,-0.02,0.7], sniper: [0.034,0.035,-0.02,0.75], rocket: [0.066,0.023,-0.063,1],
};

function part(parts, geometry, color, x=0,y=0,z=0, rx=0, glow=false) {
  const geo=geometry.index ? geometry.toNonIndexed() : geometry;
  if (geo!==geometry) geometry.dispose();
  if (rx) geo.rotateX(rx);
  geo.translate(x,y,z);
  geo.deleteAttribute('uv');
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const pos=geo.attributes.position;
  const colors = new Float32Array(pos.count*3);
  const c=new THREE.Color(color);
  for(let i=0;i<pos.count;i++) c.toArray(colors,3*i);
  geo.setAttribute('color',new THREE.BufferAttribute(colors,3));
  parts[glow ? 1 : 0].push(geo);
}

// Umriss aus Punkten [z, y, Eckradius]; gerundete Ecken als Bögen
function trace(path, pts) {
  const n=pts.length;
  pts.forEach(([x,y,r=0],i)=>{
    if (!r) { if (i) path.lineTo(x,y); else path.moveTo(x,y); return; }
    const a=pts[(i+n-1)%n], b=pts[(i+1)%n];
    const da=Math.hypot(a[0]-x,a[1]-y), db=Math.hypot(b[0]-x,b[1]-y);
    const ra=Math.min(r,da/2), rb=Math.min(r,db/2);
    const p=[x+(a[0]-x)/da*ra, y+(a[1]-y)/da*ra];
    if (i) path.lineTo(...p); else path.moveTo(...p);
    path.quadraticCurveTo(x,y,x+(b[0]-x)/db*rb,y+(b[1]-y)/db*rb);
  });
  path.closePath();
  return path;
}

// Seitenriss (z nach vorn negativ, y nach oben) mit Breite w, mittig bei x; Kanten leicht gefast
function slab(pts, w, { holes=[], x=0, bevel=0.0035 } = {}) {
  const shape=trace(new THREE.Shape(),pts);
  for (const h of holes) shape.holes.push(trace(new THREE.Path(),h));
  const b=Math.min(bevel,w*0.3);
  const geo=new THREE.ExtrudeGeometry(shape,{depth:Math.max(0.0005,w-2*b),bevelEnabled:b>0,bevelThickness:b,
    bevelSize:b,bevelOffset:-b,bevelSegments:1,curveSegments:5});
  geo.rotateY(-Math.PI/2); // Umriss-x → z, Ziehrichtung → x
  geo.computeBoundingBox();
  const bb=geo.boundingBox;
  geo.translate(x-(bb.min.x+bb.max.x)/2,0,0);
  return geo;
}

// Gedrehtes Profil um die Laufachse: Punkte [Radius, z] von hinten nach vorn
function tube(prof, seg=14) {
  const geo=new THREE.LatheGeometry(prof.map(([r,z])=>new THREE.Vector2(Math.max(r,0.0002),-z)),seg);
  geo.rotateX(-Math.PI/2);
  return geo;
}

// Lauf mit Mündung und Bohrung
function barrel(g, color, y, z0, z1, r, { tip=0, bore=0.55 } = {}) {
  const rt=r+tip;
  part(g,tube([[0,z0],[r,z0],[r,z1+(tip?0.03:0)],[rt,z1+(tip?0.028:0)],[rt,z1],[r*bore,z1],[r*bore,z1+0.015],[0,z1+0.015]]),color,0,y,0);
}

// Zielfernrohr mit Objektiv-, Okularglocke und Türmen; Mitte des Rohrs auf Höhe y
function scope(g, accent, y, zEye, zObj, r, mountY) {
  const len=zEye-zObj;
  part(g,tube([[0,zEye],[r*1.35,zEye],[r*1.4,zEye-0.012],[r*1.35,zEye-len*0.16],[r,zEye-len*0.28],
    [r,zObj+len*0.3],[r*1.45,zObj+len*0.12],[r*1.5,zObj+0.008],[r*1.45,zObj],[r*1.1,zObj],[r*1.1,zObj+0.01],[0,zObj+0.01]],16),
    '#1d1a28',0,y,0);
  part(g,tube([[r*1.36,zEye-0.004],[r*1.36,zEye-0.016]],16),accent,0,y,0);
  part(g,cyl(r*0.55,r*0.9),'#2a2738',0,y+r*1.2,zObj+len*0.52);
  part(g,cyl(r*0.55,r*0.9).rotateZ(Math.PI/2),'#2a2738',r*1.2,y,zObj+len*0.52);
  for (const z of [zEye-len*0.38,zObj+len*0.4]) {
    part(g,tube([[r*1.18,z+0.012],[r*1.18,z-0.012]],14),steel,0,y,0);
    part(g,slab([[z+0.012,y-r],[z-0.012,y-r],[z-0.014,mountY],[z+0.014,mountY]],r*1.1),steel);
  }
  // Glas vorn
  part(g,new THREE.CircleGeometry(r*1.1,16).rotateY(Math.PI),'#7fb6e0',0,y,zObj+0.006,0,true);
}

// Abzugsbügel mit Abzug; front/back = Lage entlang des Laufs, top = Unterkante des Gehäuses
function guard(g, color, front, back, top, depth=0.045, w=0.026) {
  const t=0.007;
  part(g,slab([[back,top+0.002],[front,top+0.002],[front-0.004,top-depth*0.6,0.012],[front+0.012,top-depth,0.014],[back,top-depth,0.008]],w,
    {holes:[[[back-t,top-0.003],[front+t,top-0.003],[front+t-0.002,top-depth*0.6+t,0.008],[front+t+0.01,top-depth+t,0.008],[back-t,top-depth+t,0.006]]]}),color);
  const m=(front+back)/2;
  part(g,slab([[m+0.004,top],[m-0.006,top],[m-0.002,top-depth*0.5,0.004],[m-0.014,top-depth*0.75],[m-0.004,top-depth*0.72],[m+0.005,top-depth*0.45]],0.01),steel);
}

// Facetten aus blauem Kristall mit einer schmalen Lichtader.
function prism(parts) {
  part(parts,cyl(0.021,0.19),midnight,0,0,0.05,Math.PI/2);
  for (let i=0;i<6;i++) part(parts,cyl(0.023,0.009),gold,0,0,0.129-0.032*i,Math.PI/2);
  part(parts,box(0.115,0.039,0.046),gold,0,0,-0.052);
  const jewel = new THREE.OctahedronGeometry(0.046).scale(0.8,1,1.42);
  part(parts,jewel,'#328ecc',0,0,-0.084);
  const vertices=[], colors=[];
  const profile=[[0,0.031,0.006],[0.12,0.044,0],[0.36,0.034,-0.007],[0.63,0.026,-0.022],[0.73,0.001,-0.048]];
  function point(index,side,edge) {
    const [t,width,curve]=profile[index];
    return [side*(edge?0.001:width*0.52),curve+edge*width,-0.092-t];
  }
  for(const s of [-1,1]) for(const e of [-1,1]) for(let i=0;i<profile.length-1;i++){
    const a=point(i,s,0), b=point(i,s,e), c=point(i+1,s,e), d=point(i+1,s,0);
    for(const v of [a,b,c,a,c,d]) {
      vertices.push(...v);
      const ridge=v===a || v===d;
      colors.push(...(ridge?[0.015,0.41,1.1]:e>0?[0.72,2.1,3.8]:[0.04,1.25,1.75]));
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geo.computeVertexNormals();
  parts[1].push(geo);
}

const MODELS = {
  pistol(g, accent) {
    const slide='#3d3f55', frame='#2a2b38';
    part(g,slab([[0.035,0.012],[0.035,0.076,0.012],[-0.172,0.076,0.01],[-0.198,0.064,0.008],[-0.198,0.012]],0.056),slide);
    part(g,slab([[0.03,0.07],[0.03,0.09,0.005],[-0.165,0.09,0.005],[-0.178,0.07]],0.022),accent);
    for (let i=0;i<5;i++) part(g,box(0.06,0.044,0.004),'#262735',0,0.046,0.026-0.0075*i);
    part(g,slab([[-0.04,0.062],[-0.04,0.077],[-0.1,0.077],[-0.1,0.062]],0.058,{x:0.002}),'#262735');
    barrel(g,steel,0.045,-0.19,-0.206,0.012);
    part(g,slab([[0.03,0.014],[-0.192,0.014],[-0.192,-0.012,0.005],[-0.06,-0.014],[0.03,-0.012]],0.05),frame);
    part(g,slab([[-0.11,-0.012],[-0.19,-0.012],[-0.19,-0.004]],0.052),'#262735');
    guard(g,frame,-0.07,-0.005,-0.01,0.05,0.026);
    part(g,slab([[0.04,-0.006],[0.05,-0.025,0.012],[0.078,-0.142,0.012],[0.018,-0.154,0.012],[-0.012,-0.035,0.01],[-0.006,-0.008]],0.054),frame);
    part(g,slab([[0.033,-0.04],[0.061,-0.13,0.006],[0.03,-0.137,0.006],[0.006,-0.046,0.006]],0.058),'#22232e');
    part(g,slab([[0.083,-0.138],[0.017,-0.15],[0.014,-0.162,0.004],[0.086,-0.15,0.004]],0.056),accent);
    part(g,slab([[0.035,0.056],[0.05,0.066,0.004],[0.053,0.056],[0.042,0.046]],0.012),steel);
  },
  revolver(g, accent) {
    const metal='#3d3b4c', wood='#7a4a32';
    part(g,slab([[0.028,0.072,0.012],[-0.09,0.072],[-0.09,0.04],[-0.08,-0.004],[-0.03,-0.008],[0.008,-0.028],[0.04,-0.02],[0.05,0.03,0.016]],0.046),metal);
    part(g,tube([[0,0.0],[0.034,0.0],[0.042,-0.008],[0.042,-0.072],[0.034,-0.08],[0,-0.08]],12),'#4a4858',0,0.032,0);
    for (let i=0;i<6;i++) {
      const a=i/6*Math.PI*2+Math.PI/6;
      part(g,box(0.012,0.01,0.046).rotateZ(a).translate(Math.cos(a)*0.039,Math.sin(a)*0.039,0),'#2c2a36',0,0.032,-0.04);
    }
    barrel(g,'#2c2a36',0.05,-0.085,-0.31,0.018,{tip:0.003});
    part(g,slab([[-0.085,0.05],[-0.31,0.05],[-0.31,0.032,0.008],[-0.1,0.026,0.012]],0.028),'#2c2a36');
    part(g,slab([[-0.075,0.064],[-0.3,0.064],[-0.31,0.078,0.004],[-0.075,0.08]],0.016),accent);
    part(g,slab([[0.028,0.062],[0.05,0.09,0.005],[0.06,0.084],[0.045,0.056]],0.012),steel);
    guard(g,metal,-0.05,0.0,-0.005,0.045,0.022);
    part(g,slab([[0.0,-0.012],[0.045,-0.018,0.012],[0.082,-0.128,0.02],[0.062,-0.152,0.014],[0.02,-0.14,0.01],[0.008,-0.06,0.01]],0.054),wood);
    part(g,slab([[0.07,-0.13],[0.062,-0.152,0.006],[0.04,-0.15],[0.05,-0.127]],0.056),gold);
  },
  smg(g, accent) {
    const body='#34364a', dark='#20212b';
    part(g,slab([[0.075,0.0],[0.075,0.058,0.018],[0.055,0.078,0.012],[-0.2,0.078,0.012],[-0.218,0.06,0.01],[-0.218,0.0]],0.066),body);
    part(g,slab([[0.04,0.074],[0.04,0.092,0.003],[-0.17,0.092,0.003],[-0.17,0.074]],0.032),accent);
    for (let i=0;i<9;i++) part(g,box(0.034,0.004,0.008),dark,0,0.093,0.03-0.024*i);
    part(g,slab([[-0.2,0.06,0.012],[-0.355,0.054,0.012],[-0.36,0.004,0.01],[-0.2,-0.008]],0.072),dark);
    for (let i=0;i<4;i++) part(g,slab([[-0.24-0.028*i,0.042],[-0.252-0.028*i,0.042],[-0.252-0.028*i,0.012],[-0.24-0.028*i,0.012]],0.076),'#15161d');
    barrel(g,steel,0.035,-0.35,-0.44,0.012,{tip:0.004});
    part(g,slab([[-0.37,0.035],[-0.39,0.035],[-0.388,0.075,0.006],[-0.372,0.075,0.006]],0.03,{holes:[[[-0.375,0.05],[-0.385,0.05],[-0.385,0.066],[-0.375,0.066]]]}),body);
    part(g,slab([[-0.09,0.004],[-0.142,0.004],[-0.155,-0.06],[-0.18,-0.15,0.01],[-0.15,-0.162,0.01],[-0.125,-0.07],[-0.11,-0.004]],0.034),dark);
    part(g,slab([[-0.085,0.004],[-0.148,0.004],[-0.152,-0.03,0.006],[-0.088,-0.03,0.006]],0.044),body);
    guard(g,body,-0.04,0.02,0.0,0.044,0.026);
    part(g,slab([[0.02,0.0],[0.062,0.0],[0.088,-0.11,0.012],[0.052,-0.122,0.012],[0.024,-0.03]],0.048),'#2a2b38');
    for (const y of [0.06,0.0]) part(g,tube([[0.006,0.07],[0.006,0.31]],8),steel,0.028,y,0), part(g,tube([[0.006,0.07],[0.006,0.31]],8),steel,-0.028,y,0);
    part(g,slab([[0.295,0.078,0.01],[0.318,0.078,0.012],[0.318,-0.02,0.012],[0.295,-0.02,0.01]],0.074),'#2a2b38');
  },
  shotgun(g, accent) {
    const metal='#3a3c50', wood='#8a5a3c';
    part(g,slab([[0.17,-0.03],[0.17,0.05,0.02],[0.15,0.066,0.01],[-0.1,0.066,0.01],[-0.11,0.05],[-0.11,-0.03]],0.058),metal);
    part(g,slab([[0.12,0.062],[0.12,0.0775,0.004],[-0.1,0.0775,0.004],[-0.1,0.062]],0.02),accent);
    part(g,slab([[0.02,0.03],[-0.06,0.03],[-0.06,0.054,0.004],[0.02,0.054,0.004]],0.06,{x:0.002}),'#26283a');
    barrel(g,'#2f3040',0.035,-0.1,-0.745,0.019,{bore:0.7});
    part(g,tube([[0,-0.1],[0.016,-0.1],[0.016,-0.64],[0.019,-0.646],[0.019,-0.67],[0.012,-0.675],[0,-0.675]],12),'#2f3040',0,-0.008,0);
    for (const z of [-0.43,-0.62]) part(g,slab([[z+0.01,0.03],[z-0.01,0.03],[z-0.01,-0.004],[z+0.01,-0.004]],0.026),'#2f3040');
    part(g,tube([[0.024,-0.14],[0.031,-0.15],[0.032,-0.37],[0.026,-0.38]],14).scale(1,1.12,1),wood,0,-0.006,0);
    for (let i=0;i<7;i++) part(g,tube([[0.033,-0.175-0.026*i],[0.033,-0.183-0.026*i]],14).scale(1,1.12,1),'#6a4129',0,-0.006,0);
    guard(g,metal,0.03,0.1,-0.03,0.045,0.026);
    part(g,slab([[0.165,0.05],[0.21,0.04,0.02],[0.53,0.055],[0.56,0.06,0.006],[0.565,-0.11,0.006],[0.53,-0.115],[0.27,-0.04,0.05],[0.21,-0.075,0.02],[0.17,-0.068,0.01],[0.165,-0.03]],0.052),wood);
    part(g,slab([[0.56,0.06,0.006],[0.585,0.062,0.008],[0.59,-0.115,0.008],[0.565,-0.112]],0.056),'#22232e');
  },
  autoshotgun(g, accent) {
    const body='#383a4e', dark='#20212b';
    part(g,slab([[0.16,-0.035],[0.16,0.058,0.016],[0.14,0.08,0.012],[-0.21,0.08,0.012],[-0.225,0.06,0.01],[-0.225,-0.035,0.008]],0.08),body);
    part(g,slab([[0.12,0.078],[0.12,0.095,0.003],[-0.15,0.095,0.003],[-0.15,0.078]],0.034),accent);
    for (let i=0;i<11;i++) part(g,box(0.036,0.004,0.008),dark,0,0.096,0.105-0.024*i);
    part(g,tube([[0.024,-0.22],[0.034,-0.225],[0.034,-0.47],[0.024,-0.48]],12),'#2f3040',0,0.035,0);
    for (let i=0;i<5;i++) part(g,slab([[-0.25-0.045*i,0.05],[-0.275-0.045*i,0.05],[-0.275-0.045*i,0.02],[-0.25-0.045*i,0.02]],0.07),'#15161d');
    barrel(g,'#2f3040',0.035,-0.47,-0.58,0.019);
    part(g,tube([[0.026,-0.55],[0.026,-0.6]],10),'#2f3040',0,0.035,0);
    for (let i=0;i<2;i++) part(g,box(0.06,0.008,0.01),'#15161d',0,0.035,-0.565-0.018*i);
    // Trommelmagazin quer zur Waffe
    part(g,tube([[0,0.04],[0.068,0.04],[0.076,0.03],[0.076,-0.03],[0.068,-0.04],[0,-0.04]],18).rotateY(Math.PI/2),dark,0,-0.12,-0.1);
    part(g,tube([[0,0.043],[0.03,0.043],[0.03,-0.043],[0,-0.043]],10).rotateY(Math.PI/2),accent,0,-0.12,-0.1);
    part(g,slab([[-0.07,-0.03],[-0.13,-0.03],[-0.13,-0.06],[-0.07,-0.06]],0.05),dark);
    guard(g,body,0.06,0.13,-0.035,0.045,0.028);
    part(g,slab([[0.12,-0.035],[0.16,-0.035],[0.19,-0.15,0.012],[0.15,-0.162,0.012],[0.124,-0.05]],0.05),'#2a2b38');
    part(g,slab([[0.16,0.06],[0.43,0.055,0.012],[0.45,0.04],[0.45,-0.1,0.01],[0.42,-0.105],[0.32,-0.06,0.03],[0.2,-0.035],[0.16,-0.035]],0.056,
      {holes:[[[0.235,0.035],[0.37,0.033,0.015],[0.385,-0.02,0.015],[0.29,-0.012,0.02]]]}),body);
    part(g,slab([[0.445,0.056,0.008],[0.465,0.056,0.008],[0.465,-0.106,0.008],[0.445,-0.106]],0.06),dark);
  },
  rifle(g, accent) {
    const body='#2f3a4f', dark='#1e2230';
    part(g,slab([[0.12,0.012],[0.12,0.07,0.01],[0.1,0.086],[-0.18,0.086],[-0.18,0.012]],0.062),body);
    part(g,slab([[0.11,0.082],[0.11,0.098,0.003],[-0.17,0.098,0.003],[-0.17,0.082]],0.036),accent);
    for (let i=0;i<12;i++) part(g,box(0.038,0.005,0.009),dark,0,0.1,0.1-0.023*i);
    part(g,slab([[-0.02,0.028],[-0.02,0.06],[-0.09,0.06],[-0.09,0.028]],0.064,{x:0.002}),dark);
    part(g,tube([[0,0.015],[0.012,0.015],[0.012,-0.012],[0,-0.012]],10).rotateZ(Math.PI/2),dark,0.04,0.06,0.07);
    part(g,slab([[0.12,0.012],[0.12,-0.02,0.008],[0.08,-0.036],[-0.15,-0.036,0.008],[-0.17,0.012]],0.058),body);
    // Handschutz achteckig mit Kühlschlitzen
    part(g,tube([[0.028,-0.18],[0.036,-0.19],[0.036,-0.45],[0.028,-0.46]],8).rotateZ(Math.PI/8),body,0,0.045,0);
    for (let i=0;i<6;i++) part(g,slab([[-0.21-0.04*i,0.056],[-0.235-0.04*i,0.056],[-0.235-0.04*i,0.034],[-0.21-0.04*i,0.034]],0.076),'#15161d');
    barrel(g,dark,0.04,-0.45,-0.59,0.011);
    part(g,tube([[0.016,-0.59],[0.016,-0.65],[0.01,-0.65],[0.01,-0.64],[0,-0.64]],10),dark,0,0.04,0);
    for (let i=0;i<3;i++) part(g,box(0.034,0.005,0.012),'#15161d',0,0.04,-0.605-0.014*i);
    part(g,slab([[-0.5,0.03],[-0.53,0.03],[-0.52,0.1,0.006],[-0.51,0.1,0.006]],0.018),dark);
    part(g,slab([[-0.06,-0.035],[-0.125,-0.035],[-0.142,-0.11],[-0.17,-0.2,0.008],[-0.122,-0.214,0.008],[-0.1,-0.12]],0.036),dark);
    part(g,slab([[-0.17,-0.2],[-0.122,-0.214],[-0.12,-0.224,0.004],[-0.174,-0.21,0.004]],0.04),accent);
    guard(g,body,0.0,0.07,-0.036,0.04,0.026);
    part(g,slab([[0.06,-0.035],[0.1,-0.035],[0.13,-0.15,0.012],[0.09,-0.162,0.012],[0.066,-0.05]],0.046),dark);
    part(g,tube([[0,0.12],[0.017,0.12],[0.017,0.31],[0,0.31]],12),dark,0,0.038,0);
    part(g,slab([[0.2,0.072,0.01],[0.385,0.075,0.012],[0.39,-0.085,0.008],[0.36,-0.09],[0.27,-0.02,0.03],[0.2,0.0]],0.058,
      {holes:[[[0.25,0.01],[0.33,0.012,0.008],[0.34,-0.035,0.012],[0.3,-0.03]]]}),body);
    part(g,slab([[0.385,0.075,0.006],[0.405,0.075,0.008],[0.405,-0.09,0.008],[0.39,-0.086]],0.062),'#22232e');
  },
  lmg(g, accent) {
    const body='#2e3445', dark='#1b1f2a';
    part(g,slab([[0.14,-0.04],[0.14,0.08,0.015],[0.12,0.1],[-0.21,0.1,0.01],[-0.22,0.08],[-0.22,-0.04,0.01]],0.086),body);
    part(g,slab([[0.1,0.096],[0.1,0.115,0.004],[-0.16,0.115,0.004],[-0.17,0.096]],0.06),accent);
    for (let i=0;i<10;i++) part(g,box(0.03,0.005,0.009),dark,0,0.117,0.07-0.024*i);
    part(g,tube([[0.03,-0.21],[0.04,-0.22],[0.04,-0.38],[0.03,-0.39]],10),body,0,0.035,0);
    part(g,slab([[-0.38,0.07],[-0.6,0.07,0.01],[-0.6,0.045],[-0.38,0.045]],0.046),'#3a4152');
    for (let i=0;i<5;i++) part(g,slab([[-0.4-0.04*i,0.066],[-0.42-0.04*i,0.066],[-0.42-0.04*i,0.052],[-0.4-0.04*i,0.052]],0.05),'#15161d');
    barrel(g,dark,0.045,-0.38,-0.83,0.016,{tip:0.004});
    part(g,tube([[0.006,-0.39],[0.008,-0.7],[0,-0.7]],8),dark,0,0.008,0);
    part(g,slab([[-0.24,0.1],[-0.36,0.1,0.012],[-0.36,0.06],[-0.34,0.06],[-0.34,0.086],[-0.26,0.086],[-0.26,0.06],[-0.24,0.06]],0.02),dark);
    // Munitionskasten links, Gurt ins Gehäuse
    part(g,slab([[-0.02,-0.03],[-0.16,-0.03],[-0.165,-0.17,0.012],[-0.015,-0.17,0.012]],0.075,{x:0.036}),'#4a3b2a');
    part(g,slab([[-0.035,-0.06],[-0.145,-0.06],[-0.145,-0.09],[-0.035,-0.09]],0.08,{x:0.036}),'#3a2d20');
    for (let i=0;i<4;i++) part(g,tube([[0.0055,-0.002],[0.0055,-0.022],[0.003,-0.03],[0,-0.032]],8).rotateY(Math.PI/2),brass,0.04-0.014*i,0.02+0.008*i,-0.06);
    guard(g,body,0.03,0.1,-0.04,0.042,0.028);
    part(g,slab([[0.09,-0.04],[0.13,-0.04],[0.16,-0.155,0.012],[0.12,-0.165,0.012],[0.095,-0.055]],0.05),dark);
    part(g,slab([[0.14,0.08,0.01],[0.42,0.06,0.012],[0.43,0.04],[0.43,-0.1,0.01],[0.4,-0.105],[0.3,-0.055,0.02],[0.14,-0.03]],0.06,
      {holes:[[[0.2,0.045],[0.36,0.035,0.012],[0.37,-0.03,0.014],[0.28,-0.02,0.015],[0.2,-0.0]]]}),body);
    part(g,slab([[0.43,0.06,0.006],[0.45,0.06,0.008],[0.45,-0.106,0.008],[0.43,-0.1]],0.064),'#22232e');
    for (const s of [-1,1]) {
      part(g,cyl(0.0065,0.2,8),dark,s*0.03,-0.075,-0.74,0.35);
      part(g,new THREE.SphereGeometry(0.011,8,6),dark,s*0.03,-0.168,-0.774);
    }
    part(g,tube([[0.02,-0.72],[0.02,-0.75]],10),dark,0,0.025,0);
  },
  dmr(g, accent) {
    const metal='#3a3346', wood='#6e4a33';
    part(g,slab([[0.11,0.01],[0.11,0.07,0.012],[0.09,0.08],[-0.16,0.08,0.008],[-0.17,0.06],[-0.17,0.01]],0.056),metal);
    part(g,slab([[0.09,0.076],[0.09,0.09,0.003],[-0.14,0.09,0.003],[-0.14,0.076]],0.03),accent);
    part(g,slab([[0.02,0.03],[-0.07,0.03],[-0.07,0.058,0.004],[0.02,0.058,0.004]],0.058,{x:0.002}),'#26222f');
    part(g,tube([[0.006,0.0],[0.006,0.035],[0,0.035]],8).rotateY(Math.PI/2).translate(0.045,0.06,0.04),steel);
    part(g,new THREE.SphereGeometry(0.011,8,6),steel,0.08,0.06,0.04);
    barrel(g,'#1d1a28',0.04,-0.16,-0.86,0.013);
    part(g,tube([[0.019,-0.83],[0.019,-0.9],[0.011,-0.9],[0.011,-0.89],[0,-0.89]],10),'#1d1a28',0,0.04,0);
    for (let i=0;i<3;i++) part(g,box(0.042,0.006,0.012),'#15161d',0,0.04,-0.85-0.016*i);
    // Holzschaft über die ganze Länge mit Pistolengriff
    part(g,slab([[-0.5,0.035],[-0.5,0.005,0.01],[-0.17,-0.02],[0.0,-0.02],[0.05,-0.03,0.02],[0.09,-0.13,0.012],[0.13,-0.13,0.015],[0.14,-0.04,0.03],
      [0.48,-0.11,0.01],[0.52,-0.11],[0.52,0.07,0.008],[0.2,0.065,0.03],[0.11,0.03],[-0.17,0.03]],0.058),wood);
    part(g,slab([[0.52,0.07,0.006],[0.54,0.07,0.008],[0.54,-0.112,0.008],[0.52,-0.11]],0.062),'#22232e');
    part(g,slab([[-0.04,-0.02],[-0.1,-0.02],[-0.104,-0.11,0.006],[-0.044,-0.11,0.006]],0.04),'#1d1a28');
    guard(g,metal,0.0,0.06,-0.02,0.04,0.024);
    for (let i=0;i<6;i++) part(g,box(0.062,0.002,0.006),'#5a3b28',0,-0.005,-0.24-0.035*i);
    scope(g,accent,0.13,0.08,-0.2,0.022,0.09);
  },
  sniper(g, accent) {
    const body='#3b3350', dark='#1d1a28';
    part(g,tube([[0,0.13],[0.03,0.13],[0.034,0.11],[0.034,-0.15],[0.028,-0.16],[0,-0.16]],14),body,0,0.04,0);
    part(g,slab([[0.11,0.068],[0.11,0.084,0.003],[-0.15,0.084,0.003],[-0.15,0.068]],0.03),accent);
    part(g,slab([[0.04,0.035],[-0.06,0.035],[-0.06,0.065,0.004],[0.04,0.065,0.004]],0.07,{x:0.002}),'#29233a');
    part(g,tube([[0.0065,0.0],[0.0065,0.05],[0,0.05]],8).rotateY(Math.PI/2).translate(0.03,0.055,0.08),steel);
    part(g,new THREE.SphereGeometry(0.014,8,6),steel,0.083,0.05,0.085);
    // Lauf mit Kanneluren und Mündungsbremse
    part(g,tube([[0,-0.15],[0.021,-0.15],[0.016,-0.4],[0.014,-1.0],[0,-1.0]],12),dark,0,0.04,0);
    for (let i=0;i<6;i++) {
      const a=i/6*Math.PI*2;
      part(g,box(0.004,0.004,0.32).translate(Math.cos(a)*0.0165,Math.sin(a)*0.0165,0),'#120f1a',0,0.04,-0.62);
    }
    part(g,tube([[0.012,-0.99],[0.024,-1.0],[0.024,-1.1],[0.018,-1.105],[0.009,-1.105],[0.009,-1.095],[0,-1.095]],12),dark,0,0.04,0);
    for (let i=0;i<3;i++) part(g,box(0.054,0.01,0.014),'#120f1a',0,0.04,-1.02-0.025*i);
    // Chassis mit Lochschaft, Wangenauflage und Vorderschaft
    part(g,slab([[-0.52,0.03],[-0.54,0.005,0.012],[-0.52,-0.03,0.01],[-0.15,-0.035],[0.0,-0.035],[0.05,-0.04,0.02],[0.08,-0.14,0.012],[0.12,-0.14,0.015],
      [0.13,-0.05,0.02],[0.36,-0.05,0.02],[0.46,-0.13,0.01],[0.5,-0.13],[0.5,0.07,0.01],[0.42,0.075,0.01],[0.36,0.06,0.02],[0.15,0.03],[-0.15,0.025]],0.062,
      {holes:[[[0.2,0.005],[0.33,0.005,0.012],[0.33,-0.025,0.01],[0.2,-0.025,0.01]]]}),body);
    part(g,slab([[0.5,0.07,0.006],[0.525,0.07,0.008],[0.525,-0.132,0.008],[0.5,-0.13]],0.066),'#22232e');
    part(g,slab([[-0.04,-0.035],[-0.09,-0.035],[-0.092,-0.085,0.006],[-0.04,-0.085,0.006]],0.042),dark);
    guard(g,body,0.005,0.07,-0.035,0.04,0.026);
    for (const s of [-1,1]) part(g,tube([[0.006,-0.42],[0.006,-0.62],[0,-0.625]],8),dark,s*0.02,-0.03,0);
    scope(g,accent,0.14,0.1,-0.3,0.026,0.084);
  },
  rocket(g, accent) {
    // Phönix-Panzerfaust: Rohr über der Schulter, Gefechtskopf vorn, Griffe und Klappvisier.
    // Das Rohr ragt nach hinten über die Schulter hinaus (z > 0).
    const olive='#3a4a3c', dark='#262b24';
    part(g,tube([[0.05,0.36],[0.064,0.34],[0.062,0.3],[0.062,-0.66],[0.069,-0.67],[0.069,-0.72],[0.05,-0.72]],16),olive,0,0.02,0);
    part(g,tube([[0.045,0.33],[0.074,0.36],[0.09,0.47],[0.082,0.475],[0.068,0.42],[0.05,0.38],[0.04,0.37]],16),dark,0,0.02,0);
    for (const z of [0.24,-0.55]) part(g,tube([[0.066,z+0.02],[0.066,z-0.02]],16),dark,0,0.02,0);
    // Gefechtskopf: rote Spitze mit goldenem Ring
    part(g,tube([[0.05,-0.71],[0.07,-0.73],[0.094,-0.79],[0.097,-0.85],[0.09,-0.9],[0.065,-0.97],[0.03,-1.04],[0.01,-1.07],[0,-1.075]],16),'#c8402a',0,0.02,0);
    part(g,tube([[0.099,-0.852],[0.099,-0.878]],16),gold,0,0.02,0);
    for (let i=0;i<4;i++) {
      const a=i/4*Math.PI*2+Math.PI/4;
      part(g,slab([[-0.73,0.0],[-0.66,0.0],[-0.72,0.035],[-0.75,0.035]],0.006).translate(0,0.06,0).rotateZ(a),'#b8382a',0,0.02,0);
    }
    // Griffe, Abzug und Schulterpolster
    part(g,slab([[0.02,-0.03],[-0.03,-0.03],[-0.02,-0.15,0.012],[0.025,-0.16,0.012],[0.03,-0.05]],0.05),'#2a2b38');
    guard(g,'#2a2b38',-0.075,-0.02,-0.035,0.04,0.024);
    part(g,slab([[-0.28,-0.03],[-0.32,-0.03],[-0.31,-0.14,0.012],[-0.275,-0.145,0.012]],0.045),'#2a2b38');
    part(g,slab([[0.06,-0.04],[0.28,-0.04],[0.28,-0.065,0.012],[0.06,-0.065,0.012]],0.09),'#6e4a33');
    // Klappvisier und Seltenheitsstreifen
    part(g,slab([[-0.37,0.07],[-0.39,0.07],[-0.388,0.11,0.004],[-0.372,0.11,0.004]],0.02),steel);
    part(g,slab([[0.2,0.074],[-0.4,0.074],[-0.4,0.09,0.004],[0.2,0.09,0.004]],0.04),accent);
  },
};

// Ablauf des Repetierens (t = 0 … 1 über BOLT_TIME): Hand zum Kammerstängel, hoch, zurück (Hülse fliegt),
// vor, runter, Hand zurück an den Griff. Rückgabe: Hand am Stängel (0–1), Drehung (0–1), Weg (0–1), Waffe gekippt (0–1)
export const BOLT_TIME = 0.95;
export function boltPhase(t) {
  const s = THREE.MathUtils.smoothstep;
  if (t <= 0 || t >= 1) return { hand: 0, lift: 0, pull: 0, tilt: 0 };
  const hand = s(t, 0, 0.16) * (1 - s(t, 0.78, 0.97));
  const lift = s(t, 0.14, 0.3) * (1 - s(t, 0.62, 0.76));
  const pull = s(t, 0.3, 0.44) * (1 - s(t, 0.48, 0.62));
  const tilt = s(t, 0, 0.2) * (1 - s(t, 0.75, 1));
  return { hand, lift, pull, tilt };
}

// Kammerstängel am Modell bewegen (Ich-Sicht und Figur); bolt = gun.userData.bolt
export function poseBolt(bolt, p) {
  if (!bolt) return;
  bolt.pivot.rotation.z = bolt.lift * p.lift;
  bolt.pivot.position.set(bolt.axis[0], bolt.axis[1], bolt.pull * p.pull);
}

// ---- Echte Modelle ----------------------------------------------------------------------------------------
const BASE = import.meta.env?.BASE_URL || '/';
const models = new Map(); // id → { scene, flankX, ringR }
let epoch = 0;
let loading = null;
let envMap = null;

// Wie oft schon neue Modelle eingetroffen sind. Wer Waffen zwischenspeichert, baut sie neu, wenn sich der Wert ändert.
export function weaponModelEpoch() {
  return epoch;
}

// Haltung je Waffe: echte Modelle haben eigene Griff- und Stützpunkte
export function holdOf(id) {
  return (models.has(id) && REAL[id]) || HOLD[id];
}

// Visier je Waffe für die Ich-Sicht (null = Werte aus viewmodel.js für die prozeduralen Modelle)
export function sightMount(id) {
  return (models.has(id) && REAL[id]?.mount) || null;
}

// Außenkante des Modells, von außen angepeilt: Flanke an der Stelle des Sternmotivs (x) und Lauf an den
// Stellen der Leuchtringe (größter Abstand von der Seele aus acht Richtungen)
const ray = new THREE.Raycaster();
function measure(scene, R) {
  const short = !R.pose || R.short; // Kurzwaffen: Ringe dicht an der Mündung
  scene.updateMatrixWorld(true);
  const hit = (from, dir) => {
    ray.set(from, dir);
    return ray.intersectObject(scene, true)[0]?.point || null;
  };
  const [fy, fz] = R.flank;
  let flankX = 0;
  for (const sign of [-1, 1]) {
    const p = hit(new THREE.Vector3(sign * 0.5, fy, fz), new THREE.Vector3(-sign, 0, 0));
    if (p) flankX = Math.max(flankX, Math.abs(p.x));
  }
  const rings = [0, 1, 2].map((j) => {
    const z = R.muzzle + (short ? 0.01 + 0.016 * j : 0.035 + 0.045 * j);
    const d8 = [];
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const d = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
      const p = hit(new THREE.Vector3(0, R.bore, z).addScaledVector(d, 0.25), d.clone().negate());
      if (p) d8.push(Math.hypot(p.x, p.y - R.bore));
    }
    // Median der Treffer (Korn oben oder Auszieherstange unten sollen den Ring nicht aufblähen)
    d8.sort((a, b) => a - b);
    const r = d8.length ? d8[Math.floor(d8.length / 2)] : 0.01;
    return [z, Math.min(0.06, Math.max(0.008, r)) + 0.002];
  });
  return { flankX: flankX || 0.03, rings };
}

// Lädt alle Waffenmodelle (einmal). Metall braucht eine Umgebung zum Spiegeln: ein kleines Studiolicht,
// nur für die Waffen. Scheitert eine Datei, bleibt für diese Waffe das prozedurale Modell.
export function loadWeaponModels(renderer, onProgress) {
  if (loading) return loading;
  const pmrem = new THREE.PMREMGenerator(renderer);
  envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const ids = Object.keys(REAL);
  let done = 0;
  // surfaces.js erst hier holen (dynamisch), damit Server-Tests weapons.js ohne Texturliste laden können
  loading = import('./surfaces.js').then(({ ktx2Loader }) => {
    const ktx2 = ktx2Loader();
    if (ktx2) loader.setKTX2Loader(ktx2);
  }).then(() => Promise.all(ids.map((id) => loader.loadAsync(`${BASE}models/weapons/${id}.glb`).then((gltf) => {
    const scene = gltf.scene;
    scene.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry.userData.shared = true; // gehört dem Zwischenspeicher, nicht der einzelnen Waffe
      const m = o.material;
      m.envMap = envMap;
      m.envMapIntensity = 0.85;
      m.userData.shared = true;
      if (m.transparent) m.depthWrite = false;
    });
    const measured = measure(scene, REAL[id]);
    if (REAL[id].bolt) splitBolt(scene, REAL[id].bolt);
    for (const key of ['mag', 'cyl', 'warhead']) if (REAL[id][key]) splitParts(scene, REAL[id][key].box, `kumo-${key}`);
    models.set(id, { scene, ...measured });
  }).catch((err) => {
    console.warn(`Waffenmodell ${id} nicht geladen:`, err?.message || err);
  }).finally(() => onProgress?.(++done / ids.length))))).then(() => {
    epoch++;
  });
  return loading;
}

// Kammerstängel aus dem Modell lösen: alle Dreiecke, die ganz in der Kiste liegen, wandern in eigene Netze unter
// einem Drehpunkt auf der Verschlussachse. Dazu ein Verschlusszylinder, der beim Zurückziehen hinten aus dem
// Gehäuse kommt (geschlossen steckt er unsichtbar darin).
function splitBolt(scene, B) {
  const [x0, x1, y0, y1, z0, z1] = B.box;
  const pivot = new THREE.Group();
  pivot.name = 'kumo-bolt';
  pivot.position.set(B.axis[0], B.axis[1], 0);
  const meshes = [];
  scene.updateMatrixWorld(true);
  scene.traverse((o) => { if (o.isMesh && o.geometry.index) meshes.push(o); });
  const v = new THREE.Vector3(), n = new THREE.Vector3();
  const inside = (p) => p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1 && p.z > z0 && p.z < z1;
  for (const o of meshes) {
    const geo = o.geometry, idx = geo.index, pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    const nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
    const keep = [], P = [], N = [], U = [];
    for (let i = 0; i < idx.count; i += 3) {
      const tri = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)];
      if (!tri.every((k) => inside(v.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld)))) {
        keep.push(...tri);
        continue;
      }
      for (const k of tri) {
        v.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld).sub(pivot.position);
        P.push(v.x, v.y, v.z);
        if (nor) {
          n.fromBufferAttribute(nor, k).applyMatrix3(nm).normalize();
          N.push(n.x, n.y, n.z);
        }
        if (uv) U.push(uv.getX(k), uv.getY(k));
      }
    }
    if (!P.length) continue;
    geo.setIndex(keep);
    const part = new THREE.BufferGeometry();
    part.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    if (N.length) part.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    else part.computeVertexNormals();
    if (U.length) part.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    part.userData.shared = true;
    pivot.add(new THREE.Mesh(part, o.material));
  }
  const steel = new THREE.MeshStandardMaterial({ color: '#8c8f96', metalness: 0.85, roughness: 0.32, envMap, envMapIntensity: 0.85 });
  steel.userData.shared = true;
  const body = new THREE.CylinderGeometry(0.0085, 0.0085, 0.085, 14).rotateX(Math.PI / 2).translate(0, 0, -0.045);
  body.userData.shared = true;
  pivot.add(new THREE.Mesh(body, steel));
  scene.add(pivot);
}

// Nachladen: Magazin, Revolvertrommel oder Rakete als eigenes Teil. Genommen werden ganze zusammenhängende
// Stücke des Modells (Ecken mit gleicher Lage gelten als verbunden), die vollständig in box [x0,x1,y0,y1,z0,z1]
// liegen. Der Drehpunkt sitzt oben mittig auf dem Teil (dort, wo ein Magazin im Schacht steckt).
function splitParts(scene, box, name) {
  const [x0, x1, y0, y1, z0, z1] = box;
  const meshes = [];
  scene.updateMatrixWorld(true);
  scene.traverse((o) => { if (o.isMesh && o.geometry.index) meshes.push(o); });
  const v = new THREE.Vector3(), n = new THREE.Vector3();
  const picked = []; // [Netz, Dreiecke (Eckindizes)]
  const all = new THREE.Box3();
  for (const o of meshes) {
    const geo = o.geometry, idx = geo.index, pos = geo.attributes.position;
    const par = new Int32Array(pos.count).map((_, i) => i);
    const root = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    const join = (a, b) => { a = root(a); b = root(b); if (a !== b) par[a] = b; };
    const seen = new Map();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const k = `${v.x.toFixed(5)},${v.y.toFixed(5)},${v.z.toFixed(5)}`;
      if (seen.has(k)) join(i, seen.get(k)); else seen.set(k, i);
    }
    for (let i = 0; i < idx.count; i += 3) { join(idx.getX(i), idx.getX(i + 1)); join(idx.getX(i), idx.getX(i + 2)); }
    const bounds = new Map();
    for (let i = 0; i < pos.count; i++) {
      const r = root(i);
      let b = bounds.get(r);
      if (!b) bounds.set(r, b = new THREE.Box3());
      b.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld));
    }
    const e = 0.001;
    const inside = new Set([...bounds].filter(([, b]) => b.min.x > x0 - e && b.max.x < x1 + e && b.min.y > y0 - e
      && b.max.y < y1 + e && b.min.z > z0 - e && b.max.z < z1 + e).map(([r, b]) => (all.union(b), r)));
    if (!inside.size) continue;
    const keep = [], take = [];
    for (let i = 0; i < idx.count; i += 3) {
      const tri = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)];
      (inside.has(root(tri[0])) ? take : keep).push(...tri);
    }
    geo.setIndex(keep);
    picked.push([o, take]);
  }
  if (!picked.length) return;
  const pivot = new THREE.Group();
  pivot.name = name;
  pivot.position.set((all.min.x + all.max.x) / 2, all.max.y, (all.min.z + all.max.z) / 2);
  for (const [o, take] of picked) {
    const geo = o.geometry, pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    const nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
    const P = [], N = [], U = [];
    for (const k of take) {
      v.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld).sub(pivot.position);
      P.push(v.x, v.y, v.z);
      if (nor) {
        n.fromBufferAttribute(nor, k).applyMatrix3(nm).normalize();
        N.push(n.x, n.y, n.z);
      }
      if (uv) U.push(uv.getX(k), uv.getY(k));
    }
    const part = new THREE.BufferGeometry();
    part.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    if (N.length) part.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    else part.computeVertexNormals();
    if (U.length) part.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    part.userData.shared = true;
    pivot.add(new THREE.Mesh(part, o.material));
  }
  pivot.userData.size = all.getSize(new THREE.Vector3());
  scene.add(pivot);
}

function createRealMesh(id, rarity) {
  const M = models.get(id), R = REAL[id];
  const tier = weaponStats(id, rarity).rarity;
  const accent = RARITY_COLORS[tier];
  const group = new THREE.Group();
  group.userData.rarity = tier;
  const model = M.scene.clone(true);
  model.traverse((o) => {
    if (o.isMesh && !o.userData.isOutline) addOutline(o, 0.0016);
  });
  group.add(model);
  // Seltenheit: kleines lackiertes Sternmotiv auf beiden Flanken, ab Episch leuchtende Ringe am Lauf,
  // Legendär zusätzlich ein Kristall auf dem Motiv
  const g = [[], []], rings = [[], []];
  const glow = new THREE.Color(accent).multiplyScalar(tier === 3 ? 2.6 : 2.2);
  const [fy, fz] = R.flank, size = R.flank[2] * 0.7;
  const h = 0.087 * size, l = 0.24 * size;
  for (const sign of [-1, 1]) {
    const x = sign * (M.flankX + 0.002);
    part(g, slab([[fz + l / 2, fy - h / 2], [fz + l / 2, fy + h / 2, 0.01 * size], [fz - l / 2, fy + h / 2, 0.01 * size], [fz - l / 2, fy - h / 2]], 0.004, { x, bevel: 0.0015 }), midnight);
    part(g, slab([[fz + l / 2 - 0.006, fy + h / 2 - 0.01 * size], [fz - l / 2 + 0.006, fy + h / 2 - 0.01 * size], [fz - l / 2 + 0.006, fy + h / 2 - 0.016 * size], [fz + l / 2 - 0.006, fy + h / 2 - 0.016 * size]], 0.006, { x, bevel: 0.001 }), accent);
    const sz = fz + 0.021 * size;
    part(g, new THREE.BoxGeometry(0.006, 0.045 * size, 0.045 * size), gold, x + sign * 0.002, fy - 0.004 * size, sz, Math.PI / 4);
    part(g, new THREE.BoxGeometry(0.005, 0.026 * size, 0.026 * size), glow, x + sign * 0.003, fy - 0.004 * size, sz, Math.PI / 4, true);
    for (let j = 0; j < 3; j++) part(g, new THREE.BoxGeometry(0.004, 0.046 * size, 0.008 * size), glow, x + sign * 0.003, fy - 0.01 * size, sz - (0.06 + 0.022 * j) * size, -0.36, true);
  }
  if (tier >= 2) {
    // Panzerfaust: die Ringe sitzen auf der Rakete und gehen mit ihr (Nachladen)
    for (let j = 0; j < tier; j++) {
      const [z, r] = M.rings[j];
      part(R.warhead ? rings : g, tube([[r, z + 0.005], [r, z - 0.005]], 14), glow, 0, R.bore, 0, 0, true);
    }
    if (tier === 3) part(g, new THREE.OctahedronGeometry(0.02 * Math.max(size, 0.7)).scale(0.6, 1, 1), glow, M.flankX + 0.01, fy - 0.004 * size, fz + 0.021 * size, 0, true);
  }
  g.forEach((list, i) => {
    if (!list.length) return;
    const geometry = mergeGeometries(list);
    list.forEach((geo) => geo.dispose());
    const mesh = new THREE.Mesh(geometry, i ? luminous : enamel);
    mesh.userData.keepPaint = true; // Seltenheitsmotiv bleibt bei Skins in seinen Farben
    if (!i) addOutline(mesh, 0.0012);
    group.add(mesh);
  });
  const head = rings[1].length && model.getObjectByName('kumo-warhead');
  if (rings[1].length) {
    const geometry = mergeGeometries(rings[1]);
    rings[1].forEach((geo) => geo.dispose());
    const mesh = new THREE.Mesh(geometry, luminous);
    if (head) mesh.position.copy(head.position).negate();
    (head || group).add(mesh);
  }
  group.userData.muzzle = new THREE.Vector3(0, R.bore, R.muzzle);
  const pivot = R.bolt && model.getObjectByName('kumo-bolt');
  if (pivot) group.userData.bolt = { pivot, ...R.bolt };
  // Nachladen: abnehmbares Teil (Magazin, Trommel, Rakete) mit Ruhelage
  for (const key of ['mag', 'cyl', 'warhead']) {
    const p = R[key] && model.getObjectByName(`kumo-${key}`);
    if (p) group.userData.reload = { key, pivot: p, rest: p.position.clone(), size: new THREE.Vector3().copy(p.userData.size), ...R[key] };
  }
  if (R.port) group.userData.reload = { key: 'port', port: new THREE.Vector3(...R.port) };
  return group;
}

// Waffe für Figur, Ich-Sicht und Beute: echtes Modell, sobald geladen, sonst das prozedurale
// skin: Waffen-Skin (shared/skins.js), lackiert den Waffenkörper; Seltenheitsmotiv und Leuchtringe bleiben
export function createWeaponMesh(id, rarity = 0, skin = null) {
  const group = id !== 'blade' && models.has(id) ? createRealMesh(id, rarity) : createProceduralMesh(id, rarity);
  if (skin) applyWeaponSkin(group, skin);
  return group;
}

// ---------- Waffen-Skins ----------
// Der Skin mischt die Grundfarbe (Textur bzw. Eckfarben) mit der Lackfarbe. Die Helligkeit der Vorlage bleibt
// teilweise erhalten, damit Kanten, Griffmuster und Schrauben sichtbar bleiben. Ein Material je Vorlage und Skin.
const skinned = new Map();

function glsl(c) {
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

export function skinMaterial(base, skinId) {
  const skin = weaponSkin(skinId);
  if (!skin.tint) return base;
  const key = `${base.uuid}:${skin.id}`;
  let m = skinned.get(key);
  if (m) return m;
  m = base.clone();
  m.userData = { ...base.userData, shared: true, skin: skin.id };
  const tint = new THREE.Color(skin.tint).convertSRGBToLinear();
  const mix = skin.mix ?? 0.6;
  if (skin.metal != null && m.metalness !== undefined) {
    m.metalness = Math.max(m.metalness, skin.metal);
    m.roughness = Math.min(m.roughness ?? 1, 0.42);
    if (m.metalnessMap) m.metalnessMap = null;
  }
  if (skin.glow && m.emissive) {
    m.emissive = new THREE.Color(skin.tint).multiplyScalar(skin.glow);
    m.emissiveIntensity = 1;
  }
  const chunk = '#include <color_fragment>';
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(chunk, `${chunk}
      {
        float kumoLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 kumoPaint = ${glsl(tint)} * (0.55 + 0.9 * kumoLuma);
        diffuseColor.rgb = mix(diffuseColor.rgb, kumoPaint, ${mix.toFixed(3)});
      }`);
  };
  m.customProgramCacheKey = () => `kumo-weapon-skin-${skin.id}`;
  m.needsUpdate = true;
  skinned.set(key, m);
  return m;
}

// Alle Teile des Waffenkörpers neu lackieren (Umrisse, Leuchtteile und das Seltenheitsmotiv bleiben)
export function applyWeaponSkin(group, skinId) {
  const skin = weaponSkin(skinId);
  if (!skin.tint) return group;
  group.traverse((o) => {
    if (!o.isMesh || o.userData.isOutline || o.userData.keepPaint) return;
    if (Array.isArray(o.material)) o.material = o.material.map((mat) => (mat === luminous || mat.isMeshBasicMaterial ? mat : skinMaterial(mat, skin.id)));
    else if (o.material && o.material !== luminous && !o.material.isMeshBasicMaterial) o.material = skinMaterial(o.material, skin.id);
  });
  group.userData.skin = skin.id;
  return group;
}

function createProceduralMesh(id, rarity) {
  const g = [[],[]];
  const tier = weaponStats(id, rarity).rarity;
  const accent = RARITY_COLORS[tier];
  if (id==='blade') prism(g);
  else if (MODELS[id]) MODELS[id](g, accent);
  else part(g, box(0.08, 0.1, 0.3), '#555', 0, 0, 0);
  if(id!=='blade' && FLANK[id]) {
    // Lackierte Flanken mit Sternmotiv und leuchtender Seltenheitsfarbe.
    const [fx,fy,fz,size] = FLANK[id];
    const glow = new THREE.Color(accent).multiplyScalar(2.2);
    const h=0.087*size, l=0.24*size;
    for (const sign of [-1,1]) {
      const x=sign*fx;
      part(g,slab([[fz+l/2,fy-h/2],[fz+l/2,fy+h/2,0.01*size],[fz-l/2,fy+h/2,0.01*size],[fz-l/2,fy-h/2]],0.006,{x,bevel:0.002}),midnight);
      part(g,slab([[fz+l/2-0.008,fy+h/2-0.012*size],[fz-l/2+0.008,fy+h/2-0.012*size],[fz-l/2+0.008,fy+h/2-0.018*size],[fz+l/2-0.008,fy+h/2-0.018*size]],0.008,{x,bevel:0.001}),gold);
      const sz=fz+0.021*size;
      part(g,new THREE.BoxGeometry(0.008,0.045*size,0.045*size),gold,x+sign*0.002,fy-0.004*size,sz,Math.PI/4);
      part(g,new THREE.BoxGeometry(0.006,0.026*size,0.026*size),glow,x+sign*0.004,fy-0.004*size,sz,Math.PI/4,true);
      for(let j=0;j<3;j++) part(g,new THREE.BoxGeometry(0.004,0.046*size,0.008*size),glow,
        x+sign*0.004,fy-0.01*size,sz-(0.06+0.022*j)*size,-0.36,true);
    }
  }
  // Ab Episch: leuchtende Kerben am Lauf; Legendär zusätzlich goldene Zierringe.
  if (id!=='blade' && tier>=2) {
    const glow = new THREE.Color(accent).multiplyScalar(tier===3 ? 2.6 : 2);
    const [y,z,r]=BARREL[id]||[0.04,-0.3,0.03];
    for (let j=0;j<tier;j++) part(g,tube([[r,z-0.045*j+0.006],[r,z-0.045*j-0.006]],12),glow,0,y,0,0,true);
    if (tier===3) {
      // Legendär: Kristall auf dem Sternmotiv der rechten Flanke (oben läge er im Blickfeld des Visiers)
      const [fx,fy,fz,size] = FLANK[id];
      part(g,new THREE.OctahedronGeometry(0.022*Math.max(size,0.7)).scale(0.6,1,1),glow,fx+0.008,fy-0.004*size,fz+0.021*size,0,true);
    }
  }
  const group = new THREE.Group();
  group.userData.rarity = tier;
  g.forEach((list,i)=>{
    if (!list.length) return;
    const geometry=mergeGeometries(list);
    list.forEach(geo=>geo.dispose());
    const model=new THREE.Mesh(geometry,i?luminous:enamel);
    if (!i) addOutline(model,0.0021);
    group.add(model);
  });
  if (id!=='blade') {
    const bb=new THREE.Box3().setFromObject(group);
    group.userData.muzzle=new THREE.Vector3(0,(BARREL[id]||[0.04])[0],bb.min.z);
  }
  return group;
}
