// Freundesliste, Party und Einladungen im Hauptmenü (Server: server/social.js).
import { escapeHtml, $ } from './ui.js';
import { ChatBox } from './chat.js';
import { getMap } from '../../shared/maps.js';
import { teamModeName } from '../../shared/teams.js';
import { getCharacter } from '../../shared/characters.js';
import { sanitizePartyCode, PARTY_CODE_LENGTH } from '../../shared/social.js';

const STATUS_TEXT = { offline: 'Offline', menu: 'Online', lobby: 'In a lobby', match: 'In a match', watching: 'Watching a match' };
const INVITE_MS = 120000; // Einladungen verfallen nach 2 Minuten

export class SocialUi {
  /**
   * @param {object} opts
   * @param {import('./net.js').Net} opts.net
   * @param {() => { character, map, team }} opts.prefs  aktuelle Auswahl im Menü
   * @param {(code: string, invite: object) => void} opts.onJoinRoom  Einladung in eine private Lobby angenommen
   * @param {() => void} opts.onPartyChange
   * @param {(text: string) => void} opts.toast  Hinweis, solange eine Partie läuft
   * @param {() => boolean} opts.inMatch
   */
  constructor({ net, prefs, onJoinRoom, onPartyChange, toast, inMatch }) {
    this.net = net;
    this.prefs = prefs;
    this.onJoinRoom = onJoinRoom;
    this.onPartyChange = onPartyChange;
    this.toast = toast;
    this.inMatch = inMatch;
    this.account = null;
    this.friends = { friends: [], incoming: [], outgoing: [] };
    this.party = null;
    this.invites = [];
    this.dialog = $('social');
    this.partyChat = new ChatBox($('party-chat'), { onSend: (text) => this.net.send('chat', { to: 'party', text }) });

    $('party-create').addEventListener('click', () => this.call('party:create', null, 'party'));
    $('party-join-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = sanitizePartyCode($('party-code-input').value);
      if (!code) {
        this.error('party', `The party code has ${PARTY_CODE_LENGTH} letters and digits.`);
        return;
      }
      this.call('party:join', { code }, 'party').then((res) => {
        if (res.ok) $('party-code-input').value = '';
      });
    });
    $('party-code-input').addEventListener('input', (e) => {
      e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    });
    $('party-leave').addEventListener('click', () => this.call('party:leave', null, 'party'));
    $('party-copy').addEventListener('click', () => copy(this.party?.code, $('party-copy')));
    $('party-members').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]');
      if (b) this.call(`party:${b.dataset.act}`, { id: b.dataset.id }, 'party');
    });

    $('friend-add-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('friend-name').value.trim();
      if (!name) return;
      this.call('friends:add', { name }, 'friends').then((res) => {
        if (res.ok) $('friend-name').value = '';
      });
    });
    for (const id of ['friends-list', 'friends-incoming', 'friends-outgoing']) {
      $(id).addEventListener('click', (e) => {
        const b = e.target.closest('button[data-act]');
        if (!b) return;
        const ev = { invite: 'party:invite', accept: 'friends:accept', decline: 'friends:decline', remove: 'friends:remove' }[b.dataset.act];
        if (b.dataset.act === 'remove' && !b.classList.contains('sure')) {
          // Entfernen erst beim zweiten Klick (kein Dialog, der den Ablauf unterbricht)
          b.classList.add('sure');
          b.textContent = 'Sure?';
          return;
        }
        this.call(ev, { name: b.dataset.name }, 'friends');
      });
    }
    $('lobby-friends').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-name]');
      if (!b) return;
      b.disabled = true;
      this.net.request('room:invite', { name: b.dataset.name }).then((res) => {
        b.textContent = res.ok ? 'Invited' : 'Failed';
        if (!res.ok) {
          b.disabled = false;
          b.title = res.error || '';
        }
      });
    });
    $('invites').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (b) this.answerInvite(Number(b.dataset.i), b.dataset.act === 'join');
    });

    net.on('friends', (payload) => {
      this.friends = payload || this.friends;
      this.render();
    });
    net.on('party', (state) => this.setParty(state));
    net.on('party:invited', (d) => this.addInvite('party', d));
    net.on('room:invited', (d) => this.addInvite('room', d));
    net.on('social:notice', (d) => this.notice(d?.text));
    net.on('connect', () => {
      // Neue Verbindung: Der Server kennt die alte Party nicht mehr
      this.setParty(null);
    });
    setInterval(() => this.expireInvites(), 5000);
  }

  // ---------- Zustand ----------

  setAccount(account) {
    this.account = account;
    if (!account) this.friends = { friends: [], incoming: [], outgoing: [] };
    this.render();
  }

  setParty(state) {
    const had = !!this.party;
    this.party = state || null;
    if (!state && had) this.partyChat.clear();
    this.render();
    this.onPartyChange?.();
    // Beim Beitritt die eigene Auswahl schicken (Figur; Karte und Modus zählen bei der Führung)
    if (state && !had) this.sendPrefs();
  }

  get inParty() {
    return !!this.party && this.party.members.length > 1;
  }

  // In einer Party, aber nicht die Führung: Die Führung startet für alle
  get follower() {
    return this.inParty && this.party.leader !== this.party.you;
  }

  leaderName() {
    return this.party?.members.find((m) => m.leader)?.name || '';
  }

  sendPrefs() {
    if (!this.party) return;
    this.net.send('party:prefs', this.prefs());
  }

  async call(ev, data, where) {
    this.error(where, '');
    const res = await this.net.request(ev, data);
    if (!res.ok && res.error) this.error(where, res.error);
    else if (res.text) this.message(res.text);
    if (res.party) this.setParty(res.party);
    return res;
  }

  error(where, text) {
    const el = where === 'party' ? $('party-error') : $('friends-msg');
    el.textContent = text;
    el.classList.toggle('bad', !!text);
  }

  message(text) {
    $('friends-msg').textContent = text;
    $('friends-msg').classList.remove('bad');
  }

  notice(text) {
    if (!text) return;
    if (this.inMatch()) this.toast(text);
    else this.message(text);
    this.partyChat.add({ ch: 'sys', text });
  }

  // ---------- Einladungen ----------

  addInvite(kind, d) {
    if (!d || typeof d.from !== 'string' || typeof d.code !== 'string') return;
    // Dieselbe Einladung nur einmal
    this.invites = this.invites.filter((i) => !(i.kind === kind && i.code === d.code));
    this.invites.push({ kind, from: d.from, code: d.code, map: d.map, team: d.team, at: Date.now(), n: (this.inviteN = (this.inviteN || 0) + 1) });
    if (this.inMatch()) this.toast(`${d.from} invited you to ${kind === 'party' ? 'a party' : 'a private lobby'}. Answer after the match.`);
    this.renderInvites();
  }

  expireInvites() {
    const now = Date.now();
    const before = this.invites.length;
    this.invites = this.invites.filter((i) => now - i.at < INVITE_MS);
    if (this.invites.length !== before) this.renderInvites();
  }

  async answerInvite(n, join) {
    const inv = this.invites.find((i) => i.n === n);
    this.invites = this.invites.filter((i) => i.n !== n);
    this.renderInvites();
    if (!inv || !join) return;
    if (inv.kind === 'party') {
      const res = await this.call('party:join', { code: inv.code }, 'party');
      if (!res.ok) this.notice(res.error || 'Could not join the party.');
      else this.message(`You joined ${inv.from}’s party.`);
    } else {
      this.onJoinRoom?.(inv.code, inv);
    }
  }

  renderInvites() {
    $('invites').innerHTML = this.invites.map((i) => {
      const what = i.kind === 'party'
        ? 'invites you to a party'
        : `invites you to a private lobby · ${escapeHtml(getMap(i.map).name)} · ${escapeHtml(teamModeName(i.team))}`;
      return `<div class="invite"><p><b>${escapeHtml(i.from)}</b> ${what}</p>`
        + `<button type="button" class="small-btn" data-i="${i.n}" data-act="join">Join</button>`
        + `<button type="button" class="small-btn" data-i="${i.n}" data-act="no">Not now</button></div>`;
    }).join('');
  }

  // ---------- Darstellung ----------

  render() {
    const signedIn = !!this.account;
    $('friends-guest').hidden = signedIn;
    $('friends-box').hidden = !signedIn;
    const f = this.friends;
    const canInvite = signedIn && (!this.party || this.party.members.length < this.party.max);
    const inParty = new Set(this.party?.members.map((m) => m.name) || []);
    $('friends-incoming').innerHTML = f.incoming.map((n) => `<li><span><b>${escapeHtml(n)}</b> <small>wants to be your friend</small></span>`
      + `<button type="button" class="small-btn" data-act="accept" data-name="${escapeHtml(n)}">Accept</button>`
      + `<button type="button" class="small-btn" data-act="decline" data-name="${escapeHtml(n)}">Decline</button></li>`).join('');
    $('friends-list').innerHTML = f.friends.length
      ? f.friends.map((fr) => {
        const online = fr.status !== 'offline';
        const invite = online && canInvite && !inParty.has(fr.name)
          ? `<button type="button" class="small-btn" data-act="invite" data-name="${escapeHtml(fr.name)}">Invite</button>` : '';
        return `<li class="${online ? 'on' : 'off'}"><i class="dot" aria-hidden="true"></i><span><b>${escapeHtml(fr.name)}</b> <small>${STATUS_TEXT[fr.status] || ''}</small></span>`
          + `${invite}<button type="button" class="small-btn ghost" data-act="remove" data-name="${escapeHtml(fr.name)}" title="Remove friend">Remove</button></li>`;
      }).join('')
      : '<li class="muted empty">No friends yet. Add someone by their username.</li>';
    $('friends-outgoing').innerHTML = f.outgoing.map((n) => `<li class="off"><span><b>${escapeHtml(n)}</b> <small>request sent</small></span>`
      + `<button type="button" class="small-btn ghost" data-act="decline" data-name="${escapeHtml(n)}">Cancel</button></li>`).join('');

    const p = this.party;
    $('party-none').hidden = !!p;
    $('party-box').hidden = !p;
    if (p) {
      $('party-code').textContent = p.code;
      const lead = p.leader === p.you;
      $('party-members').innerHTML = p.members.map((m) => {
        const me = m.id === p.you;
        const char = m.character ? getCharacter(m.character).name : '';
        const actions = lead && !me
          ? `<button type="button" class="small-btn ghost" data-act="promote" data-id="${m.id}">Make leader</button><button type="button" class="small-btn ghost" data-act="kick" data-id="${m.id}">Remove</button>` : '';
        return `<li class="${m.leader ? 'leader' : ''}"><span><b>${escapeHtml(m.name)}</b>${me ? ' (you)' : ''}${m.leader ? ' <em>★ leader</em>' : ''}`
          + ` <small>${escapeHtml(char)}${m.status !== 'menu' ? ` · ${STATUS_TEXT[m.status]}` : ''}</small></span>${actions}</li>`;
      }).join('');
      const settings = p.map ? `${getMap(p.map).name} · ${teamModeName(p.team)}` : '';
      $('party-note').textContent = p.members.length < 2
        ? `Share the code or invite friends. Up to ${p.max} players.`
        : lead
          ? `You lead the party: when you start, everyone comes along${settings ? ` (${settings})` : ''}.`
          : `${this.leaderName()} leads the party and starts the match${settings ? ` · ${settings}` : ''}.`;
    }
    const badge = f.incoming.length + this.invites.length;
    $('social-badge').hidden = !badge;
    $('social-badge').textContent = badge ? String(badge) : '';

    // Party auf dem Startzettel
    const strip = $('party-strip');
    strip.hidden = !this.inParty;
    if (this.inParty) {
      const names = p.members.map((m) => `${escapeHtml(m.name)}${m.leader ? ' ★' : ''}`).join(', ');
      const settings = p.map ? ` · ${getMap(p.map).name} · ${teamModeName(p.team)}` : '';
      strip.innerHTML = `<b>Party ${p.members.length}/${p.max}</b> <span>${names}</span>`
        + (this.follower
          ? `<small>Waiting for ${escapeHtml(this.leaderName())} to start${escapeHtml(settings)}</small>`
          : '<small>Everyone in your party joins your match</small>');
    }
  }

  // Online-Freunde für die private Lobby (Einladen)
  renderLobbyInvites(visible) {
    const box = $('lobby-invite');
    const online = this.account ? this.friends.friends.filter((f) => f.status !== 'offline') : [];
    box.hidden = !visible || !this.account;
    if (box.hidden) return;
    const key = online.map((f) => f.name).join('|');
    if (this.lobbyKey === key) return;
    this.lobbyKey = key;
    $('lobby-friends').innerHTML = online.length
      ? online.map((f) => `<li><span>${escapeHtml(f.name)}</span><button type="button" class="small-btn" data-name="${escapeHtml(f.name)}">Invite</button></li>`).join('')
      : '<li class="muted">No friends online right now.</li>';
  }

  refreshFriends() {
    if (!this.account) return;
    this.net.request('friends:list').then((res) => {
      if (!res.ok) return;
      this.friends = res;
      this.render();
    });
  }
}

// Text in die Zwischenablage; der Knopf zeigt kurz „Copied“
function copy(text, button) {
  if (!text) return;
  const done = () => {
    const old = button.textContent;
    button.textContent = 'Copied';
    setTimeout(() => { button.textContent = old; }, 1400);
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => {});
  else done();
}

export { copy as copyText };
