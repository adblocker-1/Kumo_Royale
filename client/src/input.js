// Tastatur, Maus und Pointer Lock.
import { KEY, MAX_PITCH } from '../../shared/constants.js';
import { Keybinds } from './keybinds.js';

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.binds = new Keybinds();
    this.locked = false;
    this.yaw = 0;
    this.pitch = -0.1;
    this.sensitivity = Number(localStorage.getItem('kumo.sens')) || 1;
    this.useLatch = false;
    this.vehicleLatch = false; // Ein-/Aussteigen: ein Tastendruck = ein Eingabepaket mit KEY.VEHICLE
    this.seatLatch = false; // Platz im Fahrzeug wechseln: ein Tastendruck = ein Eingabepaket mit KEY.SEAT
    this.reloadLatch = false; // Nachladen: ebenso ein Eingabepaket mit KEY.RELOAD
    this.lastLookAt = 0; // Zeitpunkt der letzten Kamerabewegung (Fahrzeugkamera folgt sonst von selbst)
    this.fireLatch = false; // kurzer Klick zwischen zwei Eingabepaketen soll trotzdem schießen
    this.jumpLatch = false; // ebenso ein kurzer Sprungtipp (wichtig für den Doppelsprung)
    this.fragLatch = false; // kurzer Druck auf die Granatentaste wirft trotzdem
    this.smokeLatch = false;
    this.slotRequest = -1;
    this.wheel = 0;
    this.lookScale = 1; // im Zielfernrohr langsamer umsehen, passend zur Vergrößerung
    this.enabled = false;
    this.mapOpen = false; // große Karte offen: kein Schießen und Zielen, Klick klappt sie zu
    this.typing = false; // Chatzeile offen: keine Spieltasten
    this.listeners = { lockchange: [], tab: [], click: [], map: [], ping: [], chat: [] };

    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.reset());
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      const s = 0.0022 * this.sensitivity * this.lookScale;
      if (e.movementX || e.movementY) this.lastLookAt = performance.now();
      this.yaw -= e.movementX * s;
      this.pitch -= e.movementY * s;
      this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch));
    });
    document.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      this.press(`Mouse${e.button}`, true, false);
      this.emit('click', e);
    });
    document.addEventListener('mouseup', (e) => {
      this.press(`Mouse${e.button}`, false, false);
    });
    // Rechtsklick soll im Spiel kein Kontextmenü öffnen (z. B. wenn er belegt ist)
    canvas.addEventListener?.('contextmenu', (e) => e.preventDefault());
    document.addEventListener('wheel', (e) => {
      if (!this.locked) return;
      this.wheel += Math.sign(e.deltaY);
    }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) this.reset();
      this.emit('lockchange', this.locked);
    });
    document.addEventListener('pointerlockerror', () => this.emit('lockchange', false));
  }

  reset() {
    this.keys.clear();
    this.typing = false;
    this.useLatch = false;
    this.vehicleLatch = false;
    this.seatLatch = false;
    this.reloadLatch = false;
    this.fireLatch = false;
    this.jumpLatch = false;
    this.fragLatch = false;
    this.smokeLatch = false;
    this.slotRequest = -1;
    this.wheel = 0;
    this.emit('tab', false);
  }

  // Chatzeile öffnen: gehaltene Tasten loslassen (ihr Loslassen käme sonst nie an), bis endTyping keine Spieltasten
  beginTyping() {
    this.keys.clear();
    this.fireLatch = false;
    this.jumpLatch = false;
    this.fragLatch = false;
    this.smokeLatch = false;
    this.emit('tab', false);
    this.typing = true;
  }

  endTyping() {
    this.typing = false;
  }

  // Feuern gedrückt? (Setzen auf false lässt alle Maustasten los, z. B. beim Ausscheiden)
  get mouseDown() {
    return this.binds.held('fire', this.keys);
  }

  set mouseDown(v) {
    if (v) return;
    this.fireLatch = false;
    for (const c of [...this.keys]) if (c.startsWith('Mouse')) this.keys.delete(c);
  }

  // Zielfernrohr gewünscht? (Taste gehalten)
  get aiming() {
    return this.locked && !this.mapOpen && this.binds.held('aim', this.keys);
  }

  on(ev, fn) {
    this.listeners[ev].push(fn);
  }

  emit(ev, arg) {
    for (const fn of this.listeners[ev]) fn(arg);
  }

  setSensitivity(v) {
    this.sensitivity = v;
    localStorage.setItem('kumo.sens', String(v));
  }

  async requestLock() {
    try {
      const r = this.canvas.requestPointerLock();
      if (r && typeof r.then === 'function') await r;
      return true;
    } catch {
      return false;
    }
  }

  exitLock() {
    this.reset();
    if (document.pointerLockElement) document.exitPointerLock();
  }

  onKey(e, down) {
    if (!this.enabled || !this.locked) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const code = e.code;
    // Tab, Leertaste, Pfeiltasten usw. sollen die Seite nicht scrollen oder den Fokus wechseln
    if (this.binds.actionFor(code) || ['Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) e.preventDefault();
    this.press(code, down, e.repeat);
  }

  // Gemeinsamer Weg für Tasten und Maustasten (Code z. B. „KeyW“ oder „Mouse0“)
  press(code, down, repeat) {
    if (this.typing) return;
    const action = this.binds.actionFor(code);
    // Markieren und Chat lösen nur ein Ereignis aus, sie sind keine gehaltenen Tasten für den Server
    if (action === 'ping' || action === 'chat') {
      if (down && !repeat && !this.mapOpen) this.emit(action);
      return;
    }
    // Offene Karte: Schießen oder Zielen klappt sie zu, der Klick selbst löst keinen Schuss aus
    if (down && this.mapOpen && (action === 'fire' || action === 'aim')) {
      if (!repeat) this.emit('map');
      return;
    }
    if (down) {
      if (action === 'scores' && !repeat) this.emit('tab', true);
      if (action === 'use' && !repeat) this.useLatch = true;
      if (action === 'vehicle' && !repeat) this.vehicleLatch = true;
      if (action === 'seat' && !repeat) this.seatLatch = true;
      if (action === 'reload' && !repeat) this.reloadLatch = true;
      if (action === 'fire' && !repeat) this.fireLatch = true;
      if (action === 'jump' && !repeat) this.jumpLatch = true;
      // Granate: auch ein ganz kurzer Tastendruck kommt als „halten, dann loslassen“ beim Server an
      if (action === 'frag' && !repeat) this.fragLatch = true;
      if (action === 'smoke' && !repeat) this.smokeLatch = true;
      if (action === 'slot1') this.slotRequest = 0;
      if (action === 'slot2') this.slotRequest = 1;
      if (action === 'slot3') this.slotRequest = 2;
      if (action === 'slot4') this.slotRequest = 3;
      if (action === 'map' && !repeat) this.emit('map');
      this.keys.add(code);
    } else {
      if (action === 'scores' && this.keys.has(code)) this.emit('tab', false);
      this.keys.delete(code);
    }
  }

  // Tastenbits für das nächste Eingabepaket
  sample() {
    if (!this.locked) {
      this.useLatch = false;
      this.vehicleLatch = false;
      this.seatLatch = false;
      this.reloadLatch = false;
      this.fireLatch = false;
      this.jumpLatch = false;
      this.fragLatch = false;
      this.smokeLatch = false;
      return 0;
    }
    const k = this.keys;
    const b = this.binds;
    let bits = 0;
    if (b.held('fwd', k)) bits |= KEY.FWD;
    if (b.held('back', k)) bits |= KEY.BACK;
    if (b.held('left', k)) bits |= KEY.LEFT;
    if (b.held('right', k)) bits |= KEY.RIGHT;
    if (b.held('jump', k) || this.jumpLatch) bits |= KEY.JUMP;
    this.jumpLatch = false;
    if (b.held('sprint', k)) bits |= KEY.SPRINT;
    if (b.held('crouch', k)) bits |= KEY.CROUCH; // Ducken (im Sprint: Slide)
    if (!this.mapOpen && (b.held('fire', k) || this.fireLatch)) bits |= KEY.FIRE;
    if (this.aiming) bits |= KEY.AIM; // Server: weniger Streuung beim Zielen
    this.fireLatch = false;
    if (this.useLatch) {
      bits |= KEY.USE;
      this.useLatch = false;
    }
    if (this.vehicleLatch) {
      bits |= KEY.VEHICLE;
      this.vehicleLatch = false;
    }
    if (this.seatLatch) {
      bits |= KEY.SEAT;
      this.seatLatch = false;
    }
    if (this.reloadLatch) {
      bits |= KEY.RELOAD;
      this.reloadLatch = false;
    }
    if (b.held('frag', k) || this.fragLatch) bits |= KEY.FRAG;
    if (b.held('smoke', k) || this.smokeLatch) bits |= KEY.SMOKE;
    this.fragLatch = false;
    this.smokeLatch = false;
    return bits;
  }

  takeSlotRequest(currentSlot, slots) {
    let req = this.slotRequest;
    this.slotRequest = -1;
    if (this.wheel !== 0 && slots) {
      const dir = this.wheel > 0 ? 1 : -1;
      this.wheel = 0;
      let s = currentSlot;
      const n = slots.length;
      for (let i = 0; i < n; i++) {
        s = (s + dir + n) % n;
        if (slots[s]) {
          req = s;
          break;
        }
      }
    }
    return req;
  }
}
