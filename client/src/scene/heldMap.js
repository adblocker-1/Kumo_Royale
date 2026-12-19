// Große Karte in der Hand (Taste M): ein gefalteter Papierbogen vor der Kamera, an beiden Seiten von den
// Händen der eigenen Figur gehalten (gleiche Hände und Ärmel wie bei der Waffe in der Ich-Sicht). Liegt auf
// VIEW_LAYER, wird also nach der Welt gezeichnet und verschwindet nie in Wänden. Gilt in Ich- und
// Schulterperspektive. Kosten: ein Bogen mit wenigen hundert Dreiecken, zwei Hände und eine Textur, die nur
// bei offener Karte ein paar Mal pro Sekunde neu hochgeladen wird.
import * as THREE from 'three';
import { VIEW_LAYER, viewCamera } from './viewmodel.js';
import { makeHand } from './wardrobe.js';
import { forearm } from './characters.js';
import { mesh, toon } from './toon.js';
import { BigMapCanvas, PAPER_W, PAPER_H } from '../bigmap.js';

const PAPER_HEIGHT = 0.5;
const PAPER_WIDTH = (PAPER_HEIGHT * PAPER_W) / PAPER_H;
const DIST = 0.55; // Abstand vor dem Auge bei Grund-Sichtfeld
const REDRAW = 1 / 6; // Sekunden zwischen zwei Neuzeichnungen des Bogens

const _m = new THREE.Matrix4();

// Leicht gewölbter Bogen (Ränder zum Betrachter, wie zwischen zwei Händen gehalten) mit Faltkanten
function paperGeometry() {
  const geo = new THREE.PlaneGeometry(PAPER_WIDTH, PAPER_HEIGHT, 24, 12);
  const pos = geo.attributes.position;
  const hw = PAPER_WIDTH / 2;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    const u = x / hw;
    // Wölbung plus kleine Knicke an den Faltkanten (Drittel senkrecht, Mitte waagrecht)
    const fold = 0.006 * (1 - Math.min(1, Math.abs(Math.abs(u) - 1 / 3) * 6)) - 0.004 * (1 - Math.min(1, Math.abs(y) / (PAPER_HEIGHT * 0.08)));
    pos.setZ(i, 0.05 * u * u + fold);
  }
  geo.computeVertexNormals();
  return geo;
}

// Arm, dessen Hand am Punkt grip den Bogenrand greift. side 1 = rechts, −1 = links. Der Unterarm kommt von
// unten außen, die Handfläche zeigt zum Papier, die Finger greifen um den Rand.
function holdingArm(def, side, grip, dir) {
  const elbow = new THREE.Group();
  elbow.add(forearm(def, side));
  const hand = makeHand(def, elbow, side);
  hand.position.y = -0.253;
  // Oberarmärmel nach hinten aus dem Bild, damit der Arm nie mitten im Bild endet
  const upper = mesh(new THREE.CylinderGeometry(0.056, 0.05, 0.34, 14), toon(def.colors.top, { rim: 0.28 }), { outline: 0.0032 });
  upper.position.y = 0.15;
  elbow.add(upper);
  // Ellbogenraum: −y = Richtung zur Hand, −side·x = Handfläche
  const Y = dir.clone().normalize().negate();
  const X = new THREE.Vector3(0, 0, side).addScaledVector(Y, -side * Y.z).normalize();
  const Z = new THREE.Vector3().crossVectors(X, Y);
  elbow.quaternion.setFromRotationMatrix(_m.makeBasis(X, Y, Z));
  elbow.position.copy(grip).addScaledVector(dir.clone().normalize(), -0.29);
  return elbow;
}

export class HeldMap {
  constructor(camera) {
    this.camera = camera;
    this.group = new THREE.Group();
    this.group.visible = false;
    camera.add(this.group);
    this.sheet = new BigMapCanvas();
    this.texture = new THREE.CanvasTexture(this.sheet.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.paper = new THREE.Mesh(paperGeometry(), new THREE.MeshBasicMaterial({ map: this.texture, color: '#f3ecdf', side: THREE.DoubleSide }));
    this.group.add(this.paper);
    this.arms = null;
    this.armsKey = '';
    this.t = 0; // 0 = weg, 1 = vor dem Gesicht
    this.redrawIn = 0;
    this.bob = 0;
    this.setLayer(this.group);
  }

  setLayer(obj) {
    obj.traverse((o) => {
      o.layers.set(VIEW_LAYER);
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.frustumCulled = false;
      }
    });
  }

  setWorld(world, mapName) {
    this.sheet.setWorld(world, mapName);
    this.t = 0;
    this.group.visible = false;
  }

  // Hände passend zur gespielten Figur (Haut, Handschuhe, Ärmel)
  setFigure(def) {
    const key = def ? `${def.id}:${def.skin || ''}` : '';
    if (key === this.armsKey) return;
    this.armsKey = key;
    if (this.arms) {
      this.group.remove(this.arms);
      this.arms.traverse((o) => o.geometry?.dispose());
    }
    this.arms = null;
    if (!def) return;
    this.arms = new THREE.Group();
    const hw = PAPER_WIDTH / 2;
    for (const side of [-1, 1]) {
      const grip = new THREE.Vector3(side * (hw - 0.012), -0.06, 0.075);
      this.arms.add(holdingArm(def, side, grip, new THREE.Vector3(-side * 0.32, 0.86, -0.42)));
    }
    this.group.add(this.arms);
    this.setLayer(this.arms);
  }

  // open: soll die Karte vor dem Gesicht sein; state: Inhalt für den Bogen (siehe bigmap.js drawDynamic)
  update(dt, open, fov, baseFov, state, moving) {
    this.t = THREE.MathUtils.clamp(this.t + (open ? dt / 0.22 : -dt / 0.16), 0, 1);
    this.group.visible = this.t > 0;
    if (!this.group.visible) {
      this.redrawIn = 0;
      return;
    }
    this.redrawIn -= dt;
    if (this.redrawIn <= 0 && state) {
      this.redrawIn = REDRAW;
      this.sheet.draw(state);
      this.texture.needsUpdate = true;
    }
    // Gleich groß auf dem Bildschirm, egal welches Sichtfeld eingestellt ist: gezeichnet wird mit der
    // Waffenkamera (festes Sichtfeld, siehe viewmodel.js), abgestimmt war der Bogen auf 70°. Weiter weg statt kleiner.
    const k = Math.tan(THREE.MathUtils.degToRad(70 / 2)) / Math.tan(THREE.MathUtils.degToRad(viewCamera.fov / 2));
    const e = THREE.MathUtils.smootherstep(this.t, 0, 1);
    this.bob += dt * (moving ? 7 : 1.2);
    const sway = moving ? 0.006 : 0.002;
    this.group.position.set(Math.sin(this.bob * 0.5) * sway, -0.01 - (1 - e) * 0.55 + Math.abs(Math.cos(this.bob * 0.5)) * sway * -0.8, -DIST).multiplyScalar(k);
    this.group.scale.setScalar(1);
    this.group.rotation.set(-0.12 - (1 - e) * 0.9, 0, 0);
  }

  dispose() {
    this.camera.remove(this.group);
    this.group.traverse((o) => o.geometry?.dispose());
    this.texture.dispose();
    this.paper.material.dispose();
  }
}
