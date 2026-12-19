// Anpassbare Tastenbelegung für Maus und Tastatur, gespeichert im Browser (localStorage).
// Jede Aktion hat zwei Felder (Haupt- und Zweittaste). Codes sind KeyboardEvent.code-Werte
// oder „Mouse0“…„Mouse4“ für Maustasten.

const STORAGE = 'kumo.keys';

export const ACTIONS = [
  { id: 'fwd', label: 'Forward', keys: ['KeyW', 'ArrowUp'] },
  { id: 'back', label: 'Backward', keys: ['KeyS', 'ArrowDown'] },
  { id: 'left', label: 'Left', keys: ['KeyA', 'ArrowLeft'] },
  { id: 'right', label: 'Right', keys: ['KeyD', 'ArrowRight'] },
  { id: 'jump', label: 'Jump / Double jump / Bail out', keys: ['Space', ''] },
  { id: 'sprint', label: 'Sprint / Dive', keys: ['ShiftLeft', ''] },
  { id: 'crouch', label: 'Crouch / Slide', keys: ['KeyC', ''] },
  { id: 'fire', label: 'Attack / Shoot', keys: ['Mouse0', ''] },
  { id: 'aim', label: 'Aim / Scope (hold)', keys: ['Mouse2', ''] },
  { id: 'reload', label: 'Reload', keys: ['KeyR', ''] },
  { id: 'use', label: 'Pick up / Swap', keys: ['KeyE', ''] },
  { id: 'vehicle', label: 'Enter / Exit (vehicle)', keys: ['KeyF', ''] },
  { id: 'seat', label: 'Switch seat (vehicle)', keys: ['KeyX', ''] },
  { id: 'frag', label: 'Frag grenade (hold = aim, release = throw)', keys: ['KeyG', ''] },
  { id: 'smoke', label: 'Smoke grenade (hold = aim, release = throw)', keys: ['KeyH', ''] },
  { id: 'heal', label: 'Heal (best item)', keys: ['KeyQ', ''] },
  { id: 'bandage', label: 'Use bandage', keys: ['Digit5', ''] },
  { id: 'medkit', label: 'Use medkit', keys: ['Digit6', ''] },
  { id: 'potion', label: 'Use shield potion', keys: ['Digit7', ''] },
  { id: 'slot1', label: 'Melee (slot 1)', keys: ['Digit1', ''] },
  { id: 'slot2', label: 'Weapon 2', keys: ['Digit2', ''] },
  { id: 'slot3', label: 'Weapon 3', keys: ['Digit3', ''] },
  { id: 'slot4', label: 'Weapon 4 (Yuna only)', keys: ['Digit4', ''] },
  { id: 'scores', label: 'Player list', keys: ['Tab', ''] },
  { id: 'map', label: 'Big map', keys: ['KeyM', ''] },
];

// Tasten, die der Browser selbst braucht und die nicht belegt werden können
export const RESERVED = new Set(['Escape', 'F5', 'F11', 'F12', 'MetaLeft', 'MetaRight']);

const NAMES = {
  Space: 'Space', ShiftLeft: 'Shift', ShiftRight: 'Right Shift', ControlLeft: 'Ctrl', ControlRight: 'Right Ctrl',
  AltLeft: 'Alt', AltRight: 'Alt Gr', Tab: 'Tab', Enter: 'Enter', Backspace: '⌫', CapsLock: 'Caps Lock',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Mouse0: 'Left click', Mouse1: 'Middle click', Mouse2: 'Right click', Mouse3: 'Mouse 4', Mouse4: 'Mouse 5',
  Insert: 'Ins', Delete: 'Del', Home: 'Home', End: 'End', PageUp: 'Page ↑', PageDown: 'Page ↓',
};
// Satzzeichen-Tasten: zuerst das echte Tastaturlayout (z. B. QWERTZ: Minus = „ß“), sonst US-Belegung
const PUNCT = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'",
  Backslash: '\\', IntlBackslash: '<', Comma: ',', Period: '.', Slash: '/',
};

// Tastaturlayout des Rechners (z. B. QWERTZ: KeyY = „Z“), wenn der Browser es verrät
let layout = null;
navigator.keyboard?.getLayoutMap?.().then((m) => { layout = m; }).catch(() => {});

export function keyName(code) {
  if (!code) return '–';
  if (NAMES[code]) return NAMES[code];
  const fromLayout = layout?.get(code);
  if (fromLayout && fromLayout.trim()) return fromLayout.toUpperCase();
  if (PUNCT[code]) return PUNCT[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}

function defaults() {
  return Object.fromEntries(ACTIONS.map((a) => [a.id, [...a.keys]]));
}

export class Keybinds {
  constructor() {
    this.map = defaults();
    this.listeners = [];
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE) || 'null');
      if (saved && typeof saved === 'object') {
        for (const a of ACTIONS) {
          const v = saved[a.id];
          if (Array.isArray(v)) this.map[a.id] = [0, 1].map((i) => (typeof v[i] === 'string' && !RESERVED.has(v[i]) ? v[i] : ''));
        }
        // Neue Aktion (nach dem Speichern dazugekommen): Standardtaste nur nehmen, wenn sie noch frei ist
        for (const a of ACTIONS) {
          if (Array.isArray(saved[a.id])) continue;
          const used = new Set(ACTIONS.filter((o) => o !== a).flatMap((o) => this.map[o.id]));
          this.map[a.id] = this.map[a.id].map((c) => (c && used.has(c) ? '' : c));
        }
      }
    } catch { /* kaputter Eintrag: Standard verwenden */ }
    this.rebuild();
  }

  // Code → Aktionen (eine Taste gehört höchstens einer Aktion, Shift links/rechts zählen zusammen)
  rebuild() {
    this.byCode = new Map();
    for (const [id, codes] of Object.entries(this.map)) {
      for (const c of codes) {
        if (!c) continue;
        this.byCode.set(c, id);
        const twin = c.replace(/Left$/, 'Right');
        if (/^(Shift|Control|Alt)Left$/.test(c) && !this.byCode.has(twin)) this.byCode.set(twin, id);
      }
    }
  }

  actionFor(code) {
    return this.byCode.get(code) || null;
  }

  // Ist die Aktion gerade gedrückt? (pressed = Menge gedrückter Codes)
  held(action, pressed) {
    for (const c of pressed) if (this.byCode.get(c) === action) return true;
    return false;
  }

  get(action, slot = 0) {
    return this.map[action]?.[slot] || '';
  }

  // Taste setzen; war sie schon einer anderen Aktion zugeordnet, wird sie dort entfernt.
  // Gibt die Aktion zurück, der die Taste weggenommen wurde (oder null).
  set(action, slot, code) {
    if (!this.map[action] || RESERVED.has(code)) return null;
    let taken = null;
    if (code) {
      for (const [id, codes] of Object.entries(this.map)) {
        codes.forEach((c, i) => {
          if (c === code && !(id === action && i === slot)) {
            codes[i] = '';
            if (id !== action) taken = id;
          }
        });
      }
    }
    this.map[action][slot] = code;
    this.save();
    return taken;
  }

  resetAll() {
    this.map = defaults();
    this.save();
  }

  isDefault() {
    return ACTIONS.every((a) => a.keys.every((k, i) => this.map[a.id][i] === k));
  }

  save() {
    localStorage.setItem(STORAGE, JSON.stringify(this.map));
    this.rebuild();
    for (const fn of this.listeners) fn();
  }

  onChange(fn) {
    this.listeners.push(fn);
  }

  // Anzeigename der Haupttaste (oder der Zweittaste, falls die Haupttaste leer ist)
  label(action) {
    const [a, b] = this.map[action] || [];
    return keyName(a || b);
  }

  // Bewegungstasten kompakt, z. B. „WASD“ oder „W A S D“ bei langen Namen
  moveLabel() {
    const names = ['fwd', 'left', 'back', 'right'].map((id) => this.label(id));
    return names.every((n) => n.length === 1) ? names.join('') : names.join(' ');
  }
}

// ---------- Einstellungsdialog ----------

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Tabelle mit allen Aktionen: Feld anklicken, dann Taste oder Maustaste drücken.
export function mountKeybindEditor(binds, { table, reset, note, dialog }) {
  let capture = null; // { action, slot, button }

  const render = () => {
    table.innerHTML = ACTIONS.map((a) => `<tr><th scope="row">${esc(a.label)}</th>${[0, 1].map((i) => {
      const code = binds.get(a.id, i);
      return `<td><button type="button" class="bind${code ? '' : ' empty'}" data-action="${a.id}" data-slot="${i}" aria-label="${esc(a.label)}, ${i ? 'secondary key' : 'key'}: ${esc(code ? keyName(code) : 'none')}">${esc(code ? keyName(code) : '–')}</button></td>`;
    }).join('')}</tr>`).join('');
    reset.disabled = binds.isDefault();
  };

  const say = (text) => { note.textContent = text; };

  const stop = () => {
    if (!capture) return;
    capture = null;
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('mousedown', onMouse, true);
    render();
  };

  const assign = (code) => {
    const { action, slot } = capture;
    const taken = binds.set(action, slot, code);
    const label = ACTIONS.find((a) => a.id === action).label;
    if (!code) say(`${label}: key removed.`);
    else if (taken) say(`${keyName(code)} now belongs to “${label}” and was removed from “${ACTIONS.find((a) => a.id === taken).label}”.`);
    else if (code.startsWith('Control')) say(`${label}: ${keyName(code)}. Careful: Ctrl+W closes the browser tab.`);
    else say(`${label}: ${keyName(code)}.`);
    stop();
  };

  function onKey(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (e.code === 'Escape') { say('Cancelled.'); stop(); return; }
    if (e.code === 'Delete' || e.code === 'Backspace') { assign(''); return; }
    if (RESERVED.has(e.code)) { say(`${keyName(e.code)} is reserved by the browser.`); return; }
    assign(e.code);
  }

  function onMouse(e) {
    // Klick auf ein anderes Feld oder außerhalb der Tabelle mit links = Abbruch bzw. neues Feld
    if (e.button === 0 && !e.target.closest?.('button.bind.listening')) { stop(); return; }
    e.preventDefault();
    e.stopPropagation();
    assign(`Mouse${e.button}`);
  }

  table.addEventListener('click', (e) => {
    const btn = e.target.closest('button.bind');
    if (!btn) return;
    const again = capture && capture.button === btn;
    stop();
    if (again) return;
    capture = { action: btn.dataset.action, slot: Number(btn.dataset.slot) };
    // Nach render() neu suchen, damit das Feld markiert bleibt
    const now = table.querySelector(`button[data-action="${capture.action}"][data-slot="${capture.slot}"]`);
    capture.button = now;
    now.classList.add('listening');
    now.textContent = 'Press …';
    now.focus();
    say('Press a new key or mouse button (left click: click the field again) · Del clears · Esc cancels');
    // Erst ab dem nächsten Ereignis lauschen, sonst zählt der aktuelle Klick mit
    setTimeout(() => {
      if (!capture) return;
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('mousedown', onMouse, true);
    });
  });
  table.addEventListener('contextmenu', (e) => e.preventDefault());
  // Esc während der Eingabe soll nicht den Dialog schließen
  dialog?.addEventListener('cancel', (e) => { if (capture) e.preventDefault(); });
  dialog?.addEventListener('close', () => { stop(); say(''); });

  reset.addEventListener('click', () => {
    stop();
    binds.resetAll();
    say('Default bindings restored.');
  });

  binds.onChange(render);
  render();
}

// Alle Hinweise mit data-key="aktion" (bzw. "move" für die Laufrichtungen) aktualisieren
export function refreshKeyHints(binds, root = document) {
  for (const el of root.querySelectorAll('[data-key]')) {
    el.textContent = el.dataset.key === 'move' ? binds.moveLabel() : binds.label(el.dataset.key);
  }
}
