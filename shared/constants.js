// Gemeinsame Konstanten für Server und Client.
// Änderungen hier wirken auf Simulation (Server) und Vorhersage (Client) gleichermaßen.

export const GAME_NAME = 'Kumo Royale';
export const PROTOCOL_VERSION = 20; // 20: Westen/Helme/Heil-Items (Eingabe h, me.eq/hi/hl, Beute vest/helmet/bandage/potion), Airdrops (ad), zerstörbare Holzdeckung (bk); 19: Klettern nur mit gehaltener Sprungtaste (mv[11] climbHold); 18: Drache fliegt auf 160 m (DRAGON_HEIGHT); 17: Magazine (KEY.RELOAD, sl[3] = Schuss im Magazin, fx rd/rc); 16: Granaten (KEY.FRAG/KEY.SMOKE, Beute frag/smoke, fx gt/gx/gs, me.gr/me.gh); 15: Klettergrenze, Fallschirm im Spiel (mv[9..10]); 14: Mitfahrer

// Simulation
export const TICK_RATE = 30; // Server-Simulationsschritte pro Sekunde
export const TICK_DT = 1 / TICK_RATE;
// Siegeszeitlupe: Nach dem letzten Ausscheiden läuft die Partie so lange (echte Sekunden)
// mit verlangsamter Physik weiter, die siegreiche Figur bleibt steuerbar. Danach kommt das Siegesbild.
export const FINALE_SECONDS = 4;
export const FINALE_TIME_SCALE = 0.3;
export const SNAPSHOT_EVERY_TICKS = 2; // => 15 Zustands-Snapshots pro Sekunde

// Arena
export const ARENA_HALF = 450; // Arena reicht von -450 bis +450 (X und Z), 900 × 900 m
export const WATER_LEVEL = -3.0; // flache Teiche in Senken (nur knöcheltief, leichtes Abbremsen)
// Größte Teilnehmerzahl einer Karte. Jede Partie wird immer bis zur Zahl ihrer Karte (shared/maps.js) mit KI aufgefüllt.
export const MAX_PLAYERS_LIMIT = 100;

// Spielfigur
export const PLAYER_RADIUS = 0.5;
export const PLAYER_HEIGHT = 1.8;
export const EYE_HEIGHT = 1.6;
export const SHOULDER_OFFSET = 0.55; // Kamera/Zielursprung liegt leicht rechts der Figur
export const STEP_HEIGHT = 0.4;
export const MAX_HP = 100;
export const MAX_ARMOR = 100;
export const WALK_SPEED = 6;
export const SPRINT_SPEED = 9.5;
export const AIR_ACCELERATION = 12; // m/s² während eines Sprungs
export const JUMP_SPEED = 8;
// Doppelsprung: in der Luft ein zweites Mal springen (neuer Tastendruck nötig).
// Werte sind Startannahmen ohne Playtest.
export const AIR_JUMPS = 1; // Sprünge in der Luft bis zur nächsten Landung (Klettern zählt wie Boden)
export const AIR_JUMP_SPEED = 7.2; // m/s nach oben (Bodensprung: JUMP_SPEED), ergibt ca. 1,2 m extra
// Fallschaden: gemessen an der Fallhöhe vom höchsten Punkt seit dem letzten Bodenkontakt.
// Gleiten, Klettern und der Drachenflug setzen die Höhe zurück, Landungen im Gleitflug sind sicher.
export const FALL_SAFE_HEIGHT = 8; // m ohne Schaden (vom Turm, 6,2 m, mit Doppelsprung höchstens ein paar LP)
export const FALL_DAMAGE_PER_M = 4.5; // LP je Meter über der sicheren Höhe (≈ 30 m sind für 100 LP tödlich)
// Klettern: gegen eine Gebäudewand oder einen Turm laufen (vorwärts gedrückt halten)
export const CLIMB_SPEED = 3.4;
// Klettern geht höchstens so hoch über den Boden, an dem man angefangen hat (etwa drei Stockwerke).
// Ist die Wand höher, rutscht man langsam und ohne Fallschaden wieder herunter.
export const CLIMB_MAX_HEIGHT = 9;
export const CLIMB_SLIDE_SPEED = 3; // m/s beim Herunterrutschen
// Beim Klettern sind beide Hände an der Wand: keine Waffe. Danach so lange (s), bis die Hand wieder am Griff ist.
export const CLIMB_REGRIP = 0.3;
// Kletterweg (m) für einen Zyklus der Kletteranimation (jede Hand greift einmal neu zu)
export const CLIMB_CYCLE = 1.6;
// Fallschirm im Spiel (nach einem Sprung oder von einer Kante): Sprungtaste in der Luft, wenn der
// Doppelsprung verbraucht ist, ab doppelter Figurenhöhe über dem Boden
export const CHUTE_MIN_HEIGHT = 3.6;
export const GRAVITY = 22;
// Absprung vom Drachen: erst freier Fall (schnell nach unten, wenig Strecke), dann der Fallschirm
// (weit, aber langsam). Der Schirm öffnet per Sprungtaste oder von selbst CHUTE_AUTO_HEIGHT über dem Boden.
// Werte sind Startannahmen ohne Playtest.
export const FREEFALL_SPEED = 22; // m/s nach unten (Endgeschwindigkeit im freien Fall)
export const FREEFALL_DIVE_SPEED = 32; // m/s mit Sprint (Kopf voraus)
export const FREEFALL_MOVE_SPEED = 9; // m/s seitlich lenken im freien Fall
export const CHUTE_AUTO_HEIGHT = 20; // m über dem Boden öffnet der Schirm automatisch
export const CHUTE_BRAKE = 30; // m/s² Abbremsen beim Öffnen (von 22 auf 5,5 m/s in gut einer halben Sekunde)
export const GLIDE_FALL_SPEED = 5.5; // m/s Sinken am offenen Schirm
export const GLIDE_SPEED = 14;
export const PICKUP_RANGE = 2.6;
export const HEADSHOT_HEIGHT = 1.45; // Treffer oberhalb dieser Höhe (über den Füßen) zählen als Kopftreffer

// Ducken und Sliden (Rennen, dann Ducken)
export const CROUCH_HEIGHT = 1.2; // Figurenhöhe geduckt (passt hinter Heukarren und Kisten)
export const CROUCH_EYE_HEIGHT = 1.1;
export const CROUCH_SPEED = 3.4;
export const SLIDE_MIN_SPEED = 7.2; // so schnell muss man laufen (Sprint), damit Ducken zum Slide wird
export const SLIDE_BOOST_SPEED = 12.5; // Anfangstempo des Slides
export const SLIDE_FRICTION = 6.5; // Abbremsung in m/s² auf ebenem Boden
export const SLIDE_SLOPE_GRAVITY = 0.7; // Anteil der Hangabtriebskraft (bergab länger, bergauf kürzer)
export const SLIDE_END_SPEED = 4.2; // darunter endet der Slide (man bleibt geduckt)
export const SLIDE_MAX_TIME = 2.4; // Sekunden
export const SLIDE_COOLDOWN = 0.7; // Sekunden bis zum nächsten Slide
export const SLIDE_STEER = 2.2; // Lenken im Slide (rad/s)

// Drachenflug zum Partiestart
export const DRAGON_HEIGHT = 160; // Flughöhe über Normalnull (1.35.0: höher, damit der freie Fall mit Höhenmesser länger dauert; vorher 92)
export const DRAGON_SPEED = 26; // m/s
export const DRAGON_LEAD_IN = 70; // m vor dem Kartenrand startet der Flug
export const DRAGON_OPEN_AFTER = 12; // m hinter dem Kartenrand darf man abspringen
export const DRAGON_FORCE_BEFORE = 25; // m vor dem anderen Kartenrand wirft der Drache alle ab

// Tastenbits der Eingabe
export const KEY = Object.freeze({
  FWD: 1,
  BACK: 2,
  LEFT: 4,
  RIGHT: 8,
  JUMP: 16,
  SPRINT: 32,
  FIRE: 64,
  USE: 128,
  CROUCH: 256,
  VEHICLE: 512, // Ein- und Aussteigen (Flanke)
  AIM: 1024, // Zielen (gehalten): weniger Streuung, im Client Zoom und Visier
  SEAT: 2048, // Platz im Fahrzeug wechseln (Flanke)
  FRAG: 4096, // Sprenggranate bereithalten (gehalten), Loslassen wirft
  SMOKE: 8192, // Rauchgranate bereithalten (gehalten), Loslassen wirft
  RELOAD: 16384, // Nachladen (Flanke)
});
export const KEY_MASK = 32767;

export const MAX_PITCH = 1.3;

// Spielerflags in Snapshots
export const FLAG = Object.freeze({
  ALIVE: 1,
  GLIDING: 2,
  GROUND: 4,
  SPRINT: 8,
  BOT: 16,
  CROUCH: 32,
  SLIDE: 64,
  RIDING: 128, // sitzt noch auf dem Drachen (Figur unsichtbar)
  CLIMB: 256, // klettert an einer Wand
  DRIVE: 512, // sitzt in einem Fahrzeug
  DOWN: 1024, // niedergeschlagen (nur Duo/Squad): kriecht, kann nicht kämpfen
  REVIVE: 2048, // belebt gerade jemanden aus dem eigenen Team wieder
  FREEFALL: 4096, // nach dem Absprung im freien Fall (Schirm noch zu, zusammen mit GLIDING)
  LEAN: 8192, // Mitfahrer im Auto lehnt sich zum Schießen aus dem Fenster (zusammen mit DRIVE)
});

// Teams: Solo (1), Duo (2), Squad (4). Teammitglieder können sich nicht verletzen.
// Wer im Duo/Squad alle Lebenspunkte verliert, wird erst niedergeschlagen, solange noch jemand
// aus dem Team steht. Das Team kann ihn dann wiederbeleben. Werte sind Startannahmen ohne Playtest.
export const TEAM_SIZES = Object.freeze([1, 2, 4]);
export const TEAM_MODE_NAMES = Object.freeze({ 1: 'Solo', 2: 'Duo', 4: 'Squad' });
export const DOWN_HP = 100; // eigene Lebenspunkte im niedergeschlagenen Zustand
export const DOWN_BLEED = 3; // LP pro Sekunde (ohne Hilfe nach gut 33 s ausgeschieden)
export const DOWN_SPEED = 1.6; // Kriechtempo in m/s
export const DOWN_HEIGHT = 0.8; // Trefferhöhe am Boden
export const DOWN_EYE_HEIGHT = 0.6;
export const REVIVE_SECONDS = 5; // so lange muss man neben der Person bleiben
export const REVIVE_RANGE = 2.4; // m
export const REVIVE_HP = 30; // Lebenspunkte nach dem Wiederbeleben

// Zonenphasen: Wartezeit, Schrumpfdauer, Zielradius, Schaden pro Sekunde außerhalb
export const ZONE_START_RADIUS = Math.ceil(ARENA_HALF * Math.SQRT2);
// Jede Phase ist kürzer als die vorige; danach wandert die kleine Endzone und schrumpft weiter (ZONE_MOVE).
export const ZONE_PHASES = [
  { wait: 70, shrink: 50, radius: 380, dps: 2 },
  { wait: 50, shrink: 40, radius: 275, dps: 3 },
  { wait: 38, shrink: 33, radius: 180, dps: 5 },
  { wait: 28, shrink: 26, radius: 100, dps: 7 },
  { wait: 20, shrink: 20, radius: 50, dps: 9 },
  { wait: 14, shrink: 16, radius: 24, dps: 12 },
];
// Wandernde Endzone: springt alle `hop` Sekunden zu einem neuen Ziel und schrumpft dabei bis auf 0
export const ZONE_MOVE = { time: 75, hop: 7, speed: 3.2, dps: 15 };
export const ZONE_FINAL_DPS = 20;

// Beute: Waffen, Munition, Westen und Helme (Stufe r, Weste mit Schild a), Heil-Items (Anzahl a), Granaten.
// Werte der Ausrüstung in shared/gear.js (seit 1.42.0; vorher sofort wirkende Medikits und Schild +50).
export const LOOT_TYPES = Object.freeze(['weapon', 'ammo', 'vest', 'helmet', 'bandage', 'medkit', 'potion', 'frag', 'smoke']);
