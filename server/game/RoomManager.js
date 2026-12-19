// Matchmaking, Raumverwaltung und feste Simulationsschleife.
import { randomBytes } from 'node:crypto';
import { TICK_DT } from '../../shared/constants.js';
import { Room } from './Room.js';
import { sanitizeCharacter, sanitizeMode, sanitizeRoomCode, sanitizeMap, sanitizeTeam, defaultName } from './validation.js';
import { teamPlayerCount, teamModeName } from '../../shared/teams.js';
import { sanitizeView } from '../../shared/view.js';
import { getMap } from '../../shared/maps.js';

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
    const id = `${mode === 'single' ? 'S' : mode === 'training' ? 'T' : 'M'}-${randomBytes(4).toString('hex')}`;
    // Trainingsplatz: eigene Karte, allein, keine KI (nur Zielfiguren)
    const training = mode === 'training';
    const map = getMap(training ? 'training' : mapId);
    const team = sanitizeTeam(teamSize);
    // Jede Partie hat so viele Teilnehmende, wie die Karte vorsieht; alle freien Plätze bekommen KI-Gegner.
    // Bewusst ohne Servereinstellung, damit eine alte MAX_PLAYERS-Zeile die Partien nicht verkleinert.
    const room = new Room({
      id,
      mode,
      code,
      map: map.id,
      // Duo/Squad: nur volle Teams (z. B. Bergtal im Squad 48 statt 50)
      maxPlayers: training ? 1 : teamPlayerCount(mode === 'single' ? map.singlePlayers : map.maxPlayers, team),
      teamSize: team,
      view: sanitizeView(view),
      lobbyWait: this.config.lobbyWaitSeconds,
      transport: this.transport,
      db: this.db,
      log: this.log,
      fillBots: !training,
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
    const mode = sanitizeMode(data.mode);
    const character = sanitizeCharacter(data.character);
    const mapId = sanitizeMap(data.map);
    const teamSize = sanitizeTeam(data.team);
    const view = sanitizeView(data.view);
    const code = mode === 'multi' ? sanitizeRoomCode(data.code) : null;
    if (mode === 'multi' && typeof data.code === 'string' && data.code.trim() !== '' && !code) {
      return { ok: false, error: 'Invalid room code (4–8 characters, letters A–Z and digits).' };
    }

    // Angemeldet = Kontoname (wird gewertet), sonst Gast mit Standardnamen (nicht gewertet).
    // Einen frei gewählten Namen gibt es nicht mehr, damit niemand unter fremdem Namen spielt.
    const account = socket.data?.sessionHash ? this.db?.sessionAccount?.(socket.data.sessionHash) : null;
    const name = account ? account.name : (socket.data?.guestName || defaultName());

    this.leave(socket, 'rejoin');

    const ip = socket.data?.ip || null;
    let room = null;
    if (mode === 'single' || mode === 'training') {
      const refused = this.canCreateRoom(ip);
      if (refused) return { ok: false, error: refused };
      room = this.createRoom(mode, null, ip, mapId, mode === 'training' ? 1 : teamSize, view);
    } else if (code) {
      room = [...this.rooms.values()].find((r) => r.mode === 'multi' && r.code === code && r.state !== 'closed');
      if (room && !room.canJoin()) {
        return {
          ok: false,
          error: room.state === 'playing' || room.state === 'ended'
            ? `A match is already running in room ${code}. Please wait or choose another code.`
            : `Room ${code} is full.`,
        };
      }
      if (!room) {
        const refused = this.canCreateRoom(ip);
        if (refused) return { ok: false, error: refused };
        // Private Räume: Karte und Teamgröße bestimmt, wer den Raum anlegt
        room = this.createRoom('multi', code, ip, mapId, teamSize, view);
      }
    } else {
      // Öffentliches Matchmaking getrennt nach Karte und Teamgröße (alle Partien in der 1. Person)
      room = [...this.rooms.values()].find((r) => r.mode === 'multi' && !r.code && r.map.id === mapId && r.teamSize === teamSize && r.canJoin());
      if (!room) {
        const refused = this.canCreateRoom(ip);
        if (refused) return { ok: false, error: refused };
        room = this.createRoom('multi', null, ip, mapId, teamSize, view);
      }
    }

    const player = room.addHuman(socket.id, name, character, account ? { id: account.id, name: account.name } : null);
    socket.join(room.id);
    this.socketRoom.set(socket.id, room.id);
    this.log.info(`[Raum ${room.id}] ${player.name} beigetreten (${room.humans.length}/${room.maxPlayers})`);
    room.lobbyDirty = true;
    return {
      ok: true,
      room: room.id,
      code: room.code,
      mode: room.mode,
      map: room.map.id,
      team: room.teamSize,
      view: room.view,
      playerId: player.id,
      name: player.name,
      guest: !account,
      character: player.character,
      lobby: room.lobbyInfo(),
    };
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
}
