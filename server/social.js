// Freundesliste, Party und Einladungen (1.41.0).
// Freundschaften liegen in der Datenbank (nur Konten). Partys leben nur im Speicher: Wer die Seite schließt,
// verlässt die Party. Eine Party kann jede Verbindung gründen, auch Gäste; beitreten geht per Code oder
// per Einladung einer befreundeten Person.
import { randomBytes, randomInt } from 'node:crypto';
import { nameKey } from './auth.js';
import { sanitizeCharacter, sanitizeMap, sanitizeTeam } from './game/validation.js';
import { PARTY_MAX, sanitizePartyCode, randomCode, sanitizeChat, TokenBucket, CHAT_BURST, CHAT_REFILL } from '../shared/social.js';

// Reihenfolge, wenn ein Konto mehrere Verbindungen hat (zwei Tabs): die „wichtigste“ zählt
const STATUS_RANK = { offline: 0, menu: 1, watching: 2, lobby: 3, match: 4 };

const FRIEND_RESULT = {
  sent: (n) => ({ ok: true, text: `Friend request sent to ${n}.` }),
  accepted: (n) => ({ ok: true, text: `You and ${n} are now friends.` }),
  already: (n) => ({ ok: false, error: `${n} is already your friend.` }),
  pending: (n) => ({ ok: false, error: `You already sent ${n} a request.` }),
  self: () => ({ ok: false, error: 'That is your own name.' }),
  limit: () => ({ ok: false, error: 'The friend list is full (200 friends, 50 open requests).' }),
  missing: (n) => ({ ok: false, error: `There is no request from ${n}.` }),
};
const unavailable = { ok: false, error: 'The friend list is not available right now.' };

export class Social {
  /**
   * @param {object} opts
   * @param {object} opts.db       Datenbank (server/db.js)
   * @param {object} opts.manager  RoomManager (Status: Menü, Lobby, Partie)
   * @param {(sid: string, ev: string, data: any) => void} opts.send  Nachricht an eine Verbindung
   * @param {object} [opts.log]
   * @param {() => number} [opts.now]
   */
  constructor({ db, manager, send, log, now }) {
    this.db = db;
    this.manager = manager;
    this.send = send;
    this.log = log || console;
    this.now = now || (() => Date.now());
    this.clients = new Map(); // Socket-ID -> Verbindung
    this.byAccount = new Map(); // Konto-ID -> Set(Socket-ID)
    this.parties = new Map(); // Party-Code -> { code, leader: Socket-ID, members: [Socket-ID] }
  }

  // ---------- Verbindungen ----------

  connect(socket, account = null) {
    const c = {
      sid: socket.id,
      socket,
      id: randomBytes(4).toString('hex'), // öffentliche Kennung in der Party (statt der Socket-ID)
      account: account ? { id: account.id, name: account.name } : null,
      name: account ? account.name : socket.data?.guestName || 'Guest',
      character: null,
      map: null,
      team: 1,
      party: null,
      bucket: new TokenBucket(12, 0.4, this.now),
      chatBucket: new TokenBucket(CHAT_BURST, CHAT_REFILL, this.now),
    };
    this.clients.set(socket.id, c);
    if (c.account) {
      let set = this.byAccount.get(c.account.id);
      const first = !set;
      if (!set) {
        set = new Set();
        this.byAccount.set(c.account.id, set);
      }
      set.add(socket.id);
      this.pushFriends(c.account.id);
      if (first) this.notifyFriends(c.account.id);
    }
    return c;
  }

  disconnect(socket) {
    const c = this.clients.get(socket.id);
    if (!c) return;
    this.leaveParty(c, true);
    this.clients.delete(socket.id);
    if (c.account) {
      const set = this.byAccount.get(c.account.id);
      set?.delete(socket.id);
      if (set && !set.size) {
        this.byAccount.delete(c.account.id);
        this.notifyFriends(c.account.id);
      }
    }
  }

  // Status einer Verbindung hat sich geändert (Lobby betreten, Partie begonnen, verlassen …)
  touch(socket) {
    const c = this.clients.get(socket.id);
    if (!c) return;
    if (c.party) this.pushParty(this.parties.get(c.party));
    if (c.account) this.notifyFriends(c.account.id);
  }

  // ---------- Freunde ----------

  accountStatus(accountId) {
    let best = 'offline';
    for (const sid of this.byAccount.get(accountId) || []) {
      const c = this.clients.get(sid);
      const st = c ? this.manager.statusOf(c.socket) : 'offline';
      if (STATUS_RANK[st] > STATUS_RANK[best]) best = st;
    }
    return best;
  }

  friendsPayload(accountId) {
    const friends = this.db.friendsOf(accountId).map((f) => ({ name: f.name, status: this.accountStatus(f.id) }));
    // Online zuerst, dann alphabetisch (die Datenbank sortiert schon nach Namen)
    friends.sort((a, b) => (a.status === 'offline') - (b.status === 'offline'));
    const req = this.db.friendRequests(accountId);
    return {
      available: !!this.db.available,
      friends,
      incoming: req.incoming.map((r) => r.name),
      outgoing: req.outgoing.map((r) => r.name),
    };
  }

  pushFriends(accountId) {
    const sids = this.byAccount.get(accountId);
    if (!sids?.size) return;
    const payload = this.friendsPayload(accountId);
    for (const sid of sids) this.send(sid, 'friends', payload);
  }

  // Online-Freunde über eine Änderung bei accountId informieren
  notifyFriends(accountId) {
    for (const f of this.db.friendsOf(accountId)) this.pushFriends(f.id);
  }

  noticeAccount(accountId, text) {
    for (const sid of this.byAccount.get(accountId) || []) this.send(sid, 'social:notice', { text });
  }

  // Konto zu einem eingegebenen Namen
  findAccount(raw) {
    if (typeof raw !== 'string') return null;
    const name = raw.normalize('NFC').trim().slice(0, 32);
    if (!name) return null;
    const acc = this.db.accountByName(nameKey(name));
    return acc ? { id: acc.id, name: acc.name } : null;
  }

  // Ist other ein Freund von c (und online)?
  friendByName(c, raw) {
    if (!c.account) return null;
    const target = this.findAccount(raw);
    if (!target) return null;
    return this.db.friendsOf(c.account.id).some((f) => f.id === target.id) ? target : null;
  }

  addFriend(c, data) {
    if (!c.account) return { ok: false, error: 'Sign in to add friends.' };
    if (!this.db.available) return unavailable;
    const target = this.findAccount(data?.name);
    if (!target) return { ok: false, error: 'There is no player with this name.' };
    const res = this.db.requestFriend(c.account.id, target.id);
    const out = FRIEND_RESULT[res]?.(target.name) || unavailable;
    if (res === 'sent' || res === 'accepted') {
      this.pushFriends(c.account.id);
      this.pushFriends(target.id);
      this.noticeAccount(target.id, res === 'sent' ? `${c.account.name} sent you a friend request.` : `You and ${c.account.name} are now friends.`);
    }
    return out;
  }

  acceptFriend(c, data) {
    if (!c.account) return { ok: false, error: 'Sign in to add friends.' };
    const target = this.findAccount(data?.name);
    if (!target) return { ok: false, error: 'There is no player with this name.' };
    const res = this.db.acceptFriend(c.account.id, target.id);
    const out = FRIEND_RESULT[res]?.(target.name) || unavailable;
    if (res === 'accepted') {
      this.pushFriends(c.account.id);
      this.pushFriends(target.id);
      this.noticeAccount(target.id, `${c.account.name} accepted your friend request.`);
    }
    return out;
  }

  declineFriend(c, data) {
    if (!c.account) return { ok: false, error: 'Sign in first.' };
    const target = this.findAccount(data?.name);
    if (!target) return { ok: false, error: 'There is no player with this name.' };
    const ok = this.db.declineFriend(c.account.id, target.id);
    if (ok) {
      this.pushFriends(c.account.id);
      this.pushFriends(target.id);
    }
    return { ok };
  }

  removeFriend(c, data) {
    if (!c.account) return { ok: false, error: 'Sign in first.' };
    const target = this.findAccount(data?.name);
    if (!target) return { ok: false, error: 'There is no player with this name.' };
    const ok = this.db.removeFriend(c.account.id, target.id);
    if (ok) {
      this.pushFriends(c.account.id);
      this.pushFriends(target.id);
    }
    return { ok };
  }

  // ---------- Party ----------

  partyOf(socket) {
    const c = this.clients.get(socket.id);
    return c?.party ? this.parties.get(c.party) || null : null;
  }

  // Verbindungen der Party, die führende zuerst
  partyClients(party) {
    const list = party.members.map((sid) => this.clients.get(sid)).filter(Boolean);
    list.sort((a, b) => (b.sid === party.leader) - (a.sid === party.leader));
    return list;
  }

  partyState(party, c) {
    const leader = this.clients.get(party.leader);
    return {
      code: party.code,
      you: c.id,
      leader: leader?.id || null,
      map: leader?.map || null,
      team: leader?.team || 1,
      max: PARTY_MAX,
      members: this.partyClients(party).map((m) => ({
        id: m.id,
        name: m.name,
        character: m.character,
        guest: !m.account,
        leader: m.sid === party.leader,
        status: this.manager.statusOf(m.socket),
      })),
    };
  }

  pushParty(party) {
    if (!party) return;
    for (const sid of party.members) {
      const c = this.clients.get(sid);
      if (c) this.send(sid, 'party', this.partyState(party, c));
    }
  }

  createParty(c) {
    if (c.party && this.parties.has(c.party)) return { ok: true, party: this.partyState(this.parties.get(c.party), c) };
    let code = null;
    for (let i = 0; i < 50 && !code; i++) {
      const candidate = randomCode(() => randomInt(2 ** 30) / 2 ** 30);
      if (!this.parties.has(candidate)) code = candidate;
    }
    if (!code) return { ok: false, error: 'Could not create a party, please try again.' };
    const party = { code, leader: c.sid, members: [c.sid] };
    this.parties.set(code, party);
    c.party = code;
    this.pushParty(party);
    if (c.account) this.notifyFriends(c.account.id);
    return { ok: true, party: this.partyState(party, c) };
  }

  joinParty(c, data) {
    const code = sanitizePartyCode(data?.code);
    const party = code ? this.parties.get(code) : null;
    if (!party) return { ok: false, error: 'There is no party with this code.' };
    if (c.party === code) return { ok: true, party: this.partyState(party, c) };
    if (party.members.length >= PARTY_MAX) return { ok: false, error: `This party is full (${PARTY_MAX} players).` };
    this.leaveParty(c);
    party.members.push(c.sid);
    c.party = code;
    this.pushParty(party);
    this.partyNotice(party, `${c.name} joined the party.`, c);
    return { ok: true, party: this.partyState(party, c) };
  }

  // quiet: beim Trennen der Verbindung keine Nachricht mehr an diese Verbindung
  leaveParty(c, quiet = false) {
    const party = c.party ? this.parties.get(c.party) : null;
    c.party = null;
    if (!party) return { ok: true };
    party.members = party.members.filter((sid) => sid !== c.sid);
    if (!quiet) this.send(c.sid, 'party', null);
    if (!party.members.length) {
      this.parties.delete(party.code);
      return { ok: true };
    }
    if (party.leader === c.sid) party.leader = party.members[0];
    this.pushParty(party);
    this.partyNotice(party, `${c.name} left the party.`);
    return { ok: true };
  }

  memberById(party, id) {
    return this.partyClients(party).find((m) => m.id === id) || null;
  }

  kick(c, data) {
    const party = c.party ? this.parties.get(c.party) : null;
    if (!party || party.leader !== c.sid) return { ok: false, error: 'Only the party leader can do that.' };
    const m = this.memberById(party, data?.id);
    if (!m || m === c) return { ok: false, error: 'This player is not in your party.' };
    this.leaveParty(m);
    this.send(m.sid, 'social:notice', { text: 'You were removed from the party.' });
    return { ok: true };
  }

  promote(c, data) {
    const party = c.party ? this.parties.get(c.party) : null;
    if (!party || party.leader !== c.sid) return { ok: false, error: 'Only the party leader can do that.' };
    const m = this.memberById(party, data?.id);
    if (!m) return { ok: false, error: 'This player is not in your party.' };
    party.leader = m.sid;
    this.pushParty(party);
    this.partyNotice(party, `${m.name} now leads the party.`);
    return { ok: true };
  }

  // Auswahl im Menü (Figur; Karte und Modus zählen nur bei der Party-Führung)
  prefs(c, data) {
    const d = data && typeof data === 'object' ? data : {};
    c.character = sanitizeCharacter(d.character);
    c.map = sanitizeMap(d.map);
    c.team = sanitizeTeam(d.team);
    if (c.party) this.pushParty(this.parties.get(c.party));
    return { ok: true };
  }

  inviteToParty(c, data) {
    const target = this.friendByName(c, data?.name);
    if (!target) return { ok: false, error: c.account ? 'You can only invite friends.' : 'Sign in to invite friends, or share your party code.' };
    if (!this.byAccount.get(target.id)?.size) return { ok: false, error: `${target.name} is offline.` };
    let party = c.party ? this.parties.get(c.party) : null;
    if (!party) {
      const res = this.createParty(c);
      if (!res.ok) return res;
      party = this.parties.get(c.party);
    }
    if (party.members.length >= PARTY_MAX) return { ok: false, error: `Your party is full (${PARTY_MAX} players).` };
    if (party.members.some((sid) => this.clients.get(sid)?.account?.id === target.id)) return { ok: false, error: `${target.name} is already in your party.` };
    for (const sid of this.byAccount.get(target.id)) this.send(sid, 'party:invited', { from: c.name, code: party.code });
    return { ok: true, text: `Invite sent to ${target.name}.` };
  }

  // Einladung in die eigene private Lobby (Code) an eine befreundete Person
  inviteToRoom(c, data) {
    const target = this.friendByName(c, data?.name);
    if (!target) return { ok: false, error: 'You can only invite friends.' };
    if (!this.byAccount.get(target.id)?.size) return { ok: false, error: `${target.name} is offline.` };
    const room = this.manager.roomOf(c.socket);
    if (!room || !room.isPrivate || room.state !== 'lobby') return { ok: false, error: 'Open a private lobby first.' };
    for (const sid of this.byAccount.get(target.id)) {
      this.send(sid, 'room:invited', { from: c.name, code: room.code, map: room.map.id, team: room.teamSize });
    }
    return { ok: true, text: `Invite sent to ${target.name}.` };
  }

  partyChat(c, data) {
    const party = c.party ? this.parties.get(c.party) : null;
    if (!party) return { ok: false };
    const text = sanitizeChat(data?.text);
    if (!text) return { ok: false };
    if (!c.chatBucket.take()) {
      this.send(c.sid, 'chat', { ch: 'sys', text: 'You are sending messages too fast.' });
      return { ok: false };
    }
    for (const sid of party.members) this.send(sid, 'chat', { ch: 'party', name: c.name, text });
    return { ok: true };
  }

  partyNotice(party, text, except = null) {
    for (const sid of party.members) if (sid !== except?.sid) this.send(sid, 'chat', { ch: 'sys', text });
  }

  // ---------- Socket-Ereignisse ----------

  attach(socket) {
    const c = this.clients.get(socket.id);
    if (!c) return;
    const on = (ev, fn) => {
      socket.on(ev, (data, ack) => {
        const reply = typeof ack === 'function' ? ack : typeof data === 'function' ? data : () => {};
        try {
          if (!c.bucket.take()) {
            reply({ ok: false, error: 'Please slow down a little.' });
            return;
          }
          reply(fn(typeof data === 'function' ? undefined : data) || { ok: true });
        } catch (err) {
          this.log.error(`[Sozial] ${ev}-Fehler: ${err.stack || err.message}`);
          reply({ ok: false, error: 'Internal error.' });
        }
      });
    };
    on('friends:list', () => (c.account ? { ok: true, ...this.friendsPayload(c.account.id) } : { ok: false, error: 'Sign in to use the friend list.' }));
    on('friends:add', (d) => this.addFriend(c, d));
    on('friends:accept', (d) => this.acceptFriend(c, d));
    on('friends:decline', (d) => this.declineFriend(c, d));
    on('friends:remove', (d) => this.removeFriend(c, d));
    on('party:create', () => this.createParty(c));
    on('party:join', (d) => this.joinParty(c, d));
    on('party:leave', () => this.leaveParty(c));
    on('party:kick', (d) => this.kick(c, d));
    on('party:promote', (d) => this.promote(c, d));
    on('party:prefs', (d) => this.prefs(c, d));
    on('party:invite', (d) => this.inviteToParty(c, d));
    on('party:chat', (d) => this.partyChat(c, d));
    on('room:invite', (d) => this.inviteToRoom(c, d));
  }
}
