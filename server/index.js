// Einstiegspunkt: Express (HTTP + gebautes Frontend), Socket.IO (Echtzeit) und SQLite.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { Server } from 'socket.io';
import { config } from './config.js';
import { openDatabase } from './db.js';
import { RoomManager } from './game/RoomManager.js';
import { Social } from './social.js';
import { sanitizeInput, sanitizeInputBatch, sanitizeName, defaultName } from './game/validation.js';
import { createAuthRouter } from './authRoutes.js';
import { legalPages } from './legal.js';
import { readCookie, hashSessionToken, SESSION_COOKIE } from './auth.js';
import { resolveClientIp, originAllowed, securityHeaders, createRateLimiter } from './security.js';
import { GAME_NAME, PROTOCOL_VERSION } from '../shared/constants.js';

const log = {
  info: (...a) => console.log(new Date().toISOString(), ...a),
  warn: (...a) => console.warn(new Date().toISOString(), ...a),
  error: (...a) => console.error(new Date().toISOString(), ...a),
};

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  log.error(`Node.js ${process.versions.node} ist zu alt. Benötigt wird Node.js 22.12 oder neuer (22 LTS).`);
  process.exit(1);
}

const db = await openDatabase(config.dbPath, log);
// Bei jedem Start: automatisch vergebene Namen (Spieler1234) aus der Rangliste entfernen
const purged = db.purgeGenericNames();
if (purged) log.info(`[DB] Rangliste bereinigt: ${purged} Standardname(n) wie „Spieler1234“ entfernt`);
db.purgeExpiredSessions();
const sessionSweep = setInterval(() => db.purgeExpiredSessions(), 3600 * 1000);
sessionSweep.unref();

const app = express();
app.disable('x-powered-by');
app.use(securityHeaders);

const proxyOptions = { trustProxy: config.trustProxy, trustedProxies: config.trustedProxies, realIpHeader: config.realIpHeader };
const requestIp = (req) => resolveClientIp(req.socket.remoteAddress, req.headers, proxyOptions);
const apiLimiter = createRateLimiter({ windowMs: 10000, max: 40, getIp: requestIp });
app.use('/api/', apiLimiter);

// Konten: Registrieren, Anmelden, Abmelden (Sitzung per HttpOnly-Cookie)
const authRouter = createAuthRouter({ db, requestIp, allowedOrigins: config.allowedOrigins, log });
app.use('/api/auth', authRouter);

app.get('/api/health', (req, res) => {
  res.json({ ok: true, game: GAME_NAME, protocol: PROTOCOL_VERSION, db: db.available, ...manager.stats(), uptime: Math.round(process.uptime()) });
});

app.get('/api/leaderboard', (req, res) => {
  res.json({ db: db.available, leaderboard: db.leaderboard(10), recent: db.recentMatches(5) });
});

app.get('/api/stats/:name', (req, res) => {
  const name = sanitizeName(String(req.params.name || ''));
  res.json({ db: db.available, stats: db.playerStats(name) });
});

const hasDist = fs.existsSync(path.join(config.distDir, 'index.html'));
if (hasDist) {
  app.use(legalPages({ distDir: config.distDir, infoFile: config.legalInfoPath, log }));
  app.use(express.static(config.distDir, { index: 'index.html', maxAge: '1h' }));
  app.get(/^\/(?!api\/|socket\.io\/).*/, (req, res) => res.sendFile(path.join(config.distDir, 'index.html')));
} else {
  app.get('/', (req, res) => {
    res.status(503).type('text/plain; charset=utf-8').send(
      'Das Frontend wurde noch nicht gebaut.\nBitte im Projektordner "npm run build" ausführen und den Server neu starten.\n'
      + '(Während der Entwicklung: "npm run dev" und http://localhost:5173 öffnen.)',
    );
  });
  log.warn('[HTTP] Ordner dist/ fehlt – bitte "npm run build" ausführen. API und Socket.IO laufen trotzdem.');
}

app.use((err, req, res, _next) => {
  log.error(`[HTTP] ${err.message}`);
  res.status(500).json({ ok: false });
});

const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 8 * 1024, // große Pakete ablehnen
  pingInterval: 10000,
  // Bei der ersten Shader-Kompilierung kann der Browser kurz blockieren.
  pingTimeout: 20000,
  serveClient: false,
  // Nur Verbindungen von der eigenen Seite annehmen (fremde Webseiten können sonst Besucher-Browser verbinden)
  allowRequest: (req, callback) => callback(null, originAllowed(req.headers, config.allowedOrigins)),
});

const manager = new RoomManager({ io, db, log, config });
manager.start();
// Freundesliste, Party und Einladungen
const social = new Social({ db, manager, log, send: (sid, ev, data) => io.to(sid).emit(ev, data) });
manager.onRoomState = (room, before) => {
  // Nur Beginn und Ende der Partie sind für andere interessant (Lobby → Partie → Ergebnis)
  if (room.state !== 'playing' && before !== 'playing') return;
  for (const p of room.players.values()) {
    const s = !p.isBot && p.socketId ? io.sockets.sockets.get(p.socketId) : null;
    if (s) social.touch(s);
  }
};

const connectionsPerIp = new Map();

function clientIp(socket) {
  return resolveClientIp(socket.conn?.remoteAddress || socket.handshake.address, socket.handshake.headers, proxyOptions);
}

io.on('connection', (socket) => {
  const ip = clientIp(socket);
  socket.data.ip = ip;
  const count = (connectionsPerIp.get(ip) || 0) + 1;
  if (count > config.maxConnectionsPerIp) {
    socket.emit('serverError', { error: 'Too many connections from your address.' });
    socket.disconnect(true);
    return;
  }
  connectionsPerIp.set(ip, count);

  // Sitzung aus dem Cookie des Verbindungsaufbaus. Nach An- oder Abmelden verbindet sich der
  // Browser neu. Beim Beitritt prüft der Server die Sitzung erneut (abgemeldet = Gast).
  socket.data.sessionHash = hashSessionToken(readCookie(socket.handshake.headers.cookie, SESSION_COOKIE));
  socket.data.guestName = defaultName();
  const account = db.sessionAccount(socket.data.sessionHash);
  socket.emit('session', { account: account ? { name: account.name } : null, guestName: socket.data.guestName });
  social.connect(socket, account);

  // Einfache Flutbegrenzung: max. 90 Nachrichten pro Sekunde und Verbindung
  let windowStart = Date.now();
  let messages = 0;
  let strikes = 0;
  socket.use((packet, next) => {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      messages = 0;
    }
    messages++;
    if (messages > 90) {
      if (messages === 91 && ++strikes >= 5) {
        log.warn(`[Socket] ${socket.id} (${ip}) getrennt: Nachrichtenflut`);
        socket.disconnect(true);
      }
      return; // Paket verwerfen
    }
    next();
  });

  let lastJoin = 0;
  socket.on('join', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const now = Date.now();
      if (now - lastJoin < 1000) {
        reply({ ok: false, error: 'Please wait a moment.' });
        return;
      }
      lastJoin = now;
      if (payload && payload.protocol !== undefined && payload.protocol !== PROTOCOL_VERSION) {
        reply({ ok: false, error: 'Outdated game version, please reload the page.' });
        return;
      }
      const party = social.partyOf(socket);
      if (party && party.members.length > 1) {
        // Party: Die Führung startet für alle, die anderen kommen automatisch mit
        if (party.leader !== socket.id) {
          reply({ ok: false, error: 'You are in a party: the party leader starts the match. Leave the party to play alone.' });
          return;
        }
        const members = social.partyClients(party);
        const results = manager.joinGroup(
          members.map((c, i) => ({ socket: c.socket, character: i === 0 ? payload?.character : c.character })),
          payload,
          party.code,
        );
        members.forEach((c, i) => {
          if (i > 0 && results[i].ok) c.socket.emit('partyJoined', results[i]);
        });
        reply(results[0]);
        social.pushParty(party);
        for (const c of members) if (c.account) social.notifyFriends(c.account.id);
        return;
      }
      reply(manager.join(socket, payload));
      social.touch(socket);
    } catch (err) {
      log.error(`[Socket] join-Fehler: ${err.stack || err.message}`);
      reply({ ok: false, error: 'Internal error while joining.' });
    }
  });

  socket.on('input', (payload) => {
    try {
      const input = sanitizeInput(payload);
      if (input) manager.input(socket, input);
    } catch (err) {
      log.error(`[Socket] input-Fehler: ${err.message}`);
    }
  });

  // Ab Protokoll 13: alle Eingaben eines Bilds gesammelt (siehe client/src/net.js)
  socket.on('inputs', (payload) => {
    try {
      for (const input of sanitizeInputBatch(payload)) manager.input(socket, input);
    } catch (err) {
      log.error(`[Socket] inputs-Fehler: ${err.message}`);
    }
  });

  // Ping-Messung des Clients: sofort bestätigen
  socket.on('netPing', (ack) => {
    if (typeof ack === 'function') ack();
  });

  socket.on('startNow', (ack) => {
    try {
      const ok = manager.startNow(socket);
      if (typeof ack === 'function') ack({ ok });
    } catch (err) {
      log.error(`[Socket] startNow-Fehler: ${err.message}`);
    }
  });

  // Private Lobby: Karte und Modus ändern (nur die gastgebende Person)
  socket.on('lobbyOptions', (payload, ack) => {
    try {
      const res = manager.configure(socket, payload);
      if (typeof ack === 'function') ack(res);
    } catch (err) {
      log.error(`[Socket] lobbyOptions-Fehler: ${err.message}`);
    }
  });

  // Chat: in Lobby und Partie an den Raum (der Raum wählt Lobby, Team oder alle), im Menü an die Party
  socket.on('chat', (payload) => {
    try {
      const text = payload && typeof payload === 'object' ? payload.text : null;
      if (payload?.to === 'party') social.partyChat(social.clients.get(socket.id), { text });
      else manager.chat(socket, text);
    } catch (err) {
      log.error(`[Socket] chat-Fehler: ${err.message}`);
    }
  });

  // Markierung (Ping) ans eigene Team
  socket.on('mark', (payload) => {
    try {
      manager.mark(socket, payload);
    } catch (err) {
      log.error(`[Socket] mark-Fehler: ${err.message}`);
    }
  });

  social.attach(socket);

  socket.on('leave', () => {
    try {
      manager.leave(socket, 'leave');
      social.touch(socket);
    } catch (err) {
      log.error(`[Socket] leave-Fehler: ${err.message}`);
    }
  });

  socket.on('disconnect', (reason) => {
    if (reason === 'ping timeout') log.warn('[Socket] Zeitüberschreitung beim Warten auf die Browserantwort.');
    try {
      manager.leave(socket, 'disconnect');
    } catch (err) {
      log.error(`[Socket] disconnect-Fehler: ${err.message}`);
    }
    try {
      social.disconnect(socket);
    } catch (err) {
      log.error(`[Socket] Sozial-Fehler beim Trennen: ${err.message}`);
    }
    const c = (connectionsPerIp.get(ip) || 1) - 1;
    if (c <= 0) connectionsPerIp.delete(ip);
    else connectionsPerIp.set(ip, c);
  });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    log.error(`Port ${config.port} ist bereits belegt. Anderen Port wählen, z. B. "PORT=3001 npm start", oder den belegenden Prozess beenden (sudo ss -ltnp | grep :${config.port}).`);
  } else if (err.code === 'EACCES') {
    log.error(`Keine Berechtigung für Port ${config.port}. Ports unter 1024 benötigen Root-Rechte – nutze z. B. 3000 und einen Reverse-Proxy.`);
  } else {
    log.error(`Serverfehler: ${err.message}`);
  }
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  log.info(`${GAME_NAME} läuft auf http://${config.host}:${config.port} (Teilnehmer je Karte, Rest KI; Lobby-Wartezeit ${config.lobbyWaitSeconds}s)`);
  if (config.host === '0.0.0.0') log.info(`Lokal: http://localhost:${config.port} – andere Geräte: http://<IP-dieses-Servers>:${config.port}`);
});

process.on('unhandledRejection', (reason) => log.error('[Prozess] Unbehandelte Promise-Ablehnung:', reason));
// Ein unerwarteter Fehler außerhalb der abgesicherten Pfade kann den Zustand beschädigen:
// sauber beenden, systemd (Restart=on-failure) startet den Dienst neu.
process.on('uncaughtException', (err) => {
  log.error('[Prozess] Unbehandelter Fehler – Server wird neu gestartet:', err.stack || err.message);
  shutdown('uncaughtException', 1);
});

let shuttingDown = false;
function shutdown(signal, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`${signal} empfangen – fahre herunter …`);
  manager.stop();
  apiLimiter.stop();
  authRouter.stop();
  io.close();
  server.close(() => {
    db.close();
    process.exit(code);
  });
  setTimeout(() => {
    db.close();
    process.exit(code);
  }, 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
