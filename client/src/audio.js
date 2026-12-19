// Prozedurale Soundeffekte und Menümusik mit der Web Audio API (keine Audiodateien nötig).
//
// Signalweg: Geräusch → Stimme (Lautstärke, Entfernungsfilter, Stereo-Position, Hall-Anteil)
// → Effekte-Bus → Gesamt → Limiter → Lautsprecher. Die Menümusik hat einen eigenen Bus,
// so lassen sich Gesamt, Effekte und Musik in den Einstellungen getrennt regeln.
//
// Räumlicher Klang: Das Spiel meldet jedes Bild die Kamera (setListener). Geräusche an einer
// Stelle bekommen über spot()/shotAt() Lautstärke, links/rechts und mit der Entfernung
// weniger Höhen und mehr Hall. Jedes Geräusch variiert leicht in Tonhöhe und Klang.
import { renderMenuTheme } from './music.js';

const STORE = { master: 'kumo.vol.master', sfx: 'kumo.vol.sfx', music: 'kumo.vol.music' };
export const DEFAULT_VOLUME = { master: 0.8, sfx: 0.85, music: 0.6 };
const MAX_VOICES = 40; // gleichzeitige Geräusche; leise, entfernte fallen bei Gedränge weg
const MUSIC_FADE_IN = 2.5; // s
const MUSIC_FADE_OUT = 1.2; // s

// Hörweite der Schüsse anderer Figuren (m)
export const SHOT_RANGE = { blade: 40, pistol: 90, revolver: 110, smg: 90, rifle: 120, dmr: 140, lmg: 130, shotgun: 100, autoshotgun: 100, sniper: 180, rocket: 160 };

// Schussklang je Waffe:
// crack = Knall (Rauschen über 3 kHz), body = [Filter von, Filter bis, Dauer, Pegel],
// thump = Druck [Hz von, Hz bis, Dauer, Pegel], tail = Nachhall [Dauer, Pegel], mech = Repetieren nach s, bolt = Durchladen [entriegeln, zurück, vor, verriegeln] in s,
// level = Gesamtpegel (Standard 1). Pegel sind im Browser gemessen und aufeinander abgestimmt.
const GUNS = {
  pistol: { level: 1.25, crack: 0.45, body: [2200, 900, 0.09, 0.55], thump: [170, 70, 0.07, 0.35], tail: [0.35, 0.16] },
  revolver: { crack: 0.6, body: [1700, 600, 0.16, 0.7], thump: [140, 50, 0.14, 0.5], tail: [0.6, 0.26] },
  smg: { level: 1.3, crack: 0.35, body: [2600, 1300, 0.06, 0.42], thump: [190, 90, 0.05, 0.25], tail: [0.25, 0.1] },
  rifle: { crack: 0.5, body: [2000, 800, 0.1, 0.55], thump: [150, 60, 0.08, 0.38], tail: [0.45, 0.18] },
  dmr: { crack: 0.6, body: [1800, 650, 0.14, 0.62], thump: [130, 50, 0.11, 0.45], tail: [0.7, 0.24] },
  lmg: { crack: 0.45, body: [1500, 650, 0.1, 0.55], thump: [120, 55, 0.08, 0.42], tail: [0.45, 0.2] },
  shotgun: { crack: 0.55, body: [1100, 350, 0.22, 0.8], thump: [100, 40, 0.18, 0.62], tail: [0.8, 0.3], mech: 0.38 },
  autoshotgun: { crack: 0.5, body: [1200, 420, 0.17, 0.7], thump: [110, 45, 0.13, 0.5], tail: [0.6, 0.24] },
  sniper: { crack: 0.75, body: [1500, 450, 0.22, 0.75], thump: [95, 35, 0.2, 0.62], tail: [1.3, 0.34], bolt: [0.33, 0.52, 0.71, 0.8] },
};

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const vary = (x, k) => x * (1 + (Math.random() * 2 - 1) * k);
// Regler wirken quadratisch (gehörrichtiger als linear)
const curve = (v) => v * v;

function readVolume(key) {
  try {
    const v = parseFloat(localStorage.getItem(STORE[key]));
    if (Number.isFinite(v)) return clamp01(v);
  } catch {
    // kein localStorage (z. B. gesperrt): Standardwert
  }
  return DEFAULT_VOLUME[key];
}

export class Sfx {
  // context: optional ein vorhandener (z. B. Offline-)AudioContext, etwa für Tests
  constructor({ context = null } = {}) {
    this.ctx = null;
    this.given = context;
    this.master = null;
    // Früher gab es eine Stumm-Taste (M, bis 1.30). Ein alter Eintrag würde den Ton sonst dauerhaft abschalten.
    if (!context) {
      try { localStorage.removeItem('kumo.muted'); } catch { /* egal */ }
    }
    this.vol = { master: readVolume('master'), sfx: readVolume('sfx'), music: readVolume('music') };
    this.voices = [];
    this.listener = null; // { x, y, z, rx, rz }: Position und Rechts-Richtung der Kamera
    this.musicWanted = false;
    this.musicBuffer = null;
    this.musicLoading = false;
    this.musicSrc = null;
    this.musicFade = null;
    if (!context && typeof window !== 'undefined') this.installUnlock();
  }

  // Browser erlauben Ton erst nach einer Berührung, einem Klick oder einer Taste.
  installUnlock() {
    const events = ['pointerdown', 'pointerup', 'keydown', 'click'];
    const unlock = () => {
      if (!this.ensure()) return;
      if (this.ctx.state === 'running') {
        for (const e of events) window.removeEventListener(e, unlock, true);
      }
    };
    for (const e of events) window.addEventListener(e, unlock, true);
    // Musik im Hintergrund-Tab stummschalten
    document.addEventListener('visibilitychange', () => this.applyMusicGain(0.15));
  }

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended' && !this.given) this.ctx.resume().catch(() => {});
      return true;
    }
    let ctx = this.given;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      try {
        ctx = new AC({ latencyHint: 'interactive' });
      } catch {
        return false;
      }
    }
    this.ctx = ctx;
    // Limiter am Ende: viele gleichzeitige Schüsse oder Explosionen übersteuern nicht
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 8;
    limiter.ratio.value = 10;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.2;
    limiter.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.connect(limiter);
    this.sfxBus = ctx.createGain();
    this.sfxBus.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.connect(this.master);
    // Hall: künstliche Impulsantwort, Anteil je Geräusch über einen Send
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.makeImpulse(1.9, 2.6);
    const revOut = ctx.createGain();
    revOut.gain.value = 0.6;
    this.reverb.connect(revOut).connect(this.sfxBus);
    this.white = this.makeNoise(1, false);
    this.brown = this.makeNoise(2, true);
    this.applyVolumes();
    ctx.onstatechange = () => {
      if (ctx.state === 'running' && this.musicWanted) this.startMusic();
    };
    if (ctx.state === 'suspended' && !this.given) ctx.resume().catch(() => {});
    if (ctx.state === 'running' && this.musicWanted) this.startMusic();
    return true;
  }

  makeNoise(seconds, brown) {
    const len = Math.floor(this.ctx.sampleRate * seconds);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    let peak = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (brown) {
        last = (last + 0.02 * w) / 1.02;
        d[i] = last;
      } else d[i] = w;
      peak = Math.max(peak, Math.abs(d[i]));
    }
    if (brown) for (let i = 0; i < len; i++) d[i] /= peak;
    return buf;
  }

  makeImpulse(seconds, decay) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        lp += (Math.random() * 2 - 1 - lp) * (0.85 - 0.7 * t);
        d[i] = lp * (1 - t) ** decay * (i < ctx.sampleRate * 0.012 ? 0.4 : 1);
      }
    }
    return buf;
  }

  // ---------- Lautstärke ----------

  volume(key) {
    return this.vol[key];
  }

  setVolume(key, value) {
    if (!(key in this.vol)) return;
    this.vol[key] = clamp01(value);
    try {
      localStorage.setItem(STORE[key], String(this.vol[key]));
    } catch {
      // nicht speicherbar: gilt nur bis zum Neuladen
    }
    this.applyVolumes();
  }

  applyVolumes() {
    if (!this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(curve(this.vol.master), t, 0.03);
    this.sfxBus.gain.setTargetAtTime(curve(this.vol.sfx), t, 0.03);
    this.applyMusicGain(0.03);
  }

  applyMusicGain(tau) {
    if (!this.musicBus) return;
    const hidden = typeof document !== 'undefined' && document.hidden;
    this.musicBus.gain.setTargetAtTime(hidden ? 0 : curve(this.vol.music), this.ctx.currentTime, tau);
  }

  // ---------- Menümusik ----------

  // Musik nur im Hauptmenü: an = einblenden (sobald der Browser Ton erlaubt), aus = ausblenden
  setMenuMusic(on) {
    this.musicWanted = !!on;
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (on) this.startMusic();
    else this.stopMusic();
  }

  async startMusic() {
    if (this.musicSrc || this.musicLoading || !this.ctx) return;
    if (!this.musicBuffer) {
      this.musicLoading = true;
      try {
        this.musicBuffer = await renderMenuTheme(this.ctx);
      } catch (e) {
        console.warn('Menümusik konnte nicht erzeugt werden', e);
      }
      this.musicLoading = false;
      if (!this.musicBuffer) return;
    }
    if (!this.musicWanted || this.musicSrc || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.musicBuffer;
    src.loop = true;
    const fade = this.ctx.createGain();
    fade.gain.setValueAtTime(0, t);
    fade.gain.linearRampToValueAtTime(1, t + MUSIC_FADE_IN);
    src.connect(fade).connect(this.musicBus);
    src.start(t);
    this.musicSrc = src;
    this.musicFade = fade;
    this.musicStart = t;
  }

  stopMusic() {
    const src = this.musicSrc;
    if (!src) return;
    const fade = this.musicFade;
    const t = this.ctx.currentTime;
    // Aktuellen Stand der Einblendung selbst ausrechnen (gain.value liefert in Chrome nicht den Rampenwert)
    const now = Math.min(1, Math.max(0, (t - this.musicStart) / MUSIC_FADE_IN));
    fade.gain.cancelScheduledValues(t);
    fade.gain.setValueAtTime(now, t);
    fade.gain.linearRampToValueAtTime(0, t + MUSIC_FADE_OUT);
    src.stop(t + MUSIC_FADE_OUT + 0.05);
    src.onended = () => fade.disconnect();
    this.musicSrc = null;
    this.musicFade = null;
  }

  get musicPlaying() {
    return !!this.musicSrc;
  }

  // ---------- Räumlicher Klang ----------

  // Kamera als Zuhörer (Position und Blickrichtung), jedes Bild aufrufen
  setListener(camera) {
    const e = camera.matrixWorld.elements;
    const len = Math.hypot(e[0], e[2]) || 1;
    this.listener = { x: camera.position.x, y: camera.position.y, z: camera.position.z, rx: e[0] / len, rz: e[2] / len };
  }

  // Lautstärke, Stereo-Position und Entfernung eines Geräuschs bei (x, z) mit Hörweite range (m)
  spot(x, z, range, volume = 1, y = null) {
    const L = this.listener;
    if (!L) return { gain: volume, pan: 0, far: 0 };
    const dx = x - L.x;
    const dz = z - L.z;
    const flat = Math.hypot(dx, dz);
    const d = y == null ? flat : Math.hypot(flat, y - L.y);
    if (d >= range) return { gain: 0, pan: 0, far: 1 };
    const far = d / range;
    const gain = volume * (1 - far) ** 1.6;
    // Links/rechts aus der Richtung; ganz nah klingt es mittiger
    const side = flat > 0.01 ? (dx * L.rx + dz * L.rz) / flat : 0;
    const pan = side * Math.min(1, flat / 4) * 0.85;
    return { gain, pan, far };
  }

  // Schuss einer anderen Figur bei (x, z)
  shotAt(weaponId, x, z, volume = 1) {
    this.shot(weaponId, this.spot(x, z, SHOT_RANGE[weaponId] || 90, volume));
  }

  // Ausgang für ein Geräusch. spot: Zahl (Lautstärke) oder { gain, pan, far } aus spot().
  // send = Hall-Anteil in der Nähe (wächst mit der Entfernung)
  voice(spot = 1, duration = 0.5, send = 0.12) {
    if (!this.ensure()) return null;
    const s = typeof spot === 'number' ? { gain: spot, pan: 0, far: 0 } : spot || { gain: 0 };
    if (!(s.gain > 0.015)) return null;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    this.voices = this.voices.filter((end) => end > t);
    // Gedränge: erst leise (entfernte) Geräusche weglassen, ab 1,5-facher Menge alles Weitere
    const n = this.voices.length;
    if ((n >= MAX_VOICES && s.gain < 0.6) || n >= MAX_VOICES * 1.5) return null;
    this.voices.push(t + duration);
    const g = ctx.createGain();
    g.gain.value = s.gain;
    let node = g;
    // Luft schluckt Höhen: je weiter weg, desto dumpfer
    if (s.far > 0.05) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 700 + 17000 * (1 - s.far) ** 2.2;
      lp.Q.value = 0.5;
      node.connect(lp);
      node = lp;
    }
    if (s.pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, s.pan));
      node.connect(p);
      node = p;
    }
    node.connect(this.sfxBus);
    const sendGain = send + 0.6 * (s.far || 0);
    if (sendGain > 0.01) {
      const sg = ctx.createGain();
      sg.gain.value = sendGain;
      node.connect(sg).connect(this.reverb);
    }
    return { out: g, t };
  }

  // Gefiltertes Rauschen mit Hüllkurve
  layerNoise(out, t, { dur, type = 'bandpass', f = 1000, f2 = null, q = 0.8, gain = 0.3, attack = 0.002, rate = 1, brown = false }) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = brown ? this.brown : this.white;
    src.loop = true;
    src.playbackRate.value = rate;
    const fl = ctx.createBiquadFilter();
    fl.type = type;
    fl.frequency.setValueAtTime(f, t);
    if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
    fl.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(attack + 0.005, dur));
    src.connect(fl).connect(g).connect(out);
    src.start(t, Math.random() * (src.buffer.duration - 0.05));
    src.stop(t + dur + 0.03);
  }

  // Oszillator mit Tonhöhenverlauf, Hüllkurve und optionalem Tiefpass
  layerTone(out, t, { f, f2 = null, dur, gain = 0.2, type = 'sine', attack = 0.003, lp = 0, detune = 0 }) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    if (detune) o.detune.value = detune;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(attack + 0.005, dur));
    let src = o;
    if (lp) {
      const fl = ctx.createBiquadFilter();
      fl.type = 'lowpass';
      fl.frequency.value = lp;
      o.connect(fl);
      src = fl;
    }
    src.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.03);
  }

  // Einfache Bausteine (ältere Schnittstelle, nicht räumlich)
  noise(duration, freq, q, gain, type = 'bandpass', delay = 0) {
    const v = this.voice(1, duration + delay);
    if (v) this.layerNoise(v.out, v.t + delay, { dur: duration, type, f: freq, q, gain });
  }

  tone(freq, duration, gain = 0.2, type = 'sine', slideTo = null, delay = 0) {
    const v = this.voice(1, duration + delay, 0.05);
    if (v) this.layerTone(v.out, v.t + delay, { f: freq, f2: slideTo, dur: duration, gain, type });
  }

  // ---------- Waffen ----------

  shot(weaponId, spot = 1) {
    if (weaponId === 'blade') {
      this.swing(spot);
      return;
    }
    if (weaponId === 'rocket') {
      this.rocketLaunch(spot);
      return;
    }
    const G = GUNS[weaponId] || GUNS.pistol;
    const v = this.voice(spot, G.tail[0] + 0.2, 0.18);
    if (!v) return;
    const { out, t } = v;
    if (G.level) out.gain.value *= G.level;
    const p = vary(1, 0.06);
    this.layerNoise(out, t, { dur: 0.028, type: 'highpass', f: 3200, q: 0.7, gain: G.crack * vary(1, 0.1) });
    this.layerNoise(out, t, { dur: G.body[2], f: G.body[0] * p, f2: G.body[1] * p, q: 0.9, gain: G.body[3], attack: 0.001 });
    this.layerTone(out, t, { f: G.thump[0] * p, f2: G.thump[1], dur: G.thump[2], gain: G.thump[3] });
    this.layerNoise(out, t + 0.012, { dur: G.tail[0], type: 'lowpass', f: 1100 * p, f2: 160, q: 0.4, gain: G.tail[1], attack: 0.015, brown: true });
    if (G.bolt) {
      // Verschluss durchladen, im Takt der Animation (weapons.js boltPhase): entriegeln, zurück, vor, verriegeln
      const [up, back, fwd, lock] = G.bolt;
      this.layerNoise(out, t + up, { dur: 0.035, f: 3000, q: 5, gain: 0.12 });
      this.layerNoise(out, t + back, { dur: 0.07, f: 1500, f2: 2400, q: 2.5, gain: 0.2, attack: 0.01 });
      this.layerNoise(out, t + back + 0.04, { dur: 0.03, f: 2900, q: 6, gain: 0.14 });
      this.layerNoise(out, t + fwd, { dur: 0.06, f: 2300, f2: 1400, q: 2.5, gain: 0.2, attack: 0.008 });
      this.layerNoise(out, t + lock, { dur: 0.04, f: 2000, q: 5, gain: 0.2 });
    }
    if (G.mech) {
      // Repetieren bzw. Pumpen: zwei metallische Klicks
      this.layerNoise(out, t + G.mech, { dur: 0.04, f: 2600, q: 4, gain: 0.16 });
      this.layerNoise(out, t + G.mech + 0.11, { dur: 0.05, f: 1900, q: 4, gain: 0.2 });
    }
  }

  // Nachladen (plan aus scene/reload.js): alle Klicks im Takt der Animation, gleich vorab eingeplant.
  // Rückgabe: Ausgang, damit ein Abbruch die noch ausstehenden Geräusche stummschalten kann (stopReload).
  reload(plan, spot = 1, from = 0) {
    if (!plan) return null;
    const v = this.voice(spot, plan.time + 0.3, 0.06);
    if (!v) return null;
    const { out } = v;
    const t0 = v.t - from;
    const at = (u) => t0 + u * plan.time;
    const click = (t, f, gain = 0.16, dur = 0.035, q = 5) => { if (t >= v.t - 0.01) this.layerNoise(out, t, { dur, f: f * vary(1, 0.05), q, gain }); };
    const slide = (t, f, f2, gain = 0.14, dur = 0.08) => { if (t >= v.t - 0.01) this.layerNoise(out, t, { dur, f, f2, q: 2.2, gain, attack: 0.01 }); };
    const thud = (t, gain = 0.12) => { if (t >= v.t - 0.01) this.layerTone(out, t, { f: 180, f2: 90, dur: 0.08, gain }); };
    if (plan.style === 'shell') {
      // Schrotflinte: je Patrone ein Schieben mit Klick, am Ende ggf. Pumpen
      const intro = 0.6 * plan.start;
      for (let i = 0; i < plan.shells; i++) {
        const t = t0 + intro + (i + 0.55) * plan.per;
        slide(t, 1200, 1900, 0.12, 0.07);
        click(t + 0.07, 2400, 0.14);
      }
      if (plan.pump) {
        const tp = t0 + intro + plan.shells * plan.per + 0.4 * plan.start;
        const w = Math.max(0.1, plan.time - (tp - t0));
        slide(tp + 0.15 * w, 1500, 900, 0.2, 0.09);
        click(tp + 0.55 * w, 1900, 0.22, 0.05, 4);
      }
      return out;
    }
    if (plan.style === 'cylinder') {
      click(at(0.15), 2200, 0.16); // Trommel auf
      for (let i = 0; i < 4; i++) click(at(0.3) + i * 0.035, 4200 + i * 300, 0.05, 0.03, 8); // Hülsen fallen
      slide(at(0.62), 1700, 2300, 0.12, 0.06); // Schnelllader
      click(at(0.66), 2600, 0.12);
      click(at(0.79), 1800, 0.2, 0.05, 4); // Trommel zu
      return out;
    }
    if (plan.style === 'rocket') {
      slide(at(0.5), 500, 900, 0.2, 0.25); // Rakete gleitet ins Rohr
      click(at(0.74), 1300, 0.24, 0.06, 3);
      thud(at(0.74), 0.16);
      return out;
    }
    // Magazin: entriegeln, raus, fällt zu Boden, neues rein (Klack), bei leerer Waffe Verschluss vor
    click(at(0.14), 2800, 0.12);
    slide(at(0.17), 1300, 800, 0.12, 0.07);
    thud(at(0.38), 0.06);
    slide(at(0.6), 900, 1500, 0.1, 0.06);
    click(at(0.67), 1700, 0.24, 0.05, 3.5);
    thud(at(0.67), 0.1);
    if (plan.empty) {
      slide(at(0.8), 1600, 2400, 0.14, 0.06);
      click(at(0.85), 2100, 0.24, 0.05, 4);
    }
    return out;
  }

  // Panzerfaust: dumpfer Ausstoß, Druckwelle nach hinten, dann das Fauchen des Treibsatzes, das sich entfernt
  rocketLaunch(spot = 1) {
    const v = this.voice(spot, 1.6, 0.22);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.05);
    this.layerNoise(out, t, { dur: 0.05, type: 'highpass', f: 2400, gain: 0.4 });
    this.layerTone(out, t, { f: 110 * p, f2: 38, dur: 0.32, gain: 0.7 });
    this.layerNoise(out, t, { dur: 0.4, type: 'lowpass', f: 900 * p, f2: 120, q: 0.6, gain: 0.85, attack: 0.003, brown: true });
    // Treibsatz: zischendes Rauschen, das heller wird und dann verklingt
    this.layerNoise(out, t + 0.05, { dur: 1.2, f: 1800 * p, f2: 3600, q: 0.7, gain: 0.32, attack: 0.06 });
    this.layerTone(out, t + 0.06, { f: 520 * p, f2: 260, dur: 1.0, gain: 0.04, type: 'sawtooth', lp: 1800 });
  }

  // Klinge: Luftzug mit hellem Schliff
  swing(spot = 1) {
    const v = this.voice(spot, 0.35, 0.08);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.12);
    this.layerNoise(out, t, { dur: 0.2, f: 700 * p, f2: 2800 * p, q: 1.4, gain: 0.48, attack: 0.07 });
    this.layerTone(out, t + 0.05, { f: 3300 * p, dur: 0.16, gain: 0.025, type: 'sine' });
    this.layerTone(out, t + 0.05, { f: 4870 * p, dur: 0.12, gain: 0.015, type: 'sine' });
  }

  // Trefferbestätigung (eigener Treffer): kurzer Tick, Kopftreffer mit hellem „Ping“
  hit(head) {
    const v = this.voice(1, 0.4, 0.04);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.03);
    this.layerTone(out, t, { f: 1650 * p, dur: 0.06, gain: 0.32, type: 'triangle' });
    this.layerNoise(out, t, { dur: 0.02, type: 'highpass', f: 4000, gain: 0.18 });
    if (head) {
      this.layerTone(out, t + 0.012, { f: 2650 * p, dur: 0.32, gain: 0.13 });
      this.layerTone(out, t + 0.012, { f: 3975 * p, dur: 0.22, gain: 0.05 });
    }
  }

  // Treffer an einer Karosserie
  vehicleHit() {
    const v = this.voice(1, 0.2, 0.05);
    if (!v) return;
    const { out, t } = v;
    this.layerTone(out, t, { f: vary(640, 0.05), dur: 0.07, gain: 0.21, type: 'triangle' });
    this.layerNoise(out, t, { dur: 0.06, f: 3200, q: 5, gain: 0.2 });
  }

  // Selbst getroffen: dumpfer Schlag
  hurt() {
    const v = this.voice(1, 0.3, 0.04);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.08);
    this.layerTone(out, t, { f: 170 * p, f2: 65, dur: 0.17, gain: 0.42 });
    this.layerNoise(out, t, { dur: 0.13, type: 'lowpass', f: 700 * p, q: 0.6, gain: 0.35 });
    this.layerTone(out, t, { f: 240 * p, f2: 120, dur: 0.14, gain: 0.06, type: 'sawtooth', lp: 900 });
  }

  // ---------- Spielereignisse ----------

  // Aufheben: kleines Glöckchen aus der Pentatonik
  pickup() {
    const v = this.voice(1, 0.5, 0.15);
    if (!v) return;
    const { out, t } = v;
    const base = 880 * 2 ** ([0, 2, 4, 7][Math.floor(Math.random() * 4)] / 12);
    this.layerTone(out, t, { f: base, dur: 0.14, gain: 0.12, type: 'triangle' });
    this.layerTone(out, t, { f: base * 2, dur: 0.1, gain: 0.03 });
    this.layerTone(out, t + 0.07, { f: base * 1.5, dur: 0.28, gain: 0.12, type: 'triangle' });
    this.layerTone(out, t + 0.07, { f: base * 3, dur: 0.18, gain: 0.03 });
  }

  eliminated() {
    const v = this.voice(1, 1.4, 0.3);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.45, type: 'lowpass', f: 380, q: 0.6, gain: 0.4 });
    this.layerTone(out, t, { f: 392, f2: 98, dur: 1.05, gain: 0.16, type: 'sawtooth', lp: 1300 });
    this.layerTone(out, t, { f: 196, f2: 65, dur: 1.2, gain: 0.26, type: 'triangle' });
  }

  // Sieg: kurze Fanfare mit Schlussakkord
  victory() {
    const v = this.voice(1, 2.4, 0.3);
    if (!v) return;
    const { out, t } = v;
    [523.3, 659.3, 784, 1046.5].forEach((f, i) => {
      this.layerTone(out, t + i * 0.11, { f, dur: 0.22, gain: 0.13, type: 'triangle' });
      this.layerTone(out, t + i * 0.11, { f, dur: 0.18, gain: 0.04, type: 'square', lp: 2600 });
    });
    for (const f of [523.3, 659.3, 784, 1046.5]) {
      this.layerTone(out, t + 0.46, { f, dur: 1.6, gain: 0.07, type: 'triangle', attack: 0.02 });
      this.layerTone(out, t + 0.46, { f: f * 2, dur: 1.1, gain: 0.015, attack: 0.02 });
    }
    this.layerNoise(out, t + 0.46, { dur: 1.2, type: 'highpass', f: 7000, gain: 0.03, attack: 0.05 });
  }

  // Landung nach einem Fall
  land() {
    const v = this.voice(1, 0.3, 0.05);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.1);
    this.layerTone(out, t, { f: 115 * p, f2: 45, dur: 0.15, gain: 0.26 });
    this.layerNoise(out, t, { dur: 0.13, type: 'lowpass', f: 450 * p, q: 0.7, gain: 0.22 });
    this.layerNoise(out, t + 0.01, { dur: 0.06, f: 1700 * p, q: 1, gain: 0.05 });
  }

  // Doppelsprung: kurzer Luftstoß
  airJump(spot = 1) {
    const v = this.voice(spot, 0.35, 0.08);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.1);
    this.layerNoise(out, t, { dur: 0.26, f: 500 * p, f2: 1700 * p, q: 0.8, gain: 0.36, attack: 0.03 });
    this.layerTone(out, t, { f: 420 * p, f2: 700 * p, dur: 0.15, gain: 0.055 });
  }

  // Schritt: Ferse und Ballen, jedes Mal etwas anders; im Wasser ein Platschen
  step(spot = 1, wet = false) {
    const v = this.voice(spot, 0.2, 0.04);
    if (!v) return;
    const { out, t } = v;
    if (wet) {
      this.layerNoise(out, t, { dur: 0.12, f: vary(1100, 0.2), f2: 500, q: 1.2, gain: 0.3, attack: 0.008 });
      this.layerNoise(out, t + 0.03, { dur: 0.08, type: 'highpass', f: 3500, gain: 0.1 });
      return;
    }
    this.layerNoise(out, t, { dur: 0.055, type: 'lowpass', f: vary(650, 0.25), q: 0.9, gain: 0.4 });
    this.layerNoise(out, t + vary(0.045, 0.3), { dur: 0.04, f: vary(1700, 0.3), q: 1.1, gain: 0.14 });
  }

  beep() {
    this.tone(880, 0.12, 0.1, 'square');
  }

  // Leiser Klick für Knöpfe im Menü
  ui() {
    const v = this.voice(1, 0.1, 0);
    if (!v) return;
    this.layerTone(v.out, v.t, { f: vary(1250, 0.03), dur: 0.035, gain: 0.12, type: 'triangle' });
    this.layerNoise(v.out, v.t, { dur: 0.012, type: 'highpass', f: 5000, gain: 0.06 });
  }

  // ---------- Teams (Duo/Squad) ----------

  // Selbst niedergeschlagen: dumpfer Aufprall und absteigender Ton
  knocked() {
    const v = this.voice(1, 0.8, 0.2);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.32, type: 'lowpass', f: 280, q: 0.8, gain: 0.55 });
    this.layerTone(out, t, { f: 120, f2: 50, dur: 0.25, gain: 0.3 });
    this.layerTone(out, t + 0.05, { f: 330, f2: 140, dur: 0.6, gain: 0.15, type: 'triangle' });
  }

  // Gegner niedergeschlagen (vom eigenen Schuss): zwei kurze, helle Klicks
  knockConfirm() {
    const v = this.voice(1, 0.25, 0.05);
    if (!v) return;
    const { out, t } = v;
    this.layerTone(out, t, { f: 1180, dur: 0.07, gain: 0.11, type: 'square', lp: 4000 });
    this.layerTone(out, t + 0.07, { f: 880, dur: 0.11, gain: 0.1, type: 'square', lp: 3000 });
  }

  // Teammitglied am Boden: Warnsignal (zweimal fallender Ton)
  teamDown() {
    const v = this.voice(1, 0.5, 0.1);
    if (!v) return;
    const { out, t } = v;
    for (const d of [0, 0.2]) {
      this.layerTone(out, t + d, { f: 740, f2: 520, dur: 0.17, gain: 0.15, type: 'triangle' });
      this.layerTone(out, t + d, { f: 1480, f2: 1040, dur: 0.12, gain: 0.025 });
    }
  }

  // Wiederbeleben läuft: leiser Herzschlag-Puls (einmal pro Sekunde)
  reviveTick(progress = 0) {
    const v = this.voice(1, 0.25, 0.05);
    if (!v) return;
    const { out, t } = v;
    this.layerTone(out, t, { f: 220 + progress * 220, dur: 0.13, gain: 0.12 });
    this.layerTone(out, t + 0.04, { f: 330 + progress * 330, dur: 0.11, gain: 0.07 });
  }

  // Wiederbelebt: aufsteigender Dreiklang
  revived() {
    const v = this.voice(1, 0.6, 0.15);
    if (!v) return;
    const { out, t } = v;
    [[523.3, 0, 0.14], [659.3, 0.1, 0.14], [784, 0.2, 0.3]].forEach(([f, d, len]) => {
      this.layerTone(out, t + d, { f, dur: len, gain: 0.13, type: 'triangle' });
      this.layerTone(out, t + d, { f: f * 2, dur: len * 0.7, gain: 0.025 });
    });
  }

  // Rutschen über Gras/Kies
  slide() {
    const v = this.voice(1, 0.6, 0.05);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.55, f: vary(420, 0.1), f2: 250, q: 0.6, gain: 0.3, attack: 0.03 });
    this.layerNoise(out, t, { dur: 0.35, type: 'highpass', f: 2000, gain: 0.06, attack: 0.02 });
  }

  // Absprung vom Drachen: Luftstoß
  whoosh() {
    const v = this.voice(1, 0.9, 0.15);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.8, type: 'lowpass', f: 1100, f2: 260, q: 0.7, gain: 0.45, attack: 0.06 });
    this.layerNoise(out, t, { dur: 0.6, f: 600, f2: 1800, q: 1.2, gain: 0.12, attack: 0.15 });
  }

  // Fallschirm öffnet: Stoff knallt auf (kurzer, tiefer Schlag), danach flattert er kurz im Wind
  chuteOpen() {
    const v = this.voice(1, 0.9, 0.1);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.22, type: 'bandpass', f: 420, f2: 140, q: 1.1, gain: 0.55, attack: 0.008 });
    this.layerTone(out, t, { f: 92, f2: 55, dur: 0.2, gain: 0.35, type: 'sine', attack: 0.005 });
    this.layerNoise(out, t + 0.12, { dur: 0.7, f: 900, f2: 380, q: 2.2, gain: 0.12, attack: 0.08 });
  }

  // Drachenruf zu Beginn des Flugs: tiefes, rauhes Grollen mit Vibrato
  roar(spot = 1) {
    const v = this.voice(spot, 1.6, 0.5);
    if (!v) return;
    const { out, t } = v;
    const ctx = this.ctx;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 23;
    const depth = ctx.createGain();
    depth.gain.value = 0.35;
    const amp = ctx.createGain();
    amp.gain.value = 0.65;
    lfo.connect(depth).connect(amp.gain);
    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(380, t);
    formant.frequency.linearRampToValueAtTime(720, t + 0.5);
    formant.frequency.linearRampToValueAtTime(300, t + 1.3);
    formant.Q.value = 1.6;
    amp.connect(formant).connect(out);
    this.layerTone(amp, t, { f: 85, f2: 140, dur: 1.2, gain: 0.5, type: 'sawtooth', attack: 0.12 });
    this.layerTone(amp, t + 0.05, { f: 128, f2: 205, dur: 1.0, gain: 0.3, type: 'sawtooth', attack: 0.12 });
    this.layerNoise(out, t, { dur: 1.1, type: 'lowpass', f: 420, q: 0.8, gain: 0.3, attack: 0.15, brown: true });
    lfo.start(t);
    lfo.stop(t + 1.3);
  }

  // Flügelschlag (Luftdruck)
  flap(spot = 1) {
    const v = this.voice(spot, 0.6, 0.2);
    if (!v) return;
    this.layerNoise(v.out, v.t, { dur: 0.5, type: 'lowpass', f: 260, f2: 110, q: 0.9, gain: 0.12, attack: 0.12, brown: true });
  }

  // ---------- Shinkansen ----------

  // Warnglocke am Gleis (ein Schlag; der Aufrufer läutet im Takt)
  railBell(spot = 1) {
    const v = this.voice(spot, 0.5, 0.15);
    if (!v) return;
    this.layerTone(v.out, v.t, { f: 1480, dur: 0.42, gain: 0.16, type: 'triangle' });
    this.layerTone(v.out, v.t, { f: 2210, dur: 0.3, gain: 0.07, type: 'sine' });
    this.layerTone(v.out, v.t, { f: 3720, dur: 0.12, gain: 0.03, type: 'sine' });
  }

  // Signalhorn des Zuges: zwei hohe, gezogene Töne
  trainHorn(spot = 1) {
    const v = this.voice(spot, 1.7, 0.35);
    if (!v) return;
    for (const [at, f] of [[0, 660], [0.75, 554]]) {
      this.layerTone(v.out, v.t + at, { f, dur: 0.68, gain: 0.2, type: 'sawtooth', attack: 0.03, lp: 2400 });
      this.layerTone(v.out, v.t + at, { f: f * 1.5, dur: 0.68, gain: 0.08, type: 'square', attack: 0.03, lp: 2400 });
    }
  }

  // Fahrgeräusch als Dauerklang: Rollen, Fahrtwind und das helle Singen der Motoren.
  // Rückgabe { set(volume, pan, far, approach), stop() } oder null; approach −1 … 1 (Doppler-Anteil)
  trainLoop() {
    if (!this.ensure()) return null;
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 0;
    const roll = ctx.createBufferSource();
    roll.buffer = this.brown;
    roll.loop = true;
    const rollF = ctx.createBiquadFilter();
    rollF.type = 'lowpass';
    rollF.frequency.value = 380;
    const rollG = ctx.createGain();
    rollG.gain.value = 0.9;
    roll.connect(rollF).connect(rollG).connect(out);
    const wind = ctx.createBufferSource();
    wind.buffer = this.white;
    wind.loop = true;
    const windF = ctx.createBiquadFilter();
    windF.type = 'bandpass';
    windF.frequency.value = 1300;
    windF.Q.value = 0.6;
    const windG = ctx.createGain();
    windG.gain.value = 0.35;
    wind.connect(windF).connect(windG).connect(out);
    const whine = ctx.createOscillator();
    whine.type = 'triangle';
    whine.frequency.value = 1180;
    const whineG = ctx.createGain();
    whineG.gain.value = 0.05;
    whine.connect(whineG).connect(out);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 9000;
    out.connect(lp);
    let tail = lp;
    let panner = null;
    if (ctx.createStereoPanner) {
      panner = ctx.createStereoPanner();
      lp.connect(panner);
      tail = panner;
    }
    tail.connect(this.sfxBus);
    const nodes = [roll, wind, whine];
    for (const n of nodes) n.start();
    let stopped = false;
    return {
      set: (volume, pan = 0, far = 0, approach = 0) => {
        if (stopped) return;
        const t = ctx.currentTime;
        out.gain.setTargetAtTime(Math.max(0, Math.min(1, volume)) * 0.55, t, 0.06);
        lp.frequency.setTargetAtTime(700 + 12000 * (1 - far) ** 2, t, 0.06);
        whine.frequency.setTargetAtTime(1180 * (1 + 0.12 * approach), t, 0.05);
        if (panner) panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.05);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        const t = ctx.currentTime;
        out.gain.cancelScheduledValues(t);
        out.gain.setTargetAtTime(0, t, 0.08);
        for (const n of nodes) n.stop(t + 0.5);
        setTimeout(() => tail.disconnect(), 600);
      },
    };
  }

  // ---------- Fahrzeuge ----------

  // Laufender Motor als Dauerklang (null, wenn kein Audio möglich). Rückgabe: { set(rpm, last, volume, pan), stop() }
  // rpm 0 … 1 (Leerlauf … Drehzahlgrenze), last 0 … 1 (Gas), volume 0 … 1, pan -1 … 1
  engine(kind) {
    if (!this.ensure()) return null;
    const ctx = this.ctx;
    const moto = kind === 'moto';
    const base = moto ? 46 : kind === 'sport' ? 40 : 32; // Hz im Leerlauf
    const top = moto ? 190 : kind === 'sport' ? 210 : 120; // Sportwagen dreht am höchsten
    const out = ctx.createGain();
    out.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = moto ? 4 : 2.5;
    filter.frequency.value = 400;
    // Zwei leicht verstimmte Sägezähne und ein Rechteck eine Oktave tiefer ergeben das Brummen
    const a = ctx.createOscillator();
    const b = ctx.createOscillator();
    const sub = ctx.createOscillator();
    a.type = 'sawtooth';
    b.type = 'sawtooth';
    sub.type = 'square';
    const subGain = ctx.createGain();
    subGain.gain.value = moto ? 0.25 : 0.45;
    // Zündtakt: schnelles Flattern der Lautstärke (beim Motorrad stärker)
    const pulse = ctx.createOscillator();
    pulse.type = 'square';
    const pulseDepth = ctx.createGain();
    pulseDepth.gain.value = moto ? 0.35 : 0.18;
    const amp = ctx.createGain();
    amp.gain.value = 0.7;
    pulse.connect(pulseDepth).connect(amp.gain);
    a.connect(filter);
    b.connect(filter);
    sub.connect(subGain).connect(filter);
    // Ansaugrauschen, das mit dem Gas lauter wird
    const hiss = ctx.createBufferSource();
    hiss.buffer = this.white;
    hiss.loop = true;
    const hissFilter = ctx.createBiquadFilter();
    hissFilter.type = 'bandpass';
    hissFilter.frequency.value = 900;
    hissFilter.Q.value = 0.8;
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0;
    hiss.connect(hissFilter).connect(hissGain).connect(out);
    filter.connect(amp).connect(out);
    let tail = out;
    let panner = null;
    if (ctx.createStereoPanner) {
      panner = ctx.createStereoPanner();
      out.connect(panner);
      tail = panner;
    }
    tail.connect(this.sfxBus);
    const nodes = [a, b, sub, pulse, hiss];
    const setFreq = (rpm, when) => {
      const f = base + (top - base) * rpm;
      a.frequency.setTargetAtTime(f, when, 0.06);
      b.frequency.setTargetAtTime(f * 1.012, when, 0.06);
      sub.frequency.setTargetAtTime(f * 0.5, when, 0.06);
      pulse.frequency.setTargetAtTime(f * (moto ? 0.5 : 0.25), when, 0.06);
    };
    setFreq(0, ctx.currentTime);
    for (const n of nodes) n.start();
    let stopped = false;
    return {
      set: (rpm, load, volume, pan = 0) => {
        if (stopped) return;
        const t = ctx.currentTime;
        const r = Math.max(0, Math.min(1, rpm));
        setFreq(r, t);
        filter.frequency.setTargetAtTime(260 + r * (moto ? 1500 : 900) + load * 500, t, 0.08);
        hissFilter.frequency.setTargetAtTime(700 + r * 1400, t, 0.08);
        hissGain.gain.setTargetAtTime(0.03 + 0.07 * load * (0.4 + r), t, 0.08);
        if (panner) panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.05);
        out.gain.setTargetAtTime(Math.max(0, Math.min(1, volume)) * (0.09 + 0.055 * load + 0.035 * r), t, 0.08);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        const t = ctx.currentTime;
        out.gain.cancelScheduledValues(t);
        out.gain.setTargetAtTime(0, t, 0.05);
        for (const n of nodes) n.stop(t + 0.3);
        setTimeout(() => tail.disconnect(), 400);
      },
    };
  }

  // Einsteigen: Tür bzw. Seitenständer, dann Anlasser und kurzes Aufheulen
  vehicleEnter(kind, spot = 1) {
    const v = this.voice(spot, 1.3, 0.08);
    if (!v) return;
    const { out, t } = v;
    if (kind === 'moto') {
      this.layerNoise(out, t, { dur: 0.06, f: 2600, q: 3, gain: 0.25 });
      this.layerTone(out, t + 0.12, { f: 70, f2: 210, dur: 0.5, gain: 0.16, type: 'sawtooth', lp: 900 });
      this.layerNoise(out, t + 0.12, { dur: 0.4, type: 'lowpass', f: 500, gain: 0.12 });
    } else {
      this.layerNoise(out, t, { dur: 0.12, type: 'lowpass', f: 180, q: 0.9, gain: 0.5 }); // Tür zu
      this.layerTone(out, t + 0.02, { f: 160, dur: 0.05, gain: 0.08, type: 'square', lp: 1200 });
      // Anlasser: schnelles Rattern
      for (let i = 0; i < 5; i++) this.layerTone(out, t + 0.18 + i * 0.08, { f: 55 + i * 4, f2: 40, dur: 0.07, gain: 0.1, type: 'square', lp: 900 });
      this.layerTone(out, t + 0.6, { f: 48, f2: 120, dur: 0.55, gain: 0.14, type: 'sawtooth', lp: 800 });
    }
  }

  // Aussteigen: Tür auf und zu bzw. Ständer
  vehicleExit(kind, spot = 1) {
    const v = this.voice(spot, 0.5, 0.08);
    if (!v) return;
    const { out, t } = v;
    if (kind === 'moto') this.layerNoise(out, t, { dur: 0.08, f: 2200, q: 3, gain: 0.22 });
    else {
      this.layerNoise(out, t, { dur: 0.08, f: 900, q: 1.2, gain: 0.18 });
      this.layerNoise(out, t + 0.25, { dur: 0.14, type: 'lowpass', f: 170, q: 0.9, gain: 0.45 });
    }
  }

  // Aufprall: dumpfer Schlag und Blech, lauter bei mehr Tempo
  crash(intensity = 10, spot = 1) {
    const k = Math.min(1, intensity / 20);
    const s = typeof spot === 'number' ? spot * k : { ...spot, gain: spot.gain * k };
    const v = this.voice(s, 0.8, 0.15);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.25 + k * 0.2, type: 'lowpass', f: 160, q: 0.7, gain: 0.8, brown: true });
    this.layerNoise(out, t, { dur: 0.18, f: vary(1600, 0.15), q: 1.4, gain: 0.35 });
    this.layerTone(out, t, { f: 320, f2: 140, dur: 0.22, gain: 0.08, type: 'square', lp: 1500 });
    if (k > 0.5) this.layerTone(out, t + 0.03, { f: vary(980, 0.08), f2: 720, dur: 0.3, gain: 0.05, type: 'triangle' }); // klirrendes Blech
  }

  // Explosion: Knall, tiefer Druck, langes Grollen und herabfallende Teile
  explosion(spot = 1) {
    const v = this.voice(spot, 2.6, 0.35);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.09, type: 'highpass', f: 1500, gain: 0.55 });
    this.layerTone(out, t, { f: vary(90, 0.1), f2: 28, dur: 0.9, gain: 0.75 });
    this.layerNoise(out, t, { dur: 2.2, type: 'lowpass', f: 700, f2: 70, q: 0.7, gain: 0.95, attack: 0.008, brown: true });
    this.layerNoise(out, t, { dur: 0.5, f: 2200, f2: 600, q: 0.6, gain: 0.35 });
    this.layerNoise(out, t + 0.15, { dur: 0.7, f: 3200, q: 2, gain: 0.07, attack: 0.05 });
  }

  // ---------- Ausrüstung (1.42.0) ----------

  // Holz splittert (Treffer auf Zaun oder Bretterwand): trockenes Knacken
  woodHit(spot = 1) {
    const v = this.voice(spot, 0.2, 0.06);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.12);
    this.layerNoise(out, t, { dur: 0.05, f: 1400 * p, q: 2.2, gain: 0.32 });
    this.layerTone(out, t, { f: 260 * p, f2: 180, dur: 0.06, gain: 0.1, type: 'triangle' });
  }

  // Holzteil bricht: Krachen, dann klappernde Bretter
  woodBreak(spot = 1) {
    const v = this.voice(spot, 1.1, 0.12);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.08);
    this.layerNoise(out, t, { dur: 0.16, type: 'lowpass', f: 900 * p, q: 0.8, gain: 0.55, brown: true });
    this.layerNoise(out, t, { dur: 0.09, f: 2100 * p, q: 1.6, gain: 0.4 });
    this.layerTone(out, t, { f: 150 * p, f2: 70, dur: 0.2, gain: 0.22 });
    for (let i = 0; i < 4; i++) {
      const d = 0.18 + i * 0.11 + Math.random() * 0.05;
      this.layerNoise(out, t + d, { dur: 0.04, f: vary(1100, 0.3), q: 3, gain: 0.16 / (1 + i * 0.5) });
    }
  }

  // Heil-Item: n = 0 Verband (Stoff reißt), 1 Medikit (Klicken + Zischen), 2 Schildtrank (Glas, Schlucken)
  healStart(n, spot = 1) {
    const v = this.voice(spot, 0.7, 0.06);
    if (!v) return;
    const { out, t } = v;
    if (n === 0) {
      this.layerNoise(out, t, { dur: 0.32, f: 3200, f2: 1800, q: 0.8, gain: 0.18, attack: 0.03 });
      this.layerNoise(out, t + 0.36, { dur: 0.22, f: 2600, f2: 1500, q: 0.8, gain: 0.14, attack: 0.03 });
    } else if (n === 1) {
      this.layerNoise(out, t, { dur: 0.03, f: 4200, q: 5, gain: 0.2 });
      this.layerNoise(out, t + 0.08, { dur: 0.03, f: 3600, q: 5, gain: 0.18 });
      this.layerNoise(out, t + 0.22, { dur: 0.4, type: 'highpass', f: 3000, gain: 0.08, attack: 0.05 });
    } else {
      this.layerTone(out, t, { f: 2400, f2: 2300, dur: 0.12, gain: 0.05, type: 'triangle' });
      this.layerNoise(out, t + 0.05, { dur: 0.05, f: 900, q: 3, gain: 0.18 });
      this.layerTone(out, t + 0.2, { f: 340, f2: 520, dur: 0.18, gain: 0.08 });
    }
  }

  // Heilung fertig: aufsteigender heller Klang (Schild: bläulicher Glanz)
  healDone(n, spot = 1) {
    const v = this.voice(spot, 0.8, 0.2);
    if (!v) return;
    const { out, t } = v;
    const base = n === 2 ? 660 : 523;
    [0, 4, 7, 12].forEach((st, i) => this.layerTone(out, t + i * 0.06, { f: base * 2 ** (st / 12), dur: 0.3, gain: 0.08, type: 'triangle' }));
    if (n === 2) this.layerNoise(out, t, { dur: 0.4, f: 5200, q: 1.2, gain: 0.05, attack: 0.05 });
  }

  // Weste oder Helm angelegt: Stoff und Klettverschluss, Metall beim Helm
  gearOn(helmet = false) {
    const v = this.voice(1, 0.5, 0.08);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.16, f: 1800, f2: 900, q: 0.7, gain: 0.22, attack: 0.02 });
    this.layerNoise(out, t + 0.18, { dur: 0.12, f: 3200, q: 1.2, gain: 0.18 });
    if (helmet) this.layerTone(out, t + 0.05, { f: 1250, f2: 1180, dur: 0.18, gain: 0.07, type: 'triangle' });
  }

  // Versorgungskiste angekündigt: zwei Funkpieptöne
  airdropAlert() {
    const v = this.voice(1, 0.9, 0.15);
    if (!v) return;
    const { out, t } = v;
    this.layerTone(out, t, { f: 880, dur: 0.14, gain: 0.1, type: 'square', lp: 2400 });
    this.layerTone(out, t + 0.2, { f: 1175, dur: 0.22, gain: 0.1, type: 'square', lp: 2400 });
  }

  // Versorgungskiste landet: dumpfer Aufprall
  airdropLand(spot = 1) {
    const v = this.voice(spot, 0.9, 0.2);
    if (!v) return;
    const { out, t } = v;
    this.layerTone(out, t, { f: 110, f2: 45, dur: 0.35, gain: 0.55 });
    this.layerNoise(out, t, { dur: 0.3, type: 'lowpass', f: 500, q: 0.7, gain: 0.5, brown: true });
    this.layerNoise(out, t + 0.02, { dur: 0.08, f: 1300, q: 1.5, gain: 0.2 });
  }

  // Versorgungskiste geöffnet: Riegel, Deckel knarrt auf
  airdropOpen(spot = 1) {
    const v = this.voice(spot, 0.9, 0.15);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.04, f: 2600, q: 4, gain: 0.3 });
    this.layerNoise(out, t + 0.1, { dur: 0.04, f: 2300, q: 4, gain: 0.26 });
    this.layerTone(out, t + 0.18, { f: 210, f2: 330, dur: 0.45, gain: 0.07, type: 'sawtooth', lp: 900 });
    [0, 4, 7].forEach((st, i) => this.layerTone(out, t + 0.45 + i * 0.07, { f: 784 * 2 ** (st / 12), dur: 0.35, gain: 0.07, type: 'triangle' }));
  }

  // Granate werfen: Stift ziehen (heller Ring), Bügel springt ab, Luftzug des Wurfs
  grenadeThrow(spot = 1) {
    const v = this.voice(spot, 0.6, 0.08);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.06);
    this.layerNoise(out, t, { dur: 0.035, f: 4200 * p, q: 5, gain: 0.18 });
    this.layerTone(out, t + 0.01, { f: 2900 * p, f2: 2600, dur: 0.12, gain: 0.03, type: 'triangle' });
    this.layerNoise(out, t + 0.12, { dur: 0.03, f: 2300 * p, q: 4, gain: 0.2 });
    this.layerNoise(out, t + 0.16, { dur: 0.22, f: 600 * p, f2: 2400, q: 1.2, gain: 0.32, attack: 0.08 });
  }

  // Sicherungsstift wird gezogen: helles Klicken mit kurzem Metallschaben
  grenadePin(spot = 1) {
    const v = this.voice(spot, 0.2, 0.08);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.05);
    this.layerNoise(out, t, { dur: 0.05, f: 5200 * p, f2: 3600, q: 3, gain: 0.12 });
    this.layerTone(out, t + 0.045, { f: 3400 * p, f2: 3100, dur: 0.05, gain: 0.04, type: 'triangle' });
    this.layerNoise(out, t + 0.045, { dur: 0.02, f: 6000 * p, q: 6, gain: 0.22 });
  }

  // Granate schlägt auf: kurzes metallisches Klacken
  grenadeBounce(spot = 1) {
    const v = this.voice(spot, 0.25, 0.1);
    if (!v) return;
    const { out, t } = v;
    const p = vary(1, 0.12);
    this.layerNoise(out, t, { dur: 0.04, f: 1700 * p, q: 3, gain: 0.3 });
    this.layerTone(out, t, { f: 820 * p, f2: 610, dur: 0.07, gain: 0.06, type: 'triangle' });
  }

  // Rauchgranate zündet: Ploppen und langes Zischen, das leiser wird
  smokeHiss(spot = 1) {
    const v = this.voice(spot, 4.2, 0.2);
    if (!v) return;
    const { out, t } = v;
    this.layerTone(out, t, { f: 180, f2: 70, dur: 0.12, gain: 0.25 });
    this.layerNoise(out, t, { dur: 0.06, type: 'highpass', f: 1800, gain: 0.25 });
    this.layerNoise(out, t + 0.04, { dur: 4, f: 3800, f2: 2200, q: 0.6, gain: 0.26, attack: 0.15 });
    this.layerNoise(out, t + 0.04, { dur: 3.2, type: 'lowpass', f: 900, f2: 300, q: 0.5, gain: 0.18, attack: 0.2, brown: true });
  }

  // Quietschende Reifen (Handbremse, scharfe Kurve)
  skid(volume = 1) {
    const v = this.voice(volume, 0.35, 0.05);
    if (!v) return;
    const { out, t } = v;
    this.layerNoise(out, t, { dur: 0.28, f: vary(2400, 0.05), q: 6, gain: 0.16, attack: 0.02 });
    this.layerTone(out, t, { f: 1250 + Math.random() * 200, f2: 1100, dur: 0.26, gain: 0.025, type: 'triangle', attack: 0.02 });
  }

  // ---------- Umgebungsgeräusche ----------
  // Leise, endlose Grundgeräusche je Karte (Tal: Wind, Vögel, Wasser; Stadt: Rauschen, Krähen,
  // Ampel-Piepen an der Kreuzung, ferne Züge). Läuft über einen eigenen Bus in den Effekte-Bus
  // (Regler „Effekte“ und Stummschaltung gelten mit) und belegt keine der MAX_VOICES-Stimmen,
  // verdrängt also keine Schüsse. Vögel und Krähen kommen von links/rechts und haben etwas Hall. Lautstärke folgt der Lage (siehe game.js -> ambienceInfo).
  startAmbience(kind) {
    this.stopAmbience();
    if (!this.ensure()) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const bus = ctx.createGain();
    bus.gain.setValueAtTime(0, t);
    bus.gain.linearRampToValueAtTime(1, t + 3);
    bus.connect(this.sfxBus);
    const loop = (type, freq, q, gain, brown = false) => {
      const src = ctx.createBufferSource();
      src.buffer = brown ? this.brown : this.white;
      src.loop = true;
      // jede Schleife an einer anderen Stelle beginnen, damit sich nichts hörbar wiederholt
      src.playbackRate.value = 0.9 + Math.random() * 0.2;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(f).connect(g).connect(bus);
      src.start(t, Math.random() * 0.9);
      return { src, f, g };
    };
    const city = kind === 'city';
    this.amb = {
      city, bus,
      wind: loop('lowpass', city ? 380 : 520, 0.4, 0.05),
      water: loop('bandpass', 1100, 0.5, 0),
      hum: city ? loop('lowpass', 220, 0.6, 0.07, true) : null,
      roar: city ? loop('bandpass', 420, 0.8, 0, true) : null, // Brausen der Brände (verwüstetes Tokio)
      next: { bird: 1.5, crow: 6, train: 25 + Math.random() * 20, piyo: 0, gust: 0, crackle: 0 },
      info: null,
    };
  }

  stopAmbience() {
    const a = this.amb;
    if (!a || !this.ctx) return;
    this.amb = null;
    const t = this.ctx.currentTime;
    a.bus.gain.cancelScheduledValues(t);
    a.bus.gain.setValueAtTime(a.bus.gain.value, t);
    a.bus.gain.linearRampToValueAtTime(0, t + 0.6);
    for (const n of [a.wind, a.water, a.hum, a.roar]) if (n) n.src.stop(t + 0.7);
    setTimeout(() => a.bus.disconnect(), 900);
  }

  // info: { water: 0..1 (Nähe zu Wasser), height: Meter über Grund, crossing: 0..1 (Nähe zur Kreuzung) }
  updateAmbience(dt, info) {
    const a = this.amb;
    if (!a || !this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    const high = Math.min(1, Math.max(0, (info.height - 8) / 40)); // hoch in der Luft: mehr Wind, weniger Leben
    const n = a.next;
    // Windböen
    n.gust -= dt;
    if (n.gust <= 0) {
      n.gust = 2 + Math.random() * 4;
      const base = a.city ? 0.03 : 0.045;
      a.wind.g.gain.setTargetAtTime(base * (0.6 + Math.random() * 0.9) + high * 0.09, t, 1.2);
      a.wind.f.frequency.setTargetAtTime((a.city ? 330 : 450) + Math.random() * 300 + high * 400, t, 1.5);
    }
    a.water.g.gain.setTargetAtTime(0.07 * info.water * (1 - high), t, 0.4);
    if (a.hum) a.hum.g.gain.setTargetAtTime(0.07 * (1 - high * 0.6), t, 0.5);
    // Feuer in der Nähe: Brausen und unregelmäßiges Knacken aus Richtung des Brandherds
    const fire = info.fire || 0;
    if (a.roar) a.roar.g.gain.setTargetAtTime(0.16 * fire, t, 0.4);
    if (fire > 0.03) {
      n.crackle -= dt;
      if (n.crackle <= 0) {
        n.crackle = 0.04 + Math.random() * 0.2 / (0.4 + fire);
        const pan = this.spot(info.fireX ?? 0, info.fireZ ?? 0, 200).pan;
        this.crackle(a.bus, 0.07 * fire * (0.3 + Math.random() * 0.7), pan);
      }
    }
    const life = 1 - high;
    if (life < 0.05) return;
    if (!a.city) {
      // Vogelgezwitscher
      n.bird -= dt;
      if (n.bird <= 0) {
        n.bird = 1.2 + Math.random() * 4;
        this.birdSong(a.bus, 0.022 * life * (0.5 + Math.random() * 0.5), Math.random() * 1.6 - 0.8);
      }
      return;
    }
    n.crow -= dt;
    if (n.crow <= 0) {
      n.crow = 9 + Math.random() * 16;
      this.crow(a.bus, 0.03 * life * (0.4 + Math.random() * 0.6), Math.random() * 1.6 - 0.8);
    }
    n.train -= dt;
    if (n.train <= 0) {
      n.train = 40 + Math.random() * 35;
      this.distantTrain(a.bus, 0.06 * life);
    }
    // Ampel-Piepton (Fußgängerampel „piyo piyo“) in der Nähe der großen Kreuzung
    if (info.crossing > 0.02) {
      n.piyo -= dt;
      if (n.piyo <= 0) {
        n.piyo = 1.1;
        const g = 0.03 * info.crossing * life;
        const pan = this.spot(info.crossingX ?? 0, info.crossingZ ?? 0, 200).pan;
        this.ambTone(a.bus, 2900, 0.09, g, 'sine', 2300, 0, pan);
        this.ambTone(a.bus, 2900, 0.09, g, 'sine', 2300, 0.32, pan);
      }
    }
  }

  // Ein Knacken im Feuer: sehr kurzer, heller Rauschstoß
  crackle(bus, gain, pan) {
    const ctx = this.ctx;
    const out = this.ambOut(bus, pan, 0.1);
    const t = ctx.currentTime + Math.random() * 0.02;
    const src = ctx.createBufferSource();
    src.buffer = this.white;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1800 + Math.random() * 3500;
    f.Q.value = 1.2;
    const g = ctx.createGain();
    const dur = 0.012 + Math.random() * 0.035;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(out);
    src.start(t, Math.random() * 0.9);
    src.stop(t + dur + 0.01);
  }

  // Ausgang mit Stereo-Position und etwas Hall (für Vögel, Krähen, Ampel)
  ambOut(bus, pan, send = 0.25) {
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(bus);
    const r = this.ctx.createGain();
    r.gain.value = send;
    p.connect(r).connect(this.reverb);
    return p;
  }

  ambTone(out, freq, duration, gain, type, slideTo, delay, pan = null) {
    if (pan !== null) out = this.ambOut(out, pan, 0.15);
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + duration);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.02, duration / 3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + duration + 0.02);
  }

  // kurze Folge heller, gleitender Pfiffe
  birdSong(bus, gain, pan) {
    const out = this.ambOut(bus, pan);
    const base = 2600 + Math.random() * 2200;
    const notes = 2 + Math.floor(Math.random() * 5);
    let at = 0;
    for (let i = 0; i < notes; i++) {
      const f = base * (0.85 + Math.random() * 0.35);
      const d = 0.05 + Math.random() * 0.08;
      this.ambTone(out, f, d, gain, 'sine', f * (Math.random() < 0.5 ? 1.35 : 0.75), at);
      at += d + 0.03 + Math.random() * 0.08;
    }
  }

  // „Krah“ einer Krähe, zwei bis drei Mal
  crow(bus, gain, pan) {
    const out = this.ambOut(bus, pan, 0.35);
    const calls = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < calls; i++) {
      const t = this.ctx.currentTime + i * 0.42;
      const o = this.ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(560, t);
      o.frequency.exponentialRampToValueAtTime(420, t + 0.26);
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 1000;
      f.Q.value = 1.6;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      o.connect(f).connect(g).connect(out);
      o.start(t);
      o.stop(t + 0.3);
    }
  }

  // ferner Zug: tiefes Anschwellen mit rhythmischem Rattern
  distantTrain(bus, gain) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const len = 9;
    const src = ctx.createBufferSource();
    src.buffer = this.brown;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 260;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + len * 0.45);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    src.connect(f).connect(g).connect(bus);
    src.start(t);
    src.stop(t + len + 0.1);
    // Schienenstöße: Doppelschläge im Takt
    for (let k = 0; k < 10; k++) {
      const at = 1.5 + k * 0.62;
      const env = Math.sin((at / len) * Math.PI);
      for (const off of [0, 0.13]) {
        const tt = t + at + off;
        const s2 = ctx.createBufferSource();
        s2.buffer = this.white;
        const f2 = ctx.createBiquadFilter();
        f2.type = 'bandpass';
        f2.frequency.value = 400;
        f2.Q.value = 1.2;
        const g2 = ctx.createGain();
        g2.gain.setValueAtTime(gain * 0.5 * env, tt);
        g2.gain.exponentialRampToValueAtTime(0.0001, tt + 0.07);
        s2.connect(f2).connect(g2).connect(bus);
        s2.start(tt);
        s2.stop(tt + 0.08);
      }
    }
  }
}
