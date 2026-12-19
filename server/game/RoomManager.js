// Matchmaking, Raumverwaltung und feste Simulationsschleife.
import { randomBytes, randomInt } from 'node:crypto';
import { TICK_DT } from '../../shared/constants.js';
import { Room } from './Room.js';
import { sanitizeCharacter, sanitizeMode, sanitizeRoomCode, sanitizeMap, sanitizeTeam, defaultName } from './validation.js';
import { teamPlayerCount, teamModeName } from '../../shared/teams.js';
import { sanitizeView } from '../../shared/view.js';
import { getMap } from '../../shared/maps.js';
import { partyFitsMode, randomCode } from '../../shared/social.js';

export class RoomManager {
  constructor({ io, db, log, config }) {
    this.io = io;
    this.db = db;
    this.log = log || console;
    this.config = config;
    this.rooms = new Map();
    this.socketRoom = new Map(); // socketId -> roomId
    this.timer = null;
    this.accumulator = 0;
    this.lastTime = 0;

    this.transport = {
      toRoom: (roomId, ev, ...args) => this.io?.to(roomId).emit(ev, ...args),
      toSocket: (sid, ev, ...args) => this.io?.to(sid).emit(ev, ...args),
      leaveRoom: (sid, roomId) => {
        const s = this.io?.sockets.sockets.get(sid);
        if (s) s.leave(roomId);
        if (this.socketRoom.get(sid) === roomId) this.socketRoom.delete(sid);
      },
    };
  }

  start() {
    this.lastTime = performance.now();
    // Kurzes Intervall + Akkumulator => im Mittel exakt TICK_RATE Simulationsschritte
    this.timer = setInterval(() => this.loop(), 8);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  loop() {
    const now = performance.now();
    this.accumulator += (now - this.lastTime) / 1000;
    this.lastTime = now;
    if (this.accumulator > 0.25) this.accumulator = 0.25; // nach Hängern nicht unendlich nachholen
    while (this.accumulator >= TICK_DT) {
      this.accumulator -= TICK_DT;
      this.tickAll();
    }
  }

  tickAll() {
    for (const room of this.rooms.values()) {
      const before = room.state;
      try {
        room.tick(TICK_DT);
      } catch (err) {
        this.log.error(`[Raum ${room.id}] Fehler in der Simulation: ${err.stack || err.message}`);
        try {
          room.close('internal error');
        } catch {
          /* ignorieren */
        }
      }
      if (room.state === 'closed') this.rooms.delete(room.id);
      if (room.state !== before) this.reportState(room, before);
    }
  }

  // Zustandswechsel eines Raums melden (Freundesliste und Party zeigen, wer gerade spielt)
  reportState(room, before) {
    if (!this.onRoomState) return;
    try {
      this.onRoomState(room, before);
    } catch (err) {
      this.log.error(`[Raum ${room.id}] Fehler beim Melden des Zustands: ${err.message}`);
    }
  }

  stats() {
    let humans = 0;
    for (const r of this.rooms.values()) humans += r.connectedHumans.length;
    return { rooms: this.rooms.size, humans };
  }

  // Offene Räume, die von dieser Adresse erzeugt wurden
  roomsCreatedBy(ip) {
    let n = 0;
    for (const r of this.rooms.values()) if (r.creatorIp === ip && r.state !== 'closed') n++;
    return n;
  }

  // Prüft, ob ein neuer Raum angelegt werden darf; liefert sonst eine Fehlermeldung
  canCreateRoom(ip) {
    if (this.rooms.size >= this.config.maxRooms) return 'The server is full. Please try again later.';
    if (ip && this.roomsCreatedBy(ip) >= (this.config.maxRoomsPerIp ?? Infinity)) {
      return 'Too many matches are already running from your address. Please wait until one ends.';
    }
    return null;
  }

  createRoom(mode, code, ip = null, mapId = undefined, teamSize = 1, view = 'third') {
    const id = `${mode === 'single' ? 'S' : 'M'}-${randomBytes(4).toString('hex')}`;
    const map = getMap(mapId);
    const team = sanitizeTeam(teamSize);
    // Jede Partie hat so viele Teilnehmende, wie die Karte vorsieht; alle freien Plätze bekommen KI-Gegner.
    // Bewusst ohne Servereinstellung, damit eine alte MAX_PLAYERS-Zeile die Partien nicht verkleinert.
    const room = new Room({
      id,
      mode,
      code,
      map: map.id,
      // Duo/Squad: nur volle Teams (z. B. Bergtal im Squad 48 statt 50)
      maxPlayers: teamPlayerCount(mode === 'single' ? map.singlePlayers : map.maxPlayers, team),
      teamSize: team,
      view: sanitizeView(view),
      lobbyWait: this.config.lobbyWaitSeconds,
      transport: this.transport,
      db: this.db,
      log: this.log,
      fillBots: true,
    });
    room.creatorIp = ip;
    this.rooms.set(id, room);
    this.log.info(`[Raum ${id}] erstellt (${mode}, ${map.name}, ${teamModeName(team)}${code ? `, Code ${code}` : ''})`);
    return room;
  }

  /**
   * Beitrittsanfrage verarbeiten. Liefert { ok, ... } oder { ok:false, error }.
   */
  join(socket, payload) {
    const data = payload && typeof payload === 'object' ? payload : {};
    return this.joinGroup([{ socket, character: data.character }], payload, null)[0];
  }

  // Name und Konto einer Verbindung: angemeldet = Kontoname (wird gewertet), sonst Gast mit Standardnamen.
  // Einen frei gewählten Namen gibt es nicht mehr, damit niemand unter fremdem Namen spielt.
  identity(socket) {
    const account = socket.data?.sessionHash ? this.db?.sessionAccount?.(socket.data.sessionHash) : null;
    return { account, name: account ? account.name : (socket.data?.guestName || defaultName()) };
  }

  // Freien, noch nicht vergebenen Code für eine neue private Lobby
  freeRoomCode() {
    for (let i = 0; i < 50; i++) {
      const code = randomCode(() => randomInt(2 ** 30) / 2 ** 30, 6);
      if (![...this.rooms.values()].some((r) => r.code === code && r.state !== 'closed')) return code;
    }
    return null;
  }

  /**
   * Eine Gruppe gemeinsam in dieselbe Partie bringen (Party: members[0] führt, partyKey hält sie im selben
   * Team). members = [{ socket, character }]. Die Einstellungen (Modus, Karte, Teamgröße, Code) kommen aus
   * payload. Liefert für jedes Mitglied das Beitrittsergebnis, bei einem Fehler für alle denselben Fehler.
   */
  joinGroup(members, payload, partyKey = null) {
    const data = payload && typeof payload === 'object' ? payload : {};
    const mode = sanitizeMode(data.mode);
    const mapId = sanitizeMap(data.map);
    const teamSize = sanitizeTeam(data.team);
    const view = sanitizeView(data.view);
    const fail = (error) => members.map(() => ({ ok: false, error }));
    let code = mode === 'multi' ? sanitizeRoomCode(data.code) : null;
    if (mode === 'multi' && typeof data.code === 'string' && data.code.trim() !== '' && !code) {
      return fail('Invalid room code (4–8 characters, letters A–Z and digits).');
    }
    const n = members.length;
    if (!partyFitsMode(n, teamSize)) {
      return fail(`Your party has ${n} players, that is too many for ${teamModeName(teamSize)}. Choose ${n <= 2 ? 'Duo or ' : ''}Squad, or Solo.`);
    }
    // Wer noch mitten in einer Partie lebt, kann nicht mitgenommen werden
    for (const m of members.slice(1)) {
      const r = this.roomOf(m.socket);
      const p = r?.bySocket.get(m.socket.id);
      if (r && r.state === 'playing' && p?.alive) return fail(`${p.name} is still playing a match. Wait until it ends.`);
    }

    const key = n > 1 ? partyKey ?? `group-${members[0].socket.id}` : null;
    const ip = members[0].socket.data?.ip || null;
    // Alte Räume verlassen, bevor ein neuer gesucht wird (zählt sonst als belegter Platz)
    for (const m of members) this.leave(m.socket, 'rejoin');

    let room = null;
    if (mode === 'single') {
      // Einzelspieler mit Party: gemeinsame Partie nur gegen KI
      const refused = this.canCreateRoom(ip);
      if (refused) return fail(refused);
      room = this.createRoom('single', null, ip, mapId, teamSize, view);
    } else if (code) {
      room = [...this.rooms.values()].find((r) => r.mode === 'multi' && r.code === code && r.state !== 'closed');
      if (room && !room.canJoin(n, key)) {
        if (room.state === 'playing' || room.state === 'ended') {
          return fail(`A match is already running in room ${code}. Please wait or choose another code.`);
        }
        return fail(room.humans.length + n > room.maxPlayers
          ? `Room ${code} is full.`
          : `Room ${code} has no team with ${n} free places for your party.`);
      }
      if (!room) {
        const refused = this.canCreateRoom(ip);
        if (refused) return fail(refused);
        // Private Räume: Karte und Teamgröße bestimmt, wer den Raum anlegt (änderbar in der Lobby)
        room = this.createRoom('multi', code, ip, mapId, teamSize, view);
      }
    } else if (data.private === true) {
      // Neue private Lobby mit zufälligem Code
      const refused = this.canCreateRoom(ip);
      if (refused) return fail(refused);
      code = this.freeRoomCode();
      if (!code) return fail('Could not create a private lobby, please try again.');
      room = this.createRoom('multi', code, ip, mapId, teamSize, view);
    } else {
      // Öffentliches Matchmaking getrennt nach Karte und Teamgröße (alle Partien in der 1. Person)
      room = [...this.rooms.values()].find((r) => r.mode === 'multi' && !r.code && r.map.id === mapId && r.teamSize === teamSize && r.canJoin(n, key));
      if (!room) {
        const refused = this.canCreateRoom(ip);
        if (refused) return fail(refused);
        room = this.createRoom('multi', null, ip, mapId, teamSize, view);
      }
    }

    const results = [];
    for (const m of members) {
      const { account, name } = this.identity(m.socket);
      const player = room.addHuman(m.socket.id, name, sanitizeCharacter(m.character), account ? { id: account.id, name: account.name } : null, key);
      m.socket.join(room.id);
      this.socketRoom.set(m.socket.id, room.id);
      this.log.info(`[Raum ${room.id}] ${player.name} beigetreten (${room.humans.length}/${room.maxPlayers})${key ? ' mit Party' : ''}`);
      results.push({ player, guest: !account });
    }
    room.lobbyDirty = true;
    const lobby = room.lobbyInfo();
    return results.map(({ player, guest }) => ({
      ok: true,
      room: room.id,
      code: room.code,
      mode: room.mode,
      map: room.map.id,
      team: room.teamSize,
      view: room.view,
      playerId: player.id,
      name: player.name,
      guest,
      character: player.character,
      lobby,
    }));
  }

  roomOf(socket) {
    const id = this.socketRoom.get(socket.id);
    return id ? this.rooms.get(id) : null;
  }

  leave(socket, reason = 'leave') {
    const room = this.roomOf(socket);
    this.socketRoom.delete(socket.id);
    if (!room) return;
    socket.leave(room.id);
    room.removeHuman(socket.id, reason);
    if (room.state === 'closed') this.rooms.delete(room.id);
  }

  input(socket, input) {
    const room = this.roomOf(socket);
    if (room) room.queueInput(socket.id, input);
  }

  startNow(socket) {
    const room = this.roomOf(socket);
    return room ? room.startNow(socket.id) : false;
  }

  // Private Lobby: Karte und Modus ändern
  configure(socket, opts) {
    const room = this.roomOf(socket);
    if (!room) return { ok: false, error: 'You are not in a lobby.' };
    const res = room.configure(socket.id, opts);
    if (res.ok) this.log.info(`[Raum ${room.id}] geändert: ${room.map.name}, ${teamModeName(room.teamSize)}`);
    return res;
  }

  chat(socket, text) {
    const room = this.roomOf(socket);
    return room ? room.chat(socket.id, text) : false;
  }

  mark(socket, data) {
    const room = this.roomOf(socket);
    return room ? room.mark(socket.id, data) : null;
  }

  // Wo ist diese Verbindung gerade? 'menu' | 'lobby' | 'match' | 'watching' (Zuschauen oder Ergebnis)
  statusOf(socket) {
    const room = this.roomOf(socket);
    if (!room) return 'menu';
    if (room.state === 'lobby' || room.state === 'countdown') return 'lobby';
    const p = room.bySocket.get(socket.id);
    return room.state === 'playing' && p?.alive ? 'match' : 'watching';
  }
}
