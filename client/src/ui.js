// DOM-Oberfläche: Menüs, Lobby, HUD und Ergebnisanzeige.
import { CHARACTERS, getCharacter, characterTraits } from '../../shared/characters.js';
import { WEAPONS, WEAPON_IDS, RARITY_COLORS, RARITY_NAMES, weaponStats } from '../../shared/weapons.js';
import { MAX_HP, MAX_ARMOR, TEAM_SIZES, DOWN_HP } from '../../shared/constants.js';
import { MAPS, getMap } from '../../shared/maps.js';
import { sanitizeTeamSize, teamModeName, teamPlayerCount } from '../../shared/teams.js';
import { mountSettingsTabs, mountGraphicsPanel } from './settingsUi.js';

const $ = (id) => document.getElementById(id);

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtTime(s) {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

const CAUSE_TEXT = {
  zone: 'the zone', fall: 'a fall', disconnect: 'disconnect', leave: 'leaving',
  car: 'Jeep', moto: 'Motorbike', crash: 'an accident', explosion: 'an explosion', bleed: 'bleeding out', fire: 'fire',
  frag: 'Frag grenade',
  train: 'the Shinkansen',
};

// Teamfarben (Duo/Squad): eigenes Team grün, Nummern 1–4 im Team mit eigenen Tönen
export const MATE_COLORS = ['#5ff2a0', '#5fd4ff', '#ffb35f', '#e98bff'];

// Winkel relativ zur Kamera. Bei akutem Schaden zählt der aktuelle Ring.
export function zoneGuide(z, pos, yaw, outside) {
  if (!pos || !z) return { text: '' };
  if (z.st === 'final' || z.r <= 0) return { text: `No safe area left · −${z.dps} HP/s` };
  if (!outside && z.tr === 0) return { text: 'Final ring · stay in the middle' };
  const dx = (outside ? z.cx : z.tx) - pos.x;
  const dz = (outside ? z.cz : z.tz) - pos.z;
  const distance = Math.ceil(Math.hypot(dx, dz) - (outside ? z.r : z.tr));
  if (distance <= 0) return { text: outside ? 'At the zone edge · keep going in' : 'Inside the next zone' };
  const label = outside ? `To the zone · −${z.dps} HP/s` : 'Next zone';
  return { text: `${distance} m · ${label}`, angle: Math.atan2(dx, -dz) + yaw };
}

export class Hud {
  constructor() {
    this.root = $('hud');
    this.cache = {};
    this.scoreboardVisible = false;
    this.centerTimer = null;
    this.toastTimer = null;
  }

  show() { this.root.classList.remove('hidden'); }
  hide() { this.root.classList.add('hidden'); }

  set(id, html) {
    if (this.cache[id] === html) return;
    this.cache[id] = html;
    $(id).innerHTML = html;
  }

  reset() {
    this.cache = {};
    $('killfeed').innerHTML = '';
    $('center-msg').textContent = '';
    $('sub-msg').textContent = '';
    $('scoreboard').classList.add('hidden');
    this.scoreboardVisible = false;
    $('zone-vignette').classList.remove('on');
    $('team-panel').innerHTML = '';
    $('team-panel').classList.add('hidden');
    $('revive-panel').classList.add('hidden');
    this.root.classList.remove('downed');
  }

  // Team-Übersicht unten links (über der eigenen Anzeige): rows = [{ id, name, hp, armor, maxHp,
  // state: 'ok'|'down'|'revive'|'out', color, me }]. Die eigene Zeile steht nicht in der Liste, sondern ist die
  // große Anzeige darunter.
  setTeam(rows) {
    const key = rows ? JSON.stringify(rows) : '';
    if (this.cache.team === key) return;
    this.cache.team = key;
    const mates = rows ? rows.filter((r) => !r.me) : [];
    $('team-panel').classList.toggle('hidden', !mates.length);
    const label = { ok: '', down: 'down', revive: 'reviving', out: 'out' };
    $('team-panel').innerHTML = mates.map((r) => {
      const max = r.state === 'down' || r.state === 'revive' ? DOWN_HP : r.maxHp || MAX_HP;
      const hp = r.state === 'out' ? 0 : Math.max(0, Math.min(1, r.hp / max)) * 100;
      const ar = r.state === 'ok' ? Math.max(0, Math.min(1, r.armor / MAX_ARMOR)) * 100 : 0;
      return `<li class="${r.state}" style="--mc:${r.color}"><i aria-hidden="true"></i><b>${escapeHtml(r.name)}</b>`
        + `<span class="st">${label[r.state]}</span><span class="tb ta"><span style="width:${ar}%"></span></span>`
        + `<span class="tb th"><span style="width:${hp}%"></span></span></li>`;
    }).join('');
  }

  // Eigener Name und Teamfarbe (null = Solo) über Schild und Lebenspunkten
  setMe(name, color) {
    const key = `${name}|${color}`;
    if (this.cache.me === key) return;
    this.cache.me = key;
    $('me-name').textContent = name;
    $('me-dot').style.background = color || '';
    $('me-dot').hidden = !color;
  }

  // Niedergeschlagen bzw. Wiederbeleben: { text, progress (0–1) } oder null; downed färbt das HUD
  setRevive(info, downed) {
    if (this.cache.downed !== downed) {
      this.cache.downed = downed;
      this.root.classList.toggle('downed', downed);
    }
    const key = info ? `${info.text}|${Math.round((info.progress ?? -1) * 100)}|${info.danger ? 1 : 0}` : '';
    if (this.cache.revive === key) return;
    this.cache.revive = key;
    $('revive-panel').classList.toggle('hidden', !info);
    if (!info) return;
    $('revive-panel').classList.toggle('danger', !!info.danger);
    $('revive-text').textContent = info.text;
    $('revive-fill').style.width = `${Math.round((info.progress ?? 0) * 100)}%`;
    $('revive-fill').parentElement.classList.toggle('hidden', info.progress === undefined);
  }

  setHealth(hp, armor, maxHp = MAX_HP, downed = false) {
    const key = `${hp}|${armor}|${maxHp}|${downed}`;
    if (this.cache.health === key) return;
    this.cache.health = key;
    $('hp-fill').style.width = `${Math.min(1, Math.max(0, hp) / maxHp) * 100}%`;
    $('armor-fill').style.width = `${(Math.max(0, armor) / MAX_ARMOR) * 100}%`;
    $('hp-text').textContent = downed ? `Down · ${hp} HP` : `${hp} HP`;
    $('hp-fill').parentElement.classList.toggle('downed', downed);
    $('armor-text').textContent = armor > 0 ? `Shield ${armor}` : 'no shield';
    $('armor-text').classList.toggle('none', armor <= 0);
    $('hp-fill').parentElement.classList.toggle('low', hp <= 30);
  }

  // Waffen unten rechts: alle Plätze untereinander (Taste, Waffenbild, Name, Munition), die aktive Waffe größer
  // und nach links herausgezogen, darunter die Granaten. Die Zeilen bleiben beim Wechsel dieselben Elemente, damit
  // der Wechsel als kurze Bewegung zu sehen ist (CSS-Übergänge).
  // gren = [Sprenggranaten, Rauchgranaten], keys = Tastennamen dazu
  // predicted = [Schuss im Magazin, alle Schuss] der aktiven Waffe (Vorhersage); Anzeige „Magazin / Reserve“
  setSlots(slots, active, predicted, gren = null, keys = ['G', 'H']) {
    const root = $('slots');
    if (root.dataset.n !== String(slots.length) || !this.cache.wpnRows) {
      root.dataset.n = String(slots.length);
      root.innerHTML = `<div class="wpn-list">${slots.map((_, i) => `<div class="wpn" data-i="${i}"></div>`).join('')}</div><div class="grenades"></div>`;
      this.cache.wpnRows = [];
      this.cache.gren = '';
    }
    const rows = root.firstChild.children;
    slots.forEach((s, i) => {
      const on = i === active;
      let html;
      let cls = 'wpn';
      let rc = '';
      if (!s) {
        cls += ' empty';
        html = `<span class="key">${i + 1}</span><span class="icon"></span><span class="info"><b class="name">empty</b></span><span class="ammo"></span>`;
      } else {
        const id = WEAPON_IDS[s[0]];
        const W = weaponStats(id, s[2]);
        const melee = W.type === 'melee';
        const [mag, all] = on ? predicted : [s[3] ?? s[1], s[1]];
        const low = !melee && on && mag <= Math.ceil((W.mag || 0) * 0.25);
        const ammo = melee ? '<big>∞</big>' : `<big>${mag}</big><small>/ ${Math.max(0, all - mag)}</small>`;
        const tier = melee ? '' : `<span class="tier">${RARITY_NAMES[W.rarity]}</span>`;
        cls += ` r${W.rarity}${low ? ' low' : ''}`;
        rc = RARITY_COLORS[W.rarity];
        html = `<span class="key">${i + 1}</span><span class="icon wi-${id}" aria-hidden="true"></span>`
          + `<span class="info">${tier}<b class="name">${W.name}</b></span><span class="ammo">${ammo}</span>`;
      }
      if (on) cls += ' active';
      const row = rows[i];
      const prev = this.cache.wpnRows[i] || {};
      if (prev.html !== html) row.innerHTML = html;
      if (prev.cls !== cls) row.className = cls;
      if (prev.rc !== rc) row.style.setProperty('--rc', rc || 'var(--ink-2)');
      this.cache.wpnRows[i] = { html, cls, rc };
    });
    const chip = (n, key, cls, name) => `<div class="gren ${cls}${n ? '' : ' empty'}" title="${name} grenade"><span class="gicon"></span><span class="n">${n}</span><span class="key">${escapeHtml(key)}</span></div>`;
    const g = gren ? `${chip(gren[0], keys[0], 'frag', 'Frag')}${chip(gren[1], keys[1], 'smoke', 'Smoke')}` : '';
    if (this.cache.gren !== g) {
      this.cache.gren = g;
      root.lastChild.innerHTML = g;
    }
  }

  // Nachladen: Fortschritt 0–1 unter dem Fadenkreuz, null = aus
  setReload(progress) {
    const key = progress === null ? '' : String(Math.round(progress * 50));
    if (this.cache.reload === key) return;
    this.cache.reload = key;
    const el = $('reload-bar');
    if (!el) return;
    el.classList.toggle('hidden', progress === null);
    if (progress !== null) $('reload-fill').style.width = `${Math.round(progress * 100)}%`;
  }

  // Warnung vor einer Sprenggranate in der Nähe: angle = Richtung relativ zur Blickrichtung (null = aus)
  setGrenadeWarning(angle) {
    const el = $('grenade-warn');
    if (!el) return;
    const on = angle !== null;
    if (on !== this.cache.grenWarn) {
      this.cache.grenWarn = on;
      el.classList.toggle('on', on);
    }
    if (on) el.style.setProperty('--a', `${angle.toFixed(2)}rad`);
  }

  // Grauer Schleier, wenn die Kamera im Rauch steckt (depth 0 = draußen, 1 = Mitte der Wolke)
  setSmokeVeil(depth) {
    const v = Math.round(Math.min(0.96, depth * 1.9) * 50) / 50;
    if (v === this.cache.veil) return;
    this.cache.veil = v;
    const el = $('smoke-veil');
    if (el) el.style.opacity = String(v);
  }

  setZone(z) {
    if (!z) return;
    let text;
    if (z.st === 'wait') text = `Zone ${z.ph}/${z.n} · shrinks in ${fmtTime(z.t)}`;
    else if (z.st === 'shrink') text = `⚠ Zone ${z.ph}/${z.n} shrinking! ${fmtTime(z.t)}`;
    else if (z.st === 'move') text = `⚠ Final zone moving! ${fmtTime(z.t)}`;
    else text = '⚠ Zone closed';
    this.set('zone-info', text);
  }

  setNavigation(zone, pos, yaw, outside) {
    const { text, angle } = zoneGuide(zone, pos, yaw, outside);
    const danger = !!pos && outside;
    $('zone-vignette').classList.toggle('on', danger);
    $('match-info').classList.toggle('danger', danger);
    $('match-info').classList.toggle('hidden', !text);
    const arrow = $('zone-arrow');
    arrow.classList.toggle('hidden', angle === undefined);
    if (angle !== undefined) arrow.style.transform = `rotate(${angle}rad)`;
    this.set('zone-distance', text);
  }

  // Oben rechts als kleine Zählerfelder; teams: lebende Teams (nur Duo/Squad, sonst null)
  setAlive(alive, total, kills, teams = null) {
    const stat = (cls, label, value) => `<span class="stat ${cls}" title="${label}"><small>${label}</small><b>${value}</b></span>`;
    this.set('alive-info', (teams === null ? '' : stat('teams', 'Teams', teams))
      + stat('alive', 'Alive', `${alive}<i>/${total}</i>`) + stat('kills', 'Kills', kills));
  }

  // Leistungsanzeige oben (FPS, Ping, Schwankung); null = aus
  setPerf(text) {
    const el = $('fps');
    if (!el) return;
    el.hidden = text == null;
    if (text != null) el.textContent = text;
  }

  setSpeedLines(on) {
    if (this.cache.speed === on) return;
    this.cache.speed = on;
    $('speedlines').classList.toggle('on', on);
  }

  setAiNotice(text) {
    const el = $('ai-notice');
    el.classList.toggle('hidden', !text);
    if (text) el.textContent = text;
  }

  setGliding(active) {
    this.root.classList.toggle('gliding', active);
  }

  // In der Luft über Schirmhöhe: Hinweis, dass die Sprungtaste den Fallschirm öffnet
  setChuteReady(active) {
    this.root.classList.toggle('chute-ready', active);
  }

  // Fahrzeuganzeige am Steuer: null blendet sie aus, sonst { name, hp (0…1), kmh, hint }
  setVehicle(info) {
    const key = info ? `${info.name}|${Math.round(info.hp * 100)}|${info.kmh}|${info.hint}` : '';
    if (this.cache.vehicle === key) return;
    this.cache.vehicle = key;
    this.root.classList.toggle('driving', !!info);
    $('vehicle-panel').classList.toggle('hidden', !info);
    if (!info) return;
    $('vehicle-name').textContent = info.name;
    $('vehicle-fill').style.width = `${Math.max(0, Math.min(100, info.hp * 100))}%`;
    $('vehicle-fill').parentElement.classList.toggle('low', info.hp < 0.3);
    $('vehicle-speed').textContent = `${info.kmh} km/h`;
    $('vehicle-hint').innerHTML = info.hint;
  }

  // Höhenmesser beim Absprung: null blendet aus, sonst { h, kmh, top, chute, open }
  setAltimeter(a) {
    const el = $('altimeter');
    const key = a ? `${Math.round(a.h)}|${Math.round(a.kmh)}|${a.open}` : '';
    if (this.cache.altimeter === key) return;
    this.cache.altimeter = key;
    el.classList.toggle('hidden', !a);
    if (!a) return;
    $('alt-value').textContent = `${Math.round(a.h)} m`;
    $('alt-speed').textContent = `↓ ${Math.round(a.kmh)} km/h`;
    const k = (v) => `${Math.max(0, Math.min(100, (v / a.top) * 100))}%`;
    $('alt-marker').style.bottom = k(a.h);
    $('alt-chute').style.bottom = k(a.chute);
    el.classList.toggle('open', a.open);
    el.classList.toggle('low', !a.open && a.h < a.chute * 2.5);
  }

  setGlideTip(html) {
    if (this.cache.glideTip === html) return;
    this.cache.glideTip = html;
    $('glide-tip').innerHTML = html;
  }

  setPromptColor(color) {
    if (this.cache.promptColor === color) return;
    this.cache.promptColor = color;
    $('prompt').style.setProperty('--rc', color);
  }

  setPrompt(text) {
    const el = $('prompt');
    el.classList.toggle('hidden', !text);
    if (text && this.cache.prompt !== text) {
      el.textContent = text;
      this.cache.prompt = text;
    }
  }

  setSpectate(text) {
    $('spectate-bar').classList.toggle('hidden', !text);
    if (text) $('spectate-text').textContent = text;
  }

  // mates: IDs des eigenen Teams (werden grün hervorgehoben)
  addFeed(feed, myId, mates = null) {
    const cls = (id) => (id === myId ? 'me' : mates?.has(id) ? 'mate' : '');
    const killer = feed.killer ? `<b class="${cls(feed.killerId)}">${escapeHtml(feed.killer)}</b>` : '';
    const weapon = WEAPONS[feed.cause] ? WEAPONS[feed.cause].name : CAUSE_TEXT[feed.cause] || feed.cause;
    const victim = `<b class="${cls(feed.victimId)}">${escapeHtml(feed.victim)}</b>`;
    let html = feed.killer ? `${killer} <i>[${escapeHtml(weapon)}]</i> ${victim}` : `${victim} <i>eliminated by ${escapeHtml(weapon)}</i>`;
    // Niedergeschlagen (Duo/Squad): noch nicht ausgeschieden
    if (feed.down) html = feed.killer ? `${killer} <i>[${escapeHtml(weapon)}]</i> ${victim} <i class="down">down</i>` : `${victim} <i class="down">down (${escapeHtml(weapon)})</i>`;
    const li = document.createElement('li');
    if (feed.down) li.className = 'down';
    li.innerHTML = html;
    const list = $('killfeed');
    list.prepend(li);
    while (list.children.length > 5) list.lastChild.remove();
    setTimeout(() => li.remove(), 8000);
  }

  center(text, sub = '', ms = 2500) {
    $('center-msg').textContent = text;
    $('sub-msg').textContent = sub;
    clearTimeout(this.centerTimer);
    if (ms > 0) {
      this.centerTimer = setTimeout(() => {
        $('center-msg').textContent = '';
        $('sub-msg').textContent = '';
      }, ms);
    }
  }

  hitmarker(head) {
    const el = $('hitmarker');
    el.classList.remove('show', 'head');
    void el.offsetWidth;
    el.classList.add('show');
    if (head) el.classList.add('head');
  }

  damageFlash(strength = 1) {
    const el = $('damage-vignette');
    el.style.transition = 'none';
    el.style.opacity = String(strength);
    void el.offsetWidth;
    el.style.transition = 'opacity 0.5s';
    el.style.opacity = '0';
  }

  damageNumber(x, y, dmg, head) {
    const el = document.createElement('div');
    el.className = `dmg${head ? ' head' : ''}`;
    el.textContent = head ? `${dmg}!` : String(dmg);
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    $('dmg-numbers').append(el);
    setTimeout(() => el.remove(), 800);
  }

  toggleScoreboard(show) {
    this.scoreboardVisible = show;
    $('scoreboard').classList.toggle('hidden', !show);
    document.getElementById('t-board')?.classList.toggle('active', show);
  }

  // Im Duo/Squad (rows mit team) nach Teams sortiert, das eigene Team zuerst
  renderScoreboard(rows, myId, myTeam = null) {
    const teamMode = myTeam !== null;
    if (teamMode) {
      const teamAlive = new Map();
      for (const r of rows) if (r.alive) teamAlive.set(r.team, true);
      rows.sort((a, b) => (b.team === myTeam) - (a.team === myTeam) || (teamAlive.has(b.team) - teamAlive.has(a.team)) || a.team - b.team || (b.alive - a.alive) || b.kills - a.kills);
    } else rows.sort((a, b) => (b.alive - a.alive) || b.kills - a.kills);
    // Ab 15 Teilnehmenden zwei Spalten nebeneinander, ab 33 bis zu vier schmale Spalten (je höchstens 25 Zeilen),
    // damit auch 100 Teilnehmende ohne Scrollen passen. Schmale Spalten lassen „Status“ weg (Ausgeschiedene sind durchgestrichen).
    const count = rows.length > 32 ? Math.min(4, Math.ceil(rows.length / 25)) : rows.length > 14 ? 2 : 1;
    const per = Math.ceil(rows.length / count);
    const columns = Array.from({ length: count }, (_, i) => rows.slice(i * per, (i + 1) * per));
    const compact = count > 2;
    const table = (list) => `<table><thead><tr><th>Name</th>${compact ? '' : '<th>Status</th>'}<th>Kills</th></tr></thead><tbody>${list
      .map((r) => `<tr class="${r.alive ? '' : 'dead'} ${r.id === myId ? 'me' : ''} ${teamMode && r.team === myTeam ? 'mine' : ''}"><td>${teamMode ? `<span class="team-tag">T${r.team}</span> ` : ''}${escapeHtml(r.name)}${r.bot ? ` <span class="muted">${compact ? 'AI' : '(AI)'}</span>` : ''}</td>${compact ? '' : `<td>${r.alive ? (r.down ? 'down' : 'alive') : 'out'}</td>`}<td>${r.kills}</td></tr>`)
      .join('')}</tbody></table>`;
    const alive = rows.filter((r) => r.alive).length;
    const html = `<h2>Players <span class="muted">${alive} of ${rows.length} alive</span></h2><div class="score-cols">${columns.map(table).join('')}</div>`;
    $('scoreboard').classList.toggle('wide', columns.length > 1);
    $('scoreboard').classList.toggle('compact', compact);
    this.set('scoreboard', html);
  }

  toast(text, ms = 2200) {
    const el = $('toast');
    if (el.textContent === text && el.classList.contains('show')) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }
}

export class Menu {
  constructor({ onPlay, onCharacterChange, onInspect, onSensitivity, getGraphics, onGraphics, onPrefs }) {
    this.onPlay = onPlay;
    this.onPrefs = onPrefs; // Auswahl geändert (für die Party)
    this.partyLock = null; // Text, solange die Party-Führung startet (Knöpfe gesperrt)
    this.busy = false;
    this.onCharacterChange = onCharacterChange;
    this.selected = localStorage.getItem('kumo.char') || CHARACTERS[0].id;
    if (!CHARACTERS.some((c) => c.id === this.selected)) this.selected = CHARACTERS[0].id;
    // Name des angemeldeten Kontos (für „Deine Statistik“), null = Gast
    this.accountName = null;
    $('code-input').value = localStorage.getItem('kumo.code') || '';
    // Kartenwahl: Bergtal, Kirschhof (schnell), Tokio (groß)
    this.map = getMap(localStorage.getItem('kumo.map')).id;
    for (const m of Object.values(MAPS)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'map-card';
      b.dataset.id = m.id;
      b.setAttribute('role', 'radio');
      b.innerHTML = `<img src="${import.meta.env.BASE_URL}menu/karte-${m.id}.webp" alt="" loading="lazy"><b>${m.name}</b><small>${m.tagline.split(' · ')[0]}</small>`;
      b.addEventListener('click', () => this.selectMap(m.id));
      $('map-list').append(b);
    }
    // Modus: Solo, Duo (2er-Teams) oder Squad (4er-Teams); freie Teamplätze bekommen KI-Teammitglieder
    this.team = sanitizeTeamSize(Number(localStorage.getItem('kumo.team')) || 1);
    const sub = { 1: 'Every player for themselves', 2: 'Teams of 2', 4: 'Teams of 4' };
    const photo = { 1: 'solo', 2: 'duo', 4: 'squad' };
    for (const size of TEAM_SIZES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'map-card team-card';
      b.dataset.team = String(size);
      b.setAttribute('role', 'radio');
      b.innerHTML = `<img src="${import.meta.env.BASE_URL}menu/modus-${photo[size]}.webp" alt="" loading="lazy"><b>${teamModeName(size)}</b><small>${sub[size]}</small>`;
      b.addEventListener('click', () => this.selectTeam(size));
      $('team-list').append(b);
    }
    localStorage.removeItem('kumo.view'); // alte Wahl „3./1. Person“ (gibt es seit 1.35.0 nicht mehr)
    this.selectMap(this.map);
    this.selectTeam(this.team);
    const list = $('char-list');
    for (const c of CHARACTERS) {
      const b = document.createElement('button');
      b.className = 'char-card';
      b.type = 'button';
      b.dataset.id = c.id;
      b.style.setProperty('--tint',c.colors.accent);
      b.innerHTML = `<img src="${import.meta.env.BASE_URL}portraits/${c.id}.webp" alt="" draggable="false"><b>${c.name}</b>`;
      b.addEventListener('click', () => this.select(c.id));
      list.append(b);
    }
    this.select(this.selected);
    for(const button of document.querySelectorAll('[data-dialog]')){
      button.addEventListener('click',()=>{
        if (button.dataset.dialog==='scores') this.loadLeaderboard();
        $(button.dataset.dialog).showModal();
      });
    }
    const surface=$('turntable');
    let x=0, view=0;
    surface.addEventListener('pointerdown', e=>{
      if(!e.isPrimary || e.button !== 0) return;
      surface.setPointerCapture(e.pointerId);
      x=e.clientX;
    });
    surface.addEventListener('pointermove', e=>{
      if(!surface.hasPointerCapture(e.pointerId) || !e.isPrimary) return;
      onInspect((e.clientX-x)*5/surface.clientWidth,view);
      x=e.clientX;
    });
    surface.addEventListener('keydown', e=>{
      if (e.key==='ArrowRight' || e.key==='ArrowLeft'){
        e.preventDefault();
        onInspect(e.key==='ArrowRight'?0.32:-0.32,view);
      }
    });
    $('rotate').addEventListener('click',()=>onInspect(Math.PI/2,view));
    $('zoom').addEventListener('click',()=>{
      view=(view+1)%3;
      $('zoom').querySelector('span').textContent=['Portrait','Full body','Default'][view];
      onInspect(0,view);
    });

    const sens = $('sens-input');
    sens.value = localStorage.getItem('kumo.sens') || '1';
    $('sens-out').textContent = Number(sens.value).toFixed(1);
    sens.addEventListener('input', () => {
      $('sens-out').textContent = Number(sens.value).toFixed(1);
      onSensitivity(Number(sens.value));
    });

    mountSettingsTabs($('settings'));
    mountGraphicsPanel({ root: $('gfx-options'), presets: document.querySelector('#settings .gfx-presets'), reset: $('gfx-reset'), get: getGraphics, onChange: onGraphics });

    $('btn-single').addEventListener('click', () => this.play('single'));
    $('btn-multi').addEventListener('click', () => this.play('multi'));
    // Neue private Lobby mit zufälligem Code (Karte und Modus wie gewählt, in der Lobby änderbar)
    $('btn-private').addEventListener('click', () => {
      this.error('');
      this.onPlay('multi', { ...this.values(), code: '', private: true });
    });
    $('code-input').addEventListener('input', (e) => {
      e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    });
  }

  selectMap(id) {
    const m = getMap(id);
    this.map = m.id;
    localStorage.setItem('kumo.map', m.id);
    for (const el of document.querySelectorAll('#map-list .map-card')) el.setAttribute('aria-checked', el.dataset.id === m.id);
    $('map-name').textContent = m.name;
    $('map-tagline').textContent = m.tagline;
    $('map-stage').style.setProperty('--map-img', `url('${import.meta.env.BASE_URL}${m.preview}')`);
    $('map-stage').dataset.map = m.id;
    this.updateHints();
    this.onPrefs?.();
  }

  selectTeam(size) {
    this.team = sanitizeTeamSize(size);
    localStorage.setItem('kumo.team', String(this.team));
    for (const el of document.querySelectorAll('#team-list .team-card')) el.setAttribute('aria-checked', el.dataset.team === String(this.team));
    this.updateHints();
    this.onPrefs?.();
  }

  // Untertitel der Startknöpfe passend zu Karte und Modus
  updateHints() {
    if (!this.team) return;
    const m = getMap(this.map);
    const n = teamPlayerCount(m.maxPlayers, this.team);
    $('multi-hint').textContent = this.team === 1 ? `Online with up to ${n} players` : `${n / this.team} teams of ${this.team} · AI fills up`;
    $('single-hint').textContent = this.team === 1 ? 'Against AI' : `With AI team vs ${n / this.team - 1} teams`;

  }

  select(id) {
    this.selected = id;
    localStorage.setItem('kumo.char', id);
    for (const el of document.querySelectorAll('.char-card')) el.setAttribute('aria-pressed',el.dataset.id === id);
    const c = getCharacter(id);
    $('char-number').textContent = `${String(CHARACTERS.indexOf(c)+1).padStart(2,'0')} / ${String(CHARACTERS.length).padStart(2,'0')}`;
    // Vor- und Nachteile der Figur (Werte aus shared/characters.js, gelten auch auf dem Server)
    const traits = characterTraits(id).map((t) => `<li class="${t.good ? 'pro' : 'con'}"><i aria-hidden="true">${t.good ? '+' : '−'}</i>${t.text}</li>`).join('');
    $('char-desc').innerHTML = `<h2>${c.name}</h2><span>${c.title}</span><ul class="char-traits" aria-label="Traits">${traits}</ul>`;
    this.onCharacterChange?.(id);
    this.onPrefs?.();
  }

  values() {
    const code = $('code-input').value.trim();
    localStorage.setItem('kumo.code', code);
    return { code, character: this.selected, map: this.map, team: this.team };
  }

  play(mode) {
    const v = this.values();
    if (mode === 'multi' && v.code && (v.code.length < 4 || v.code.length > 8)) {
      this.error('The room code must be 4–8 characters (A–Z, 0–9), or empty for public matchmaking.');
      return;
    }
    this.error('');
    this.onPlay(mode, v);
  }

  setBusy(busy) {
    this.busy = busy;
    this.applyLock();
  }

  // In einer Party startet nur die Führung: text = Hinweis für alle anderen, null = frei
  setPartyLock(text) {
    this.partyLock = text;
    this.applyLock();
  }

  applyLock() {
    const off = this.busy || !!this.partyLock;
    for (const id of ['btn-single', 'btn-multi', 'btn-private']) $(id).disabled = off;
    $('code-input').disabled = !!this.partyLock;
    // Party-Mitglied: Startknöpfe weg, der Party-Zettel sagt, wer startet
    document.querySelector('#menu .launch').classList.toggle('party-follower', !!this.partyLock);
  }

  error(text) {
    $('menu-error').textContent = text;
  }

  setConnection(state, text) {
    const el = $('conn-status');
    el.textContent = text;
    el.className = `conn ${state}`;
  }

  async loadLeaderboard() {
    try {
      const res = await fetch('/api/leaderboard', { cache: 'no-store' });
      const data = await res.json();
      const list = $('leaderboard');
      $('my-stats').textContent = '';
      if (!data.db) {
        list.innerHTML = '<li class="muted">Database unavailable, stats are not saved.</li>';
      } else if (!data.leaderboard.length) {
        list.innerHTML = '<li class="muted">No matches played yet.</li>';
      } else {
        list.innerHTML = data.leaderboard
          .map((r) => `<li><b>${escapeHtml(r.name)}</b> <span>· ${r.wins} wins · ${r.kills} kills · ${r.matches} matches</span></li>`)
          .join('');
      }
      const name = this.accountName;
      if (name) {
        const s = await (await fetch(`/api/stats/${encodeURIComponent(name)}`, { cache: 'no-store' })).json();
        $('my-stats').innerHTML = s.stats
          ? `<p>Your stats (${escapeHtml(s.stats.name)}): ${s.stats.wins} wins, ${s.stats.kills} kills, best placement #${s.stats.bestPlace ?? '–'}</p>`
          : '';
      }
    } catch {
      $('leaderboard').innerHTML = '<li class="muted">Could not load the leaderboard.</li>';
    }
  }
}

export class LobbyView {
  constructor({ onStartNow, onLeave, onOptions }) {
    $('btn-start-now').addEventListener('click', onStartNow);
    $('btn-lobby-leave').addEventListener('click', onLeave);
    // Private Lobby: Karte und Modus (nur die gastgebende Person kann sie ändern)
    for (const m of Object.values(MAPS)) $('lobby-map').add(new Option(m.name, m.id));
    for (const size of TEAM_SIZES) $('lobby-team').add(new Option(teamModeName(size), String(size)));
    const change = () => onOptions?.({ map: $('lobby-map').value, team: Number($('lobby-team').value) });
    $('lobby-map').addEventListener('change', change);
    $('lobby-team').addEventListener('change', change);
    $('lobby-copy').addEventListener('click', () => {
      const code = $('lobby-code').textContent;
      if (!code) return;
      navigator.clipboard?.writeText(code).catch(() => {});
      $('lobby-copy').textContent = 'Copied';
      setTimeout(() => { $('lobby-copy').textContent = 'Copy'; }, 1400);
    });
  }

  render(info, myId) {
    const single = info.mode === 'single';
    const isPrivate = !!info.private;
    const host = info.hostId === myId;
    const where = single ? 'Single player match' : isPrivate ? 'Private lobby' : info.code ? `Private room ${info.code}` : 'Public multiplayer lobby';
    const team = sanitizeTeamSize(info.team);
    $('lobby-title').textContent = `${where} · ${getMap(info.map).name} · ${teamModeName(team)}`;
    let status;
    const count = `${info.humans} ${info.humans === 1 ? 'human' : 'humans'} + ${info.bots} AI = ${info.max} players${team > 1 ? ` in ${info.max / team} teams` : ''}`;
    if (info.state === 'countdown') status = `Match starts in ${info.countdown} …`;
    else if (single) status = 'Preparing match …';
    else if (isPrivate) status = `${count} · ${host ? 'start when everyone is here' : 'the host starts the match'}`;
    else status = `${count} · Start in ${info.lobbyTimer}s`;
    $('lobby-status').textContent = status;

    $('lobby-private').hidden = !isPrivate;
    if (isPrivate) {
      $('lobby-code').textContent = info.code || '';
      const editable = host && info.state === 'lobby';
      $('lobby-map').value = info.map;
      $('lobby-team').value = String(team);
      $('lobby-map').disabled = !editable;
      $('lobby-team').disabled = !editable;
    }

    const players = info.players.map((p) => `<li>${team > 1 && p.team ? `<span class="team-tag">Team ${p.team}</span> ` : ''}`
      + `${p.party ? `<span class="party-tag" title="Party ${p.party}">Party ${p.party}</span> ` : ''}`
      + `${escapeHtml(p.name)}${p.id === myId ? ' (you)' : ''}${p.id === info.hostId ? ' ★' : ''}</li>`);
    // Viele KI-Plätze (bis zu 99) als eine Kachel zusammenfassen statt die Lobby zu fluten
    if (info.bots > 6) players.push(`<li class="bot">+ ${info.bots} AI opponents</li>`);
    else for (let i = 0; i < info.bots; i++) players.push('<li class="bot">AI opponent</li>');
    $('lobby-players').innerHTML = players.join('');
    const teamNote = team > 1 ? ` Teams of ${team}: parties stay together, everyone else is grouped in the order they join, AI takes the free team slots.` : '';
    $('lobby-notice').textContent = (info.humans <= 1
      ? (single
        ? `Single player: all ${info.bots} opponents are AI-controlled.`
        : `No other human players connected yet. All ${info.bots} free slots will be filled with AI opponents at the start.`)
      : `${info.humans} human players connected. All ${info.bots} free slots will be filled with AI opponents.`) + teamNote;
    $('lobby-share').textContent = single
      ? ''
      : info.code
        ? `Friends join with “Multiplayer” and room code ${info.code} on ${window.location.origin}.`
        : 'Public lobby: other players join through “Multiplayer” without a room code.';
    $('btn-start-now').classList.toggle('hidden', single || !host || info.state !== 'lobby');
  }

  // Fehlermeldung beim Ändern der privaten Lobby
  error(text) {
    $('lobby-error').textContent = text || '';
  }
}

export function showScreen(id) {
  for (const s of ['auth', 'menu', 'lobby', 'results']) $(s).classList.toggle('hidden', s !== id);
}

// Hat das eigene Team gewonnen? (Solo: man selbst)
export function wonMatch(data, myId) {
  return !!data.winner && (data.winner.id === myId || (data.winnerTeam || []).includes(myId));
}

export function renderResults(data, myId, myPlace) {
  const won = wonMatch(data, myId);
  const teamMode = (data.team || 1) > 1;
  const mine = data.standings.find((s) => s.id === myId);
  if (teamMode) {
    $('results-title').textContent = won ? '🌸 Victory! Your team is the last one standing!' : data.winner ? `${data.winner.name}${data.winner.bot ? ' (AI)' : ''}’s team won` : 'Match over';
    $('results-sub').textContent = `Your team’s placement: #${myPlace || '–'} of ${data.teams} teams · Duration ${fmtTime(data.duration)}`;
  } else {
    $('results-title').textContent = won ? '🌸 Victory! You are the last one standing!' : data.winner ? `${data.winner.name}${data.winner.bot ? ' (AI)' : ''} won` : 'Match over';
    $('results-sub').textContent = `Your placement: #${myPlace || '–'} of ${data.standings.length} · Duration ${fmtTime(data.duration)}`;
  }
  $('results-body').innerHTML = data.standings
    .map((s) => `<tr class="${s.id === myId ? 'me' : teamMode && mine && s.team === mine.team ? 'mine' : ''}"><td>#${s.place}</td><td>${teamMode ? `<span class="team-tag">T${s.team}</span> ` : ''}${escapeHtml(s.name)}${s.bot ? ' <span class="muted">(AI)</span>' : ''}</td><td>${s.kills}</td><td>${s.damage}</td></tr>`)
    .join('');
}

// Siegesbild im Vollbild: Foto vom letzten Moment, Stempel, Werte der Partie
export function renderVictory(data, myId, photo) {
  const mine = data.standings.find((s) => s.id === myId) || { kills: 0, damage: 0 };
  const ch = getCharacter(data.winner?.character);
  const img = $('victory-photo');
  img.parentElement.classList.toggle('empty', !photo);
  if (photo) img.src = photo;
  else img.removeAttribute('src');
  $('victory-caption').textContent = `${ch.name} · ${ch.title}`;
  // Duo/Squad: alle Namen des Siegerteams
  const team = (data.winnerTeam || []).map((id) => data.standings.find((s) => s.id === id)?.name).filter(Boolean);
  $('victory-name').textContent = team.length > 1 ? team.join(' · ') : data.winner ? data.winner.name : '';
  $('victory-name').classList.toggle('team', team.length > 1);
  const teamMode = (data.team || 1) > 1;
  $('victory-kicker').textContent = teamMode ? 'Last team standing' : 'Last one standing';
  const stats = [
    [teamMode ? 'Team place' : 'Place', `1 of ${teamMode ? data.teams : data.standings.length}`],
    ['Elimi\u00adnations', mine.kills],
    ['Damage', mine.damage],
    ['Duration', fmtTime(data.duration)],
  ];
  $('victory-stats').innerHTML = stats.map(([k, v]) => `<li><span>${k}</span><b>${escapeHtml(String(v))}</b></li>`).join('');
}

export function showVictory(show) {
  const el = $('victory');
  el.classList.toggle('hidden', !show);
  el.classList.toggle('play', show);
}

export { $ };
