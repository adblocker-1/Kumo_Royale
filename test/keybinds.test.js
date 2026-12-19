import test from 'node:test';
import assert from 'node:assert/strict';
import { Keybinds, keyName } from '../client/src/keybinds.js';
import { Input } from '../client/src/input.js';
import { KEY } from '../shared/constants.js';

function fakeBrowser(t, stored = {}) {
  const store = { ...stored };
  const globals = {
    window: new EventTarget(),
    document: new EventTarget(),
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => delete globalThis[name]);
  }
  return store;
}

function lockedInput() {
  const input = new Input({});
  input.enabled = true;
  document.pointerLockElement = input.canvas;
  document.dispatchEvent(new Event('pointerlockchange'));
  return input;
}

test('Standardbelegung: WASD, Pfeiltasten, Shift links und rechts, Linksklick', (t) => {
  fakeBrowser(t);
  const input = lockedInput();
  for (const code of ['KeyW', 'ArrowLeft', 'ShiftRight', 'Space', 'KeyC']) input.onKey({ code, preventDefault() {} }, true);
  input.press('Mouse0', true, false);
  assert.equal(input.sample(), KEY.FWD | KEY.LEFT | KEY.SPRINT | KEY.JUMP | KEY.CROUCH | KEY.FIRE);
  input.press('Mouse0', false, false);
  assert.equal(input.sample() & KEY.FIRE, 0);
});

test('Umbelegen: neue Taste wirkt, alte nicht mehr, Doppelbelegung wird aufgelöst', (t) => {
  const store = fakeBrowser(t);
  const binds = new Keybinds();
  assert.equal(binds.set('crouch', 0, 'ControlLeft'), null);
  assert.equal(binds.set('jump', 1, 'KeyE'), 'use', 'E wird bei „Aufnehmen“ entfernt');
  assert.equal(binds.get('use', 0), '');
  assert.equal(binds.set('fire', 1, 'Mouse2'), 'aim', 'Rechtsklick wird beim Zielfernrohr entfernt');
  assert.ok(JSON.parse(store['kumo.keys']).crouch.includes('ControlLeft'));

  const input = lockedInput();
  assert.equal(input.binds.get('crouch', 0), 'ControlLeft', 'Belegung wird aus dem Browser geladen');
  input.onKey({ code: 'KeyC', preventDefault() {} }, true);
  assert.equal(input.sample(), 0, 'C ist nicht mehr belegt');
  input.onKey({ code: 'ControlRight', preventDefault() {} }, true);
  input.onKey({ code: 'KeyE', preventDefault() {} }, true);
  input.press('Mouse2', true, false);
  assert.equal(input.sample(), KEY.CROUCH | KEY.JUMP | KEY.FIRE, 'E springt jetzt und nimmt nichts mehr auf');
});

test('Zurücksetzen stellt alles wieder her, kaputte oder reservierte Einträge werden ignoriert', (t) => {
  fakeBrowser(t, { 'kumo.keys': JSON.stringify({ fwd: ['Escape', 'KeyI'], use: 'quatsch' }) });
  const binds = new Keybinds();
  assert.deepEqual(binds.map.fwd, ['', 'KeyI']);
  assert.deepEqual(binds.map.use, ['KeyE', '']);
  assert.equal(binds.isDefault(), false);
  assert.equal(binds.set('jump', 0, 'F5'), null);
  assert.equal(binds.get('jump', 0), 'Space', 'reservierte Taste wird abgelehnt');
  binds.resetAll();
  assert.equal(binds.isDefault(), true);
  assert.equal(binds.moveLabel(), 'WASD');
  assert.equal(keyName('Mouse2'), 'Right click');
  assert.equal(keyName('Digit3'), '3');
});

test('Tabelle und Waffenwahl folgen der Belegung', (t) => {
  fakeBrowser(t);
  const input = lockedInput();
  input.binds.set('scores', 0, 'KeyP');
  input.binds.set('slot2', 0, 'KeyQ');
  let visible = false;
  input.on('tab', (down) => { visible = down; });
  input.onKey({ code: 'KeyP', preventDefault() {} }, true);
  assert.equal(visible, true);
  input.onKey({ code: 'KeyP', preventDefault() {} }, false);
  assert.equal(visible, false);
  input.onKey({ code: 'KeyQ', preventDefault() {} }, true);
  assert.equal(input.takeSlotRequest(0, [1, 1, 1]), 1);
});

test('Zielen: Rechtsklick gedrückt halten, Sicht wird langsamer', (t) => {
  fakeBrowser(t);
  const input = lockedInput();
  assert.equal(input.aiming, false);
  input.press('Mouse2', true, false);
  assert.equal(input.aiming, true);
  assert.equal(input.sample(), KEY.AIM, 'Zielen geht als eigenes Tastenbit an den Server');
  input.press('Mouse2', false, false);
  assert.equal(input.aiming, false);
  input.press('Mouse2', true, false);
  assert.equal(input.aiming, true);
  input.reset();
  assert.equal(input.aiming, false, 'Zurücksetzen (z. B. Fenster verlassen) beendet das Zielen');
});

test('Neue Aktion nach Update: Standardtaste nur, wenn sie nicht schon belegt ist', (t) => {
  fakeBrowser(t, { 'kumo.keys': JSON.stringify({ fire: ['Mouse0', 'Mouse2'] }) });
  const binds = new Keybinds();
  assert.deepEqual(binds.map.aim, ['', ''], 'Rechtsklick bleibt beim Schießen');
  assert.equal(binds.actionFor('Mouse2'), 'fire');
});

test('Markieren (mittlere Maustaste/Q) und Chat (Enter): einmaliges Ereignis, Chatzeile sperrt Spieltasten', (t) => {
  fakeBrowser(t);
  const input = lockedInput();
  const seen = [];
  input.on('ping', () => seen.push('ping'));
  input.on('chat', () => seen.push('chat'));
  input.press('Mouse1', true, false);
  input.press('Mouse1', false, false);
  input.onKey({ code: 'KeyQ', preventDefault() {} }, true);
  input.onKey({ code: 'KeyQ', preventDefault() {} }, true);
  input.onKey({ code: 'KeyQ', repeat: true, preventDefault() {} }, true);
  input.onKey({ code: 'Enter', preventDefault() {} }, true);
  assert.deepEqual(seen, ['ping', 'ping', 'ping', 'chat'], 'gehaltene Taste (repeat) markiert nicht dauernd');
  assert.equal(input.sample(), 0, 'keine Tastenbits für den Server');
  // Alte gespeicherte Belegung ohne die neuen Aktionen: Standardtasten kommen dazu, wenn frei
  input.onKey({ code: 'KeyW', preventDefault() {} }, true);
  input.beginTyping();
  assert.equal(input.sample(), 0, 'Chatzeile offen: gehaltene Tasten sind losgelassen');
  input.onKey({ code: 'KeyW', preventDefault() {} }, true);
  input.press('Mouse0', true, false);
  assert.equal(input.sample(), 0, 'beim Tippen keine Spieltasten');
  input.endTyping();
  input.onKey({ code: 'KeyW', preventDefault() {} }, true);
  assert.equal(input.sample(), KEY.FWD);
});

test('Neue Aktionen in alter Belegung: Standardtasten nur, wenn sie frei sind', (t) => {
  fakeBrowser(t, { 'kumo.keys': JSON.stringify({ reload: ['KeyQ', ''] }) });
  const binds = new Keybinds();
  assert.deepEqual(binds.map.ping, ['Mouse1', ''], 'Q gehört schon dem Nachladen');
  assert.deepEqual(binds.map.chat, ['Enter', '']);
});
