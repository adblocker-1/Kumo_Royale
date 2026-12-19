// Einstiegspunkt des Browser-Clients: verbindet Menüs, Netzwerk und Spielansicht.
import { isSoftwareRenderer } from './graphics.js';
import './styles.css';
import './showcase.css';
import './paper.css';
import './changelog.css';
import './victory.css';
import './squad.css';
import './auth.css';
import './social.css';
import { Net } from './net.js';
import { Input } from './input.js';
import { Sfx } from './audio.js';
import { Game } from './game.js';
import { Minimap } from './minimap.js';
import { Hud, Menu, LobbyView, showScreen, renderResults, renderVictory, showVictory, wonMatch, $ } from './ui.js';
import { teamModeName } from '../../shared/teams.js';
import { preloadTextures } from './assets.js';
import { loadWeaponModels } from './scene/weapons.js';
import { loadTrees } from './scene/trees.js';
import { buildWeaponIcons } from './weaponIcons.js';
import './hud.css';
import { mountKeybindEditor, refreshKeyHints } from './keybinds.js';
import { setupChangelog } from './changelog.js';
import { setupAuth, fetchAccount, logout } from './auth.js';
import { ChatBox } from './chat.js';
import { SocialUi } from './social.js';

const net = new Net();
const canvas = $('game');
const input = new Input(canvas);
const sfx = new Sfx();
const hud = new Hud();
const minimap = new Minimap($('minimap'));
const game = new Game({ canvas, input, net, hud, sfx, minimap });

let phase = 'auth'; // auth | menu | joining | lobby | playing | results
let myId = null;
let myPlace = null;
let lastPlay = null;

let social = null; // Freunde und Party (unten angelegt; das Menü meldet seine Auswahl schon beim Aufbau)
const menu = new Menu({
  onPlay: (mode, values) => play(mode, values),
  onInspect: (delta, view) => game.inspectCharacter(delta, view),
  onCharacterChange: (id) => game.showMenuScene(id),
  onSensitivity: (v) => input.setSensitivity(v),
  getGraphics: () => game.graphics,
  onGraphics: (next) => game.setGraphics(next),
  onPrefs: () => social?.sendPrefs(),
});
setupChangelog(document.querySelector('[data-dialog="changelog"]'), $('changelog'));
showGpuInfo(game.gpu);

// Welche Grafik nutzt der Browser? Im Grafikmenü anzeigen und im Hauptmenü warnen, wenn ohne
// Grafikkarte (Software-Rendering) gerechnet wird: dann hilft keine Grafikstufe, nur der Browser.
function showGpuInfo(gpu) {
  const name = gpu || 'unknown (hidden by the browser)';
  const software = isSoftwareRenderer(gpu);
  const info = $('gfx-gpu');
  info.textContent = `Graphics: ${name}${software ? ' – software rendering, no GPU!' : ''}`;
  info.classList.toggle('warn', software);
  if (!software) return;
  const firefox = /firefox/i.test(navigator.userAgent);
  const box = $('gpu-warning');
  box.innerHTML = '<b>Your browser is not using your graphics card.</b> '
    + `It renders the game in software (${escapeHtml(name)}), so it will be slow on every setting. `
    + (firefox
      ? 'In Firefox open <code>about:support</code> and check “WebGL 1 Driver Renderer”. On Ubuntu the Snap version of Firefox often cannot use the GPU driver: try the Firefox .deb from Mozilla or Chrome/Chromium.'
      : 'In Chrome open <code>chrome://settings/system</code>, turn on “Use graphics acceleration when available” and restart the browser. <code>chrome://gpu</code> shows whether WebGL is hardware accelerated.');
  box.hidden = false;
}

function escapeHtml(t) {
  return String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}
const lobby = new LobbyView({
  onStartNow: () => net.startNow(),
  onLeave: () => backToMenu(),
  onOptions: async (opts) => {
    const res = await net.request('lobbyOptions', opts);
    lobby.error(res.ok ? '' : res.error);
  },
});

// ---------- Freunde, Party, Chat ----------

social = new SocialUi({
  net,
  prefs: () => ({ character: menu.selected, map: menu.map, team: menu.team }),
  // Einladung in eine private Lobby angenommen: mit deren Code beitreten
  onJoinRoom: (code, invite) => {
    if (phase === 'playing' || phase === 'joining' || phase === 'auth') return;
    if (phase !== 'menu') backToMenu();
    play('multi', { ...menu.values(), code, map: invite.map, team: invite.team });
  },
  onPartyChange: () => updatePartyLock(),
  toast: (text) => hud.toast(text, 3500),
  inMatch: () => phase === 'playing',
});
document.querySelector('[data-dialog="social"]').addEventListener('click', () => social.refreshFriends());

// In einer Party startet nur die Führung; alle anderen sehen, auf wen sie warten
function updatePartyLock() {
  menu.setPartyLock(social.follower ? `${social.leaderName()} leads your party and starts the match for everyone.` : null);
}

// Chat im Spiel (Enter, schließt nach dem Senden), in der Lobby (immer offen)
const hudChat = new ChatBox($('hud-chat'), {
  fades: true,
  onSend: (text) => net.send('chat', { text }),
  onClose: () => input.endTyping(),
});
const lobbyChat = new ChatBox($('lobby-chat'), { onSend: (text) => net.send('chat', { text }) });

net.on('chat', (m) => {
  if (!m || typeof m.text !== 'string') return;
  const msg = { ch: m.ch, name: typeof m.name === 'string' ? m.name : '', text: m.text };
  if (phase === 'playing' && m.id != null) {
    msg.color = m.id === myId ? (game.mateColors?.get(myId) || '') : game.mateColors?.get(m.id) || '';
  }
  if (m.ch === 'party') {
    social.partyChat.add(msg);
    if (phase === 'playing') hudChat.add(msg);
  } else if (m.ch === 'lobby') {
    lobbyChat.add(msg);
  } else if (m.ch === 'sys') {
    (phase === 'playing' || phase === 'results' ? hudChat : phase === 'lobby' ? lobbyChat : social.partyChat).add(msg);
  } else {
    hudChat.add(msg);
  }
  if (m.ch !== 'sys' && !(m.id != null && m.id === myId)) sfx.chatMessage();
});

// Markierung eines Teammitglieds
net.on('mark', (m) => {
  if (phase !== 'playing') return;
  const ping = game.onMark(m);
  if (ping) hudChat.add({ ch: 'ping', name: ping.name, color: ping.color, text: ping.label });
});

// Die Party-Führung hat eine Partie gestartet: mitkommen
net.on('partyJoined', (res) => {
  if (!res?.ok || phase === 'auth') return;
  if (phase !== 'menu') backToMenu('', { leave: false });
  sfx.ensure();
  sfx.setMenuMusic(false);
  lastPlay = null;
  enterLobby(res);
});

// ---------- Konto / Startbildschirm ----------

let account = null; // { name } wenn angemeldet, sonst null (Gast)
let guestName = null; // Standardname, den der Server diesem Gast gibt
let sessionWaiters = [];

function setAccount(next) {
  account = next;
  social?.setAccount(account);
  menu.accountName = account ? account.name : null;
  $('account-label').textContent = account ? 'Signed in as' : 'Guest:';
  $('account-name').textContent = account ? account.name : (guestName || 'random name');
  $('account-badge').hidden = !account;
  $('account-action').textContent = account ? 'Sign out' : 'Sign in';
}

// Nach An- oder Abmelden neu verbinden und warten, bis der Server die Sitzung bestätigt
function reconnectForSession(ms = 5000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    sessionWaiters.push((s) => {
      clearTimeout(timer);
      resolve(s);
    });
    net.reconnect();
  });
}

function showAuth(tab) {
  phase = 'auth';
  menu.error('');
  showScreen('auth');
  auth.show(tab);
}

function enterMenu() {
  phase = 'menu';
  showScreen('menu');
  menu.loadLeaderboard();
}

const auth = setupAuth({
  onDone: async ({ account: acc }) => {
    if (acc) await reconnectForSession();
    setAccount(acc);
    enterMenu();
  },
});

$('account-action').addEventListener('click', async () => {
  if (phase !== 'menu') return;
  if (account) {
    $('account-action').disabled = true;
    await logout();
    setAccount(null);
    await reconnectForSession();
    $('account-action').disabled = false;
  }
  showAuth('login');
});

net.on('session', (s) => {
  guestName = s?.guestName || null;
  // Der Server ist maßgeblich (abgelaufene Sitzung = Gast)
  setAccount(s?.account || null);
  const waiters = sessionWaiters;
  sessionWaiters = [];
  for (const fn of waiters) fn(s);
});

// ---------- Ablaufsteuerung ----------

async function play(mode, values) {
  if (phase === 'joining') return;
  sfx.ensure();
  sfx.setMenuMusic(false); // Musik gibt es nur im Hauptmenü
  lastPlay = { mode, values };
  phase = 'joining';
  menu.setBusy(true);
  // Während des Beitritts den Hauptthread für die Serverantwort freihalten.
  game.joining = true;
  const res = await net.join({
    mode, character: values.character, code: values.code, map: values.map, team: values.team, view: 'first', private: values.private === true,
  });
  game.joining = false;
  menu.setBusy(false);
  if (phase !== 'joining') return;
  if (!res.ok) {
    phase = 'menu';
    showScreen('menu');
    sfx.setMenuMusic(true);
    menu.error(res.error || 'Could not join.');
    return;
  }
  // Neue private Lobby: „Nochmal spielen“ kommt mit demselben Code wieder zusammen
  if (res.code) lastPlay = { mode, values: { ...values, code: res.code, private: false } };
  enterLobby(res);
}

function enterLobby(res) {
  myId = res.playerId;
  myPlace = null;
  if (res.guest && account) {
    // Sitzung abgelaufen oder anderswo abgemeldet: Server hat als Gast aufgenommen
    setAccount(null);
    hud.toast(`Your sign-in has expired, you are playing as guest “${res.name}”.`, 4500);
  }
  phase = 'lobby';
  lobbyChat.clear();
  lobby.error('');
  lobby.render(res.lobby, myId);
  social.renderLobbyInvites(!!res.lobby?.private);
  showScreen('lobby');
}

// leave: false, wenn der Server einen schon in einen anderen Raum gebracht hat (Party)
function backToMenu(message, { leave = true } = {}) {
  hudChat.close();
  if (phase !== 'menu' && leave) net.leave();
  phase = 'menu';
  document.body.classList.remove('in-match');
  game.stop();
  hud.hide();
  showVictory(false);
  document.body.classList.remove('slowmo');
  $('lock-overlay').classList.add('hidden');
  showScreen('menu');
  sfx.setMenuMusic(true);
  game.showMenuScene(menu.selected);
  menu.error(message || '');
  menu.loadLeaderboard();
}

function updateLockOverlay() {
  const show = phase === 'playing' && !game.ended && !input.locked;
  $('lock-overlay').classList.toggle('hidden', !show);
}

// ---------- Netzwerkereignisse ----------

net.on('connect', () => {
  menu.setConnection('ok', 'Online');
  menu.loadLeaderboard();
});
net.on('connect_error', () => {
  menu.setConnection('bad', 'Server unreachable, retrying …');
});
net.on('disconnect', () => {
  menu.setConnection('bad', 'Disconnected, reconnecting …');
  if (phase === 'lobby' || phase === 'playing' || phase === 'joining') {
    backToMenu('The connection to the server was lost. Please join again.');
  }
});
net.on('serverError', (e) => hud.toast(e?.error || 'Server error'));

net.on('lobby', (info) => {
  if (phase !== 'lobby') return;
  lobby.render(info, myId);
  social.renderLobbyInvites(!!info.private);
});

net.on('matchStart', (data) => {
  if (phase !== 'lobby' && phase !== 'joining') return;
  phase = 'playing';
  document.body.classList.add('in-match');
  myId = data.you;
  showScreen(null);
  hud.reset();
  hudChat.clear();
  hud.show();
  game.start(data);
  const bots = data.players.filter((p) => p.bot).length;
  const team = data.team || 1;
  let notice;
  if (team > 1) {
    // Duo/Squad: Teamgröße, Zahl der Teams und KI im eigenen Team
    const mine = data.players.find((p) => p.id === data.you)?.team;
    const mateBots = data.players.filter((p) => p.team === mine && p.bot).length;
    notice = `${teamModeName(team)} · ${data.teams} teams of ${team}${mateBots ? ` · ${mateBots} AI in your team` : ''}`;
  } else if (data.mode === 'single') notice = `Solo · ${bots} AI opponents`;
  else if (data.humans <= 1) notice = `AI opponents only · ${bots} bots`;
  else notice = `${data.humans} humans · ${bots} AI opponents`;
  hud.setAiNotice(notice);
  updateLockOverlay();
});

net.on('state', (common, me) => game.onState(common, me));

net.on('feed', (feed) => {
  if (phase !== 'playing') return;
  hud.addFeed(feed, myId, game.mates);
  game.onFeed(feed);
  if (feed.killerId !== myId || feed.victimId === myId) return;
  if (feed.down) hud.center(`${feed.victim} is down!`, 'Not out yet, the team can help', 1500);
  else hud.center(`${feed.victim} eliminated!`, game.teamSize > 1 ? `${feed.teams} ${feed.teams === 1 ? 'team' : 'teams'} left` : `${feed.alive} left`, 1800);
});

net.on('eliminated', (d) => {
  if (phase !== 'playing') return;
  myPlace = d.place;
  game.onEliminated();
  const SELF_CAUSE = {
    zone: 'Caught by the zone', fall: 'Fell too far', bleed: 'Bled out', fire: 'Burned',
    rocket: 'Hit by your own rocket', frag: 'Hit by your own grenade', explosion: 'Caught in an explosion', crash: 'Caught in an accident',
    train: 'Hit by the Shinkansen',
  };
  const reason = d.by ? `Eliminated by ${d.by}` : SELF_CAUSE[d.cause] || 'You left the match';
  if (!d.place) {
    // Duo/Squad: Das Team spielt weiter, man schaut zu
    hud.center('Eliminated, your team fights on', `${reason} · ${d.kills} eliminations · you are spectating your team`, 6000);
    return;
  }
  const what = (d.team || 1) > 1 ? 'Your team is out' : 'Eliminated';
  hud.center(`${what} · place ${d.place} of ${d.total}`, `${reason} · ${d.kills} eliminations`, 6000);
});

// Duo/Squad: Das restliche Team ist auch ausgeschieden (man war schon vorher raus)
net.on('teamOut', (d) => {
  if (phase !== 'playing') return;
  myPlace = d.place;
  hud.center(`Your team is out · place ${d.place} of ${d.total}`, '', 5000);
});

// Letzte Person übrig: Zeitlupe, die siegreiche Figur kann sich weiter bewegen
net.on('finale', (d) => {
  if (phase !== 'playing') return;
  game.onFinale(d);
  document.body.classList.add('slowmo');
  const ms = d.seconds * 1000;
  if (d.winner.id === myId || (d.team || []).includes(myId)) {
    sfx.victory();
    if ((d.team || []).length > 1) hud.center('Your team wins!', 'Enjoy the moment 🌸', ms);
    else hud.center('Last one standing!', 'Enjoy the moment 🌸', ms);
  } else if ((d.team || []).length > 1) {
    hud.center(`${d.winner.name}’s team wins!`, '', ms);
  } else {
    hud.center(`${d.winner.name} wins!`, '', ms);
  }
});

net.on('matchEnd', (data) => {
  if (phase !== 'playing') return;
  game.onMatchEnd();
  document.body.classList.remove('slowmo');
  const mine = data.standings.find((s) => s.id === myId);
  if (mine) myPlace = mine.place;
  const won = wonMatch(data, myId);
  renderResults(data, myId, myPlace);
  phase = 'results';
  document.body.classList.remove('in-match');
  updateLockOverlay();
  if (won) {
    // Siegesbild im Vollbild. Das Foto ist das nächste gezeichnete Bild der Partie.
    hud.center('', '', 0);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (phase !== 'results') return;
      renderVictory(data, myId, game.takePhoto());
      showVictory(true);
    }));
    return;
  }
  hud.center((data.team || 1) > 1 && data.winner ? `${data.winner.name}’s team wins!` : `${data.winner ? data.winner.name : 'Nobody'} wins!`, '', 3000);
  setTimeout(() => {
    if (phase === 'results') showScreen('results');
  }, 1800);
});

net.on('roomClosed', (d) => {
  if (phase === 'lobby' || phase === 'playing') backToMenu(`Room closed: ${d?.reason || 'unknown'}`);
});

// ---------- Eingabe/Overlay ----------

input.on('lockchange', () => {
  if (!input.locked) hudChat.close();
  updateLockOverlay();
});
input.on('chat', () => {
  if (phase !== 'playing' || hudChat.isOpen) return;
  input.beginTyping();
  hudChat.open(game.teamSize > 1 ? 'Team' : 'All');
});
input.on('ping', () => {
  if (phase === 'playing') game.requestMark();
});
input.on('tab', (down) => {
  if (phase === 'playing') hud.toggleScoreboard(down);
});
input.on('map', () => {
  if (phase === 'playing') game.toggleMap();
});

// Tastenbelegung in den Einstellungen; Hinweise im Spiel folgen der Belegung
mountKeybindEditor(input.binds, {
  table: $('keybind-table'),
  reset: $('keybind-reset'),
  note: $('keybind-note'),
  dialog: $('settings'),
});
input.binds.onChange(() => refreshKeyHints(input.binds));
refreshKeyHints(input.binds);
// Das Tastaturlayout (z. B. QWERTZ) kennt der Browser erst etwas später
setTimeout(() => refreshKeyHints(input.binds), 500);

$('lock-overlay').addEventListener('click', async () => {
  sfx.ensure();
  const ok = await input.requestLock();
  if (!ok) hud.toast('Could not capture the mouse. Please wait a moment and click again.');
});
// Früher gab es eine Design-Auswahl; „Paperwork“ ist jetzt das einzige Design.
localStorage.removeItem('kumo.theme');
// Ebenso gab es früher eine Touch-Steuerung fürs Handy; ihre Einstellung wird nicht mehr gebraucht.
localStorage.removeItem('kumo.touch');
// Vor den Konten band ein Geräteschlüssel den frei gewählten Namen an den Browser.
localStorage.removeItem('kumo.key');
localStorage.removeItem('kumo.name');

$('btn-leave-match').addEventListener('click', (e) => {
  e.stopPropagation();
  backToMenu();
});
$('btn-spectate-menu').addEventListener('click', () => backToMenu());
$('btn-results-menu').addEventListener('click', () => backToMenu());
const playAgain = () => {
  const again = lastPlay;
  backToMenu();
  // In einer Party startet die Führung für alle
  if (again && !social.follower) setTimeout(() => play(again.mode, again.values), 300);
};
$('btn-again').addEventListener('click', playAgain);
$('btn-victory-again').addEventListener('click', playAgain);
$('btn-victory-menu').addEventListener('click', () => backToMenu());
$('btn-victory-results').addEventListener('click', () => {
  showVictory(false);
  showScreen('results');
});

// Lautstärke in den Einstellungen (gespeichert im Browser)
for (const key of ['master', 'sfx', 'music']) {
  const el = $(`vol-${key}`);
  const out = $(`vol-${key}-out`);
  const show = () => {
    out.textContent = `${el.value} %`;
  };
  el.value = String(Math.round(sfx.volume(key) * 100));
  show();
  el.addEventListener('input', () => {
    sfx.setVolume(key, Number(el.value) / 100);
    show();
  });
  // Beim Loslassen ein Probegeräusch, damit man die Effekt-Lautstärke hört
  if (key !== 'music') el.addEventListener('change', () => sfx.pickup());
}

// Leiser Klick für Knöpfe und Karten außerhalb der Partie
document.addEventListener('click', (e) => {
  if (phase === 'playing') return;
  if (e.target.closest('button, .char-card, .map-card, .team-card, summary')) sfx.ui();
});

menu.setConnection('', 'Connecting to server …');
setAccount(null);
// Gespeicherte Anmeldung („Angemeldet bleiben“) führt direkt ins Hauptmenü, sonst Startbildschirm
showScreen('auth');
fetchAccount().then((acc) => {
  if (phase !== 'auth') return;
  if (acc) {
    setAccount(acc);
    enterMenu();
  } else {
    auth.show('login');
  }
});
// Menümusik startet, sobald der Browser Ton erlaubt (erste Berührung, Klick oder Taste)
sfx.setMenuMusic(true);

// Ladeanzeige ausblenden, sobald die Texturen da sind (oder nach Zeitlimit)
// Texturen und Waffenmodelle zählen je zur Hälfte in die Ladeanzeige
const loadShare = [0, 0];
const showLoad = (i, p) => {
  loadShare[i] = p;
  $('loading-fill').style.width = `${Math.round((loadShare[0] + loadShare[1]) * 50)}%`;
};
// Baummodelle laden nebenher (klein); fehlen sie beim Weltaufbau noch, kommen die Bäume kurz danach dazu
loadTrees();
Promise.all([
  preloadTextures((p) => showLoad(0, p)),
  Promise.race([loadWeaponModels(game.renderer, (p) => showLoad(1, p)), new Promise((r) => setTimeout(r, 15000))]),
]).then(() => {
  $('loading').classList.add('hidden');
  buildWeaponIcons(game.renderer);
});

// Für automatisierte Tests im Browser (z. B. Playwright) einsehbar
window.__kumo = { game, net, input, sfx, social, hudChat, lobbyChat, get phase() { return phase; } };
