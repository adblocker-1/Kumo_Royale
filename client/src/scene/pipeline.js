// Licht und Nachbearbeitung: warmes Sonnenlicht, kühles Himmelslicht, sanfter Bloom und die
// Papier-Farbkorrektur aus paper.js.
import { contactPass } from './contact.js';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { PaperShader } from './paper.js';
import { VIEW_LAYER, viewCamera } from './viewmodel.js';
import { manualMatrices } from './matrices.js';

// Waffe und Hände in der Ich-Sicht (Ebene VIEW_LAYER) nach der Welt zeichnen, mit frischer Tiefe:
// so ragt die Waffe nie in Wände oder Gegner hinein. Schatten werden dafür nicht neu berechnet.
// Eigene Kamera am Ort der Spielkamera, mit festem Sichtfeld (siehe viewmodel.js)
function drawViewLayer(renderer, scene, camera) {
  if (!hasViewLayer(scene)) return;
  const autoClear = renderer.autoClear;
  const shadows = renderer.shadowMap.autoUpdate;
  const bg = scene.background;
  if (viewCamera.aspect !== camera.aspect) {
    viewCamera.aspect = camera.aspect;
    viewCamera.updateProjectionMatrix();
  }
  viewCamera.matrix.copy(camera.matrixWorld);
  viewCamera.matrixWorldNeedsUpdate = true;
  renderer.autoClear = false;
  renderer.shadowMap.autoUpdate = false;
  scene.background = null;
  renderer.clearDepth();
  renderer.render(scene, viewCamera);
  scene.background = bg;
  renderer.shadowMap.autoUpdate = shadows;
  renderer.autoClear = autoClear;
}

// Nur zeichnen, wenn gerade etwas in der Ich-Sicht zu sehen ist (spart einen ganzen Durchgang über die Szene)
function hasViewLayer(scene) {
  for (const c of scene.children) {
    if (c.isCamera) for (const o of c.children) if (o.visible && o.layers.isEnabled(VIEW_LAYER)) return true;
  }
  return false;
}

class ViewLayerPass extends Pass {
  constructor(scene, camera) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = false;
  }

  render(renderer, writeBuffer, readBuffer) {
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    drawViewLayer(renderer, this.scene, this.camera);
  }
}


export function setupLights(scene) {
  // Dunst: 50 % Sicht bei ~250 m (große Karte: beim Absprung sollen Ziele erkennbar bleiben)
  scene.fog = new THREE.FogExp2('#b0c9e6', 0.0034);
  const hemi = new THREE.HemisphereLight('#a4cafe', '#d5a5a9', 1.26);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#ffe0b6', 3.63);
  sun.castShadow = true;
  const sc = sun.shadow.camera;
  sc.left = -48;
  sc.right = 48;
  sc.top = 48;
  sc.bottom = -48;
  sc.near = 1;
  sc.far = 280;
  sun.shadow.bias = -0.00024;
  sun.shadow.normalBias = 0.022;
  sun.shadow.radius = 1.6;
  const bounce = new THREE.DirectionalLight('#bed9ff', 0.45);
  bounce.position.set(45,28,67);
  scene.add(bounce);
  scene.add(sun);
  scene.add(sun.target);
  // Dieselben Lichter beleuchten auch Waffe und Hände in der Ich-Sicht
  for (const l of [hemi, sun, bounce]) l.layers.enable(VIEW_LAYER);
  return { hemi, sun, bounce };
}

/**
 * Erstellt die Render-Pipeline aus den Grafik-Einstellungen (graphics.js -> renderQuality).
 * Ohne Leuchten, Kontaktschatten und Kantenglättung wird direkt gerendert (schnellster Weg).
 */
export function createRenderPipeline(renderer, scene, camera, q) {
  // Auflösungsskala: Anteil der Bildschirmauflösung. Hochauflösende Bildschirme höchstens q.pixelRatio-fach
  // (Hoch 1,5×, Ultra 2×); dynamicScale senkt sie bei Bedarf weiter (dynamische Auflösung)
  const basePixelRatio = () => Math.min(window.devicePixelRatio || 1, q.pixelRatio || 2) * q.resolution;
  let dynamicScale = 1;
  let cssSize = [1, 1];
  renderer.setPixelRatio(basePixelRatio());
  renderer.shadowMap.enabled = q.shadows > 0;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // Matrizen einmal je Bild und nur für Sichtbares (statt vor jedem der bis zu drei Szenendurchgänge)
  const updateMatrices = manualMatrices(scene);
  let composer = null;
  let bloom = null;
  let paper = null;
  if (q.bloom || q.contactShadows || q.antialias === 'smaa') {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    if (q.contactShadows) composer.addPass(contactPass(composer, camera));
    composer.addPass(new ViewLayerPass(scene, camera));
    if (q.bloom) {
      const size = renderer.getSize(new THREE.Vector2());
      bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.23, 0.46, 1.04);
      composer.addPass(bloom);
    }
    // Farbkorrektur mit feiner Papierstruktur
    paper = new ShaderPass(PaperShader);
    composer.addPass(paper);
    composer.addPass(new OutputPass());
    if (q.antialias === 'smaa') composer.addPass(new SMAAPass());
  }
  return {
    quality: q,
    setSize(w, h) {
      cssSize = [w, h];
      renderer.setPixelRatio(basePixelRatio() * dynamicScale);
      renderer.setSize(w, h, false);
      if (composer) {
        composer.setPixelRatio(renderer.getPixelRatio());
        composer.setSize(w, h);
      }
      paper?.uniforms.uRes.value.set(w * renderer.getPixelRatio(), h * renderer.getPixelRatio());
    },
    // Dynamische Auflösung: Anteil der eingestellten Auflösung (0,7–1)
    setDynamicScale(k) {
      if (k === dynamicScale) return;
      dynamicScale = k;
      this.setSize(cssSize[0], cssSize[1]);
    },
    get dynamicScale() {
      return dynamicScale;
    },
    render() {
      updateMatrices();
      if (paper) paper.uniforms.uTime.value = performance.now() / 1000;
      if (composer) composer.render();
      else {
        renderer.render(scene, camera);
        drawViewLayer(renderer, scene, camera);
      }
    },
    dispose() {
      for (const pass of composer?.passes ?? []) pass.dispose();
      composer?.dispose();
    },
  };
}
