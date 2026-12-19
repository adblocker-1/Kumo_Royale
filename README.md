# Kumo Royale – Anime-Battle-Royale für den Browser

Ein originales, anime-inspiriertes 3D-Battle-Royale in der Ich-Perspektive (First Person) für Desktop-Browser mit Einzel- und Mehrspieler-Modus.
Jede Karte hat ihre eigene Teilnehmerzahl: Bergtal 50, Kirschhof 32, Tokio 100. Im Einzelspieler und im Mehrspieler wird bis dahin mit KI aufgefüllt Fehlende menschliche Spieler werden durch KI-Gegner ersetzt.
Modelle, Animationen, Effekte und Sounds entstehen prozedural im Code. Die gemalten Texturen (Himmel, Berge, Boden, Gebäude, Laub, Gesichter) wurden einmalig mit ElevenLabs erzeugt und liegen als feste Dateien im Projekt. Zur Laufzeit braucht das Spiel keinen externen Dienst, keine Zugangsdaten und keine Downloads.

- **Backend:** Node.js 22 LTS, Express 5, Socket.IO 4, SQLite (`better-sqlite3`)
- **Frontend:** Three.js, gebaut mit Vite. In der Produktion liefert der Node-Server die gebauten Dateien selbst aus: Spiel, API und WebSocket laufen über **einen** Port.

---

**Update auf Protokollversion 3.** Nach dem Kopieren der neuen Dateien das Frontend neu bauen, den Server neu starten und offene Browserfenster neu laden. Server und Client verwenden denselben Kartengenerator und dieselbe Bewegungssimulation. Der Server bestätigt jetzt auch die horizontale Geschwindigkeit. Für eine bestehende Installation im Projektordner `npm ci` und `npm run build` ausführen und anschließend den Dienst mit `sudo systemctl restart kumo-royale` neu starten.

## 1. Überblick

### Architektur

```
Browser (Three.js)                          Node.js-Server (maßgeblich)
──────────────────                          ───────────────────────────────
Eingaben 30×/s  ── Socket.IO "input" ──▶    Raum-Simulation, 30 Ticks/s
(Tasten, Blickrichtung, Waffenslot)         • Bewegung/Kollision (shared/world.js)
                                            • Treffer per Strahltest, Lebenspunkte, Schild
Vorhersage der eigenen Bewegung             • Beute, Zone, Ausscheiden, Sieger
mit demselben Code + Abgleich  ◀── "state" (15×/s) ── • KI-Gegner (gleiche Eingaben wie Menschen)
Interpolation anderer Spieler               • Matchmaking/Lobbys (RoomManager)
                                            • SQLite: Partien + Statistiken
```

- **Server-Autorität:** Der Client sendet nur Tastenzustände, Blickrichtung und gewünschten Waffenslot. Positionen, Treffer, Schaden, Munition, Beute, Zone, Ausscheiden und Sieg berechnet ausschließlich der Server. Behauptungen des Clients über Treffer oder Siege gibt es im Protokoll gar nicht.
- **Gemeinsamer Code (`shared/`):** Arena-Generator (deterministisch per Seed), Bewegung, Kollision und Strahltests werden von Server *und* Client verwendet. Der Client sagt so seine eigene Bewegung exakt vorher und gleicht sie mit dem Server ab (Client-Side Prediction + Reconciliation).
- **Einzelspieler** ist ein privater Raum auf demselben Server: 1 Mensch + 23 KI. Er funktioniert ohne andere Browser.
- **Mehrspieler:** automatisches öffentliches Matchmaking oder private Räume über einen frei wählbaren **Raumcode**. Nach Ablauf der Lobby-Wartezeit (Standard 30 s) oder per „Jetzt starten“ (nur Host) füllen KI-Gegner die freien Plätze auf.

### Funktionen

- **Anime-Grafik:** Cel-Shading mit abgestuften Schatten, warmem Sonnenlicht, blauer Luftperspektive und weichen Kontaktschatten, Randlicht, Tuschekonturen und Kantenglättung (SMAA auf Hoch); Modellierte Gesichtsprofile mit gemalten Augen, animierten Lidern und geschwungenen Haarsträhnen; gemaltes Himmels- und Bergpanorama; gemalte Texturen für Wiese, Pflaster, Hauswände, Ziegeldächer, Kisten und Felsen; Gras im Wind, Teiche, Bloom, Treffersterne und Geschwindigkeitslinien; 3D-Charakterstudio und kontrastreiches HUD
- **Karte und Gebäude.** Die Arena misst 900 × 900 Meter. Die Minikarte markiert sieben große Gebäude: Wolkenakademie, Talarchiv und Sonnenatelier in der Mitte, dazu Kranichspeicher, Teehaus der Winde, Mondbibliothek und Halle der Wächter in den vier Ecken. Alle haben vier Räume, einen Kreuzgang, vier Zugänge, Mobiliar und Beute. Rund 34 Dörfer mit Brunnen liegen auf vier quadratischen Ringen bis in die Kartenecken. Im hügeligen Außenbereich stehen 12 Wachtürme, deren Plattform man im Gleitflug ansteuern kann, außerdem 28 Wegschreine und 48 Heukarren als Deckung. Die Glasflächen sind undurchsichtig. Die normalen Dorfhäuser bleiben geschlossen.
- **Kartenwahl (Startmenü, über den Spielmodi).** Drei Karten stehen zur Wahl; Mehrspieler-Lobbys werden je Karte getrennt gefüllt:
  - **Bergtal** – die große Talkarte (900 × 900 m, 50 Teilnehmende, rund 6 Minuten), unverändert wie unten beschrieben.
  - **Kirschhof** – kleine Karte für schnelle Runden: 380 × 380 m mit einer Halle in der Mitte, zwei Dorfringen und vier Hotspots. 32 Teilnehmende, alle starten mit einer Kirschpistole, mehr und bessere Beute, fünf kurze Zonenphasen; nach gut 3 Minuten ist die Zone zu (Testpartien enden meist nach 1,5–2 Minuten).
  - **Tokio** – große Stadtkarte (1000 × 1000 m, 100 Teilnehmende) nach dem Vorbild Tokios: Straßenraster mit Alleen, Zebrastreifen und parkenden Autos, Hochhäuser mit Läden, Leuchtschildern und Videowänden (im Zentrum am höchsten, alle erkletterbar), Altstadtviertel mit Holzhäusern, eine große Kreuzung mit diagonalen Zebrastreifen, ein rot-weißer Fernsehturm mit Aussichtsplattform in 24 m (über die Beine erreichbar), ein Schreinpark mit Tor und Wald, ein Fluss mit Brücken und eine Hochbahn mit abgestellten Zügen (über die Stützen erreichbar). Fünf große Gebäude (Hauptbahnhof, Kaufhaus, Bibliothek, Rathaus, Hafenmarkt) haben Innenräume und Beute.
  - Größe, Zonenablauf und Teilnehmerzahl stehen in `shared/maps.js`, der Stadtaufbau in `shared/city.js`. `node scripts/round-times.js tokio 6` misst Rundenlängen je Karte.
- **Solo, Duo und Squad (Startmenü, unter der Kartenwahl).** Teams aus 1, 2 oder 4 Figuren auf allen Karten, im Einzel- und Mehrspieler. Die Teilnehmerzahl ergibt nur volle Teams (Bergtal im Squad 48 statt 50). Menschen bilden in Beitrittsreihenfolge die ersten Teams (im privaten Raum mit Raumcode also zusammen), die KI füllt die übrigen Plätze; öffentliche Lobbys sind nach Karte und Teamgröße getrennt, ein privater Raum übernimmt die Teamgröße von der Person, die ihn anlegt. Im eigenen Team gibt es keinen Schaden (Kugeln fliegen hindurch, Explosionen und Anfahren verletzen nicht). Wer im Duo/Squad alle Lebenspunkte verliert, wird niedergeschlagen, solange noch jemand aus dem Team steht: Die Figur kriecht (1,6 m/s), kann nicht kämpfen, hat 100 eigene LP (Schild schützt nicht) und verliert 3 LP/s. Ein Teammitglied belebt sie mit `E` in 5 Sekunden wieder (30 LP); Bewegen, Schießen oder Einsteigen bricht ab, während der Hilfe blutet niemand aus. Steht niemand mehr, scheidet das ganze Team aus; das letzte Team gewinnt, alle Mitglieder bekommen Platz 1. KI-Teammitglieder springen mit der führenden Figur (Mensch zuerst) ab, bleiben in deren Nähe und beleben wieder. HUD: Team-Übersicht oben links, farbige Markierungen über dem Team, Team-Punkte auf der Minikarte. Werte in `shared/constants.js` (`DOWN_*`, `REVIVE_*`), Teambildung in `shared/teams.js`.
- **Teamspiel und Soziales (1.41.0).**
  - **Markierungen (Pings):** Mittlere Maustaste oder `Q` markiert, worauf das Fadenkreuz zeigt: Gegner (rot, 8 s), Beute (Farbe der Seltenheit, bis sie aufgehoben ist, höchstens 20 s), Fahrzeuge (15 s) oder einen Ort (Farbe der Person, 15 s, je Person einer). Die Markierung erscheint im Bild mit Entfernung (außerhalb am Bildrand), als Raute auf Minikarte und großer Karte und als Zeile im Chat. Im Duo/Squad sieht das ganze Team sie, im Solo nur man selbst. KI-Teammitglieder laufen zu einem markierten Ort. Der Server nimmt Gegner, Beute und Fahrzeuge an ihrer echten Stelle, prüft Reichweite (600 m) und bremst Dauerklicken (3 auf einmal, dann eine je 0,8 s). Code: `client/src/pings.js`, `Room.mark`, Werte in `shared/social.js`.
  - **Chat:** `Enter` öffnet im Spiel die Chatzeile (Duo/Squad: Team, Solo: alle). Die Lobby hat einen eigenen Chat, die Party einen im Menü. Höchstens 120 Zeichen, 4 Nachrichten auf einmal, dann eine je 1,5 s. Texte werden nur als Text angezeigt, nie als HTML. Einen Sprachchat gibt es nicht (bräuchte WebRTC mit eigenem TURN-Server).
  - **Freundesliste (nur mit Konto):** Menü „Friends“: Freunde per Benutzername hinzufügen, Anfragen annehmen oder ablehnen, sehen, wer online, in einer Lobby oder in einer Partie ist, und Freunde in die Party oder in die eigene private Lobby einladen. Gespeichert in den Tabellen `friend_requests` und `friendships`; höchstens 200 Freunde und 50 offene Anfragen je Konto.
  - **Party:** Bis zu 4 Personen (auch Gäste, Beitritt per 6-stelligem Code oder Einladung). Nur die Führung startet; alle anderen kommen automatisch in dieselbe Partie und im Duo/Squad ins selbe Team (`arrangeTeams` in `shared/social.js`). Eine Party ist größer als das Team (z. B. 3 im Duo)? Dann lehnt der Server den Start mit einem Hinweis ab. Partys leben nur im Arbeitsspeicher: Wer die Seite schließt, verlässt sie.
  - **Private Lobby:** „+ Private lobby“ legt eine Lobby mit eigenem Code an (ebenso ein selbst eingetragener Raumcode). Sie startet erst, wenn die gastgebende Person (★) „Start now“ drückt oder alle Plätze belegt sind, und schließt nach 30 Minuten ohne Start. Karte und Modus lassen sich bis zum Start in der Lobby ändern.
- **Fahrzeuge (Tokio und Bergtal).** In Tokio stehen 16 Autos und 14 Motorräder auf den Straßen, in Bergtal 14 Motorräder bei Dörfern, Schreinen und Hotspots, auf Kirschhof gibt es keine. Mit `F` (in den Einstellungen änderbar) steigt man neben einem Fahrzeug ein und aus; am Steuer ist `W` Gas, `S` Bremse bzw. rückwärts, `A`/`D` lenken und die Leertaste die Handbremse. Fahrphysik, Kollision und Schaden rechnet der Server, der Client sagt die eigene Fahrt mit derselben Physik voraus (`shared/vehicles.js`). Fahrzeuge haben eigene Lebenspunkte (Auto 420, Motorrad 200), nehmen Schaden durch Schüsse, Zusammenstöße und harte Aufpralle, qualmen bei wenig Zustand und explodieren bei null (Flächenschaden im Umkreis von 6 m). Wer mit Tempo jemanden anfährt, verursacht Schaden. Im Auto ist man vor Schüssen geschützt, auf dem Motorrad nicht; am Steuer kann man nicht schießen. Motorgeräusch mit Drehzahl und Gängen, Ein-/Ausstieg, Quietschen, Aufprall und Explosion sind prozedurale Web-Audio-Klänge. KI-Gegner fahren nicht.
- **Rundenlänge.** Sechs Zonenphasen werden immer schneller (Wartezeit 70 → 14 s, Schrumpfen 50 → 16 s). Danach wandert die letzte, kleine Zone 75 Sekunden lang alle 7 Sekunden an eine neue Stelle und wird dabei bis auf null kleiner. Insgesamt dauert das 8 Minuten. Sobald nur noch eine Figur lebt, endet die Runde. Die eigene Spielzeit kann also deutlich kürzer ausfallen. Mit `node scripts/round-times.js` lassen sich zwölf Partien mit identischen Startwerten (Seeds 1 bis 12), einem passiven Spieler und 23 Bots vergleichen.
- **Bergtal:** Ein Wegenetz verbindet die Häuser mit dem zentralen Tor. Der Boden nutzt dieselbe Karte für Wegkanten, Schatten und Grasbewuchs. Baumkronen und Wildblumen entstehen aus prozeduralen Blattgruppen. Die beiden Pagoden außerhalb des Spielfelds dienen der Orientierung. Kirschhaine, bewegte Stoffbanner, Schilf und Seerosen gliedern die Landschaft.
- **Licht und Wasser.** Auf „Hoch“ berechnet das Spiel Kontaktschatten aus dem Tiefenbild. In Ufernähe rendert eine zweite Kamera die Spiegelung mit 512 × 288 Pixeln. Das erhöht die GPU-Last. In der Ferne, im Gleitflug und auf „Mittel“ oder „Niedrig“ wird eine Himmelsreflexion berechnet. Auf „Niedrig“ entfallen zusätzlich Wildblumen, Grashalme, Schilf, dynamische Schlagschatten und Bloom.
- **Bewegung.** Die Figuren beschleunigen und bremsen, behalten beim Sprung Schwung und können in der Luft begrenzt lenken. Die Knie federn je nach Fallgeschwindigkeit ab. Auf dem Gelände passen sich die Füße der Hangneigung an. Im seichten Wasser hinterlassen Schritte Wellenringe.
- **Animationen (prozedural, ohne Animationsdateien):** Schrittfrequenz nach Strecke, bewegliche Fußgelenke, seitliche Gewichtsverlagerung, richtungsabhängiger Lauf (vorwärts, rückwärts, seitwärts) mit Kurvenneigung und Abbremsbewegung, Sprint, Sprung, Fall und abfedernde Landung, Gleitflug mit schwenkendem Drachenflügel und weichem Kameraübergang bei der Landung, Anschlag mit Rückstoß, getragene Waffe im Sprint, Nahkampfschwung in wechselnder Richtung, Waffenwechsel, Trefferreaktion, Umfallen beim Ausscheiden; dazu mitschwingende Haare/Schals, Kameraerschütterung, weiteres Sichtfeld bei Tempo, Staub bei Landung und Sprint, Funkeln beim Aufsammeln
- **Charakterstudio.** Wähle eine von sechs Figuren und ziehe mit gedrückter Maustaste nach links oder rechts. Alternativ dreht „Drehen“ die Figur um 90 Grad. Bei fokussierter 3D-Ansicht drehen die Pfeiltasten in kleineren Schritten. „Porträt“, „Ganzkörper“ und „Standard“ wechseln die Perspektive. Auf „Hoch“ bleibt die Figur scharf, während die Landschaft dahinter weichgezeichnet wird.
- **Animation.** Beim Laufen und bei Treffern reagieren Augenbrauen, Wangen und Kiefer auf die Bewegung. Schals und Umhänge folgen dem Luftstrom und schwingen nach Richtungswechseln aus.
- **Startbildschirm.** Vor dem Hauptmenü meldet man sich an, legt ein Konto an (nur Benutzername und Kennwort) oder spielt als Gast. Gäste bekommen automatisch einen Namen wie `Spieler1234` und kommen nicht in die Rangliste. Mit „Angemeldet bleiben“ geht es 30 Tage lang direkt ins Hauptmenü.
- **Startmenü.** Für private Mehrspielerpartien „+ Private lobby“ wählen oder den Raumcode eintragen, den jemand anderes bekommen hat. Unter „Einstellungen“ findest du die Mausgeschwindigkeit, die Grafikstufe, die Lautstärke und die Tastenbelegung. Die Rangliste öffnet sich über das Pokalsymbol.
- Lobby mit Spielerliste, Countdown und Hinweis, wenn keine anderen Menschen verbunden sind (auch im HUD während der Partie)
- **Orientierung:** Der gelbe Pfeil dreht sich relativ zur Kamera. Er zeigt zum nächsten weißen Ring und gibt die Entfernung bis zum Rand in Metern an. Außerhalb des aktuellen Rings hat der Rückweg in die sichere Zone Vorrang. Nach dem Schließen des letzten Rings gibt es keinen sicheren Ort mehr.
- **Drachenflug und Absprung:** Alle starten auf dem Rücken eines Wolkendrachen, der auf einer zufälligen Route in 92 m Höhe über die Karte fliegt (gestrichelte Linie auf der Minikarte). Sobald er das Spielfeld erreicht (nach gut 3 Sekunden), lässt sich mit der Leertaste abspringen; wer bis 25 m vor dem gegenüberliegenden Kartenrand sitzen bleibt, wird automatisch abgeworfen. Das HUD zeigt den Countdown. Danach fällt man erst frei (WASD lenken, Shift = Sturzflug): schnell unten, aber wenig Strecke. Die Leertaste öffnet den Fallschirm, spätestens 20 m über dem Boden (oder einem Dach) geht er von selbst auf. Am offenen Schirm gleitet man weit und sinkt langsam (Shift = schneller sinken). Gelandet wird immer ohne Fallschaden. Wer in der Luft ist, ist geschützt.
- **Klettern:** Gegen die Wand eines Hauses, einer Mauer, einer Kiste oder an ein Turmbein laufen (W halten) – die Figur klettert hoch und steigt oben auf das Dach oder die Plattform. Springen stößt sich von der Wand ab. Innenwände, Möbel und Bäume sind nicht kletterbar.
- **Hotspots, Hügel und Deckung:** Acht benannte Hotspots mit besserer Beute liegen auf der Karte (auf der Minikarte als Stern): Burgruinen auf einem Hügel, Märkte mit Ständen, Steinbrüche mit Felsen und Lager mit Zelten und Heuballen. Dazu kommen 16 Hügel, rund 70 Deckungsnester aus Mauerecken, Kisten und Heu sowie mehr Kisten und Mauern im Gelände.
- **Papier-Look (Einstellungen → Design):** Die Welt wirkt wie eine Papierbühne: helle Farben, Pappwolken an Fäden, eine Papiersonne. Die Figuren sind flache Papierfiguren mit weißem Schnittrand, die sich zur Kamera drehen. Das Anime-Design bleibt wählbar.
- **Ducken und Sliden:** `C` hält die Figur geduckt (langsamer, kleinere Trefferfläche, ruhigeres Zielen). Ducken im Sprint löst einen Slide aus: kurzer Schub, Hangabtrieb, begrenztes Lenken; Springen aus dem Slide behält den Schwung. Unter niedrigen Decken bleibt die Figur automatisch geduckt.
- Ich-Perspektive mit Pointer Lock und gut sichtbarem Aktivierungshinweis; jede Partie läuft in der 1. Person (seit 1.35.0 kein 3.-Person-Modus mehr). Zu Fuß und als Mitfahrer mit Waffenbild (viewmodel.js), im freien Fall, am Schirm, am Steuer und beim Zuschauen aus den Augen der Figur (`updateHeadCam` in game.js, Kopf der Figur ausgeblendet). Auf dem Drachen und im Siegesbild gibt es die Schulterkamera; nach dem Absprung fährt sie in 1,1 s (`HEAD_BLEND_JUMP`) in den Kopf. Nach dem Absprung vom Drachen (Flughöhe `DRAGON_HEIGHT` 160 m) zeigt ein Höhenmesser links Höhe über Grund und Fallgeschwindigkeit bis zur Landung
- Waffen: Energieklinge (Nahkampf, immer dabei) und neun Schusswaffen; Munition, Medikits, Schilde
- **Seltenheit:** Jede Schusswaffe gibt es als Standard (grau), Selten (blau), Episch (lila) und Legendär (gold). Höhere Stufen haben eigene Schadenswerte, dazu weniger Streuung, schnellere Schüsse, mehr Reichweite, einen höheren Mindestschaden auf Distanz und ab Episch einen größeren Kopftreffer-Bonus. Manche Waffen gibt es nicht in jeder Stufe (z. B. MG erst ab Selten). Hotspots, Großgebäude und Türme enthalten häufiger seltene Waffen. Wer dieselbe Waffe in besserer Stufe aufhebt, wertet sie automatisch auf. Modelle ab Episch leuchten, legendäre tragen Goldbeschläge.
- Waffenrollen (jede Waffe ist in ihrem Bereich die beste; Schaden fällt mit der Entfernung ab, Dauerfeuer vergrößert die Streuung, das Fadenkreuz zeigt sie an):

  | Waffe | Stärkster Bereich | Besonderheit |
  |---|---|---|
  | Energieklinge | Nahkampf | Die Hälfte des Schadens geht am Schild vorbei |
  | Kirschpistole | 25–90 m | Sehr präzise, hoher Kopftreffer-Bonus (×1,75) |
  | Wirbel-MP | 0–18 m | Höchste Feuerrate, Schaden fällt ab 12 m deutlich ab |
  | Taifun-Schrotflinte | 0–8 m | 8 Schrotkugeln: aus nächster Nähe fast ein Treffer zum Ausschalten |
  | Himmelsgewehr | 15–70 m | Streuung wächst bei Dauerfeuer – in Feuerstößen schießen |
  | Mondlicht-Präzisionsgewehr | ab 60 m | Keine Streuung, Kopftreffer ×2 |
  | Donnerrevolver | 10–70 m | Langsamer, harter Einzelschuss, Kopftreffer ×2 |
  | Sturmflinte | 0–14 m | Halbautomatische Schrotflinte mit 6 Kugeln, schneller als die Taifun |
  | Gewitter-MG | 10–40 m | 120 Schuss, hohe Feuerrate, Streuung wächst stark |
  | Falkenauge | 70–150 m | Halbautomatisches Präzisionsgewehr, Kopftreffer ×1,8 |
- Schrumpfende Zone in 6 immer schnelleren Phasen mit steigendem Schaden außerhalb; danach wandert die Endzone und verschwindet schließlich ganz
- HUD: Lebenspunkte/Schild, Waffenslots/Munition, verbleibende Teilnehmer, Eliminierungen, Zonenstatus und Timer, Minikarte mit aktueller und nächster Zone, große Karte in der Hand (`M`) mit Planquadraten, Team und Laufweg zur Zone, Killfeed, Treffermarker, Schadenszahlen, Meldungen für Treffer/Ausscheiden/Sieg, Tab-Übersicht
- Zuschauermodus nach dem Ausscheiden, Ergebnisbildschirm mit Platzierungen
- KI-Gegner: landen bei Beute, sammeln Waffen/Munition/Heilung, wählen die Waffe nach Entfernung, greifen an (mit Reaktionszeit und Streuung), weichen der Zone aus und befreien sich, wenn sie festhängen
- Robustheit: Eingabeprüfung und Wertebegrenzung, Nachrichten-Flutbegrenzung, Verbindungen pro IP begrenzt, Begrenzung der Raumanzahl, volle oder bereits laufende Räume werden abgelehnt, Verbindungsabbrüche scheiden den Spieler sauber aus, verwaiste Räume werden geschlossen. Fehler in einem Raum schließen nur diesen Raum. Bei ausbleibender Antwort auf einen Socket.IO-Ping wartet der Server bis zu 20 Sekunden. Das gibt dem Browser beim Laden der 3D-Szene mehr Zeit. Ein Verbindungsverlust ohne Abmeldung fällt dadurch später auf.
- SQLite: abgeschlossene Partien, Teilnehmer pro Partie und Spielerstatistiken (Siege, Eliminierungen, Schaden, beste Platzierung). Fällt die Datenbank aus, läuft das Spiel weiter (Fehler werden protokolliert).
- Responsive Menüs und HUD, prozedurale Soundeffekte mit räumlichem Klang (Stereo, Entfernungsfilter, Hall) und eigene Menümusik „Wolkenweg“ (ebenfalls im Browser erzeugt, nur im Hauptmenü). Lautstärke für Gesamt, Effekte und Musik in den Einstellungen

### Annahmen und bewusste Vereinfachungen (offen benannt)

- **Keine Lag-Kompensation:** Treffer werden gegen die aktuelle Serverposition geprüft. Bei hoher Latenz muss man leicht vorhalten.
- **Keine Konten:** Statistiken werden dem *Namen* zugeordnet. Jeder kann jeden Namen benutzen.
- Die flachen Teiche bremsen am Boden leicht. Schwimmen und eine vollständige Flüssigkeitssimulation sind nicht vorgesehen. Die Fenster der öffentlichen Gebäude zeigen eine gezeichnete Spiegelung.
- Hitscan-Waffen ohne Nachladen (Munition ist ein Vorrat). Spieler kollidieren nicht miteinander. Hindernisse sind achsenparallele Quader oder Zylinder. Die KI verwendet lokale Ausweichbewegungen und kann an verwinkelten Innenwänden hängen bleiben.
- Ein Serverprozess hält alle Räume im Speicher (keine horizontale Skalierung). Für bis zu 100 Teilnehmer pro Partie und einige Dutzend Räume reicht das.
- Nur für PC mit Maus und Tastatur. Eine Touch-Steuerung für Handy oder Tablet gibt es nicht (seit Version 1.19.0 entfernt).
- Benötigt WebGL (jeder aktuelle Desktop-Browser).
- Die Figuren tragen individuell geschnittene Uniformen mit beweglichen Mantelschößen oder Haarsträhnen. Die Animationen sind prozedural. Die Stoffsimulation arbeitet mit verknüpften Punkten und einer vereinfachten Körperhülle. Bei großen Bewegungen können einzelne Stoffteile ineinandergreifen. Ab 55 Metern Kameradistanz entfallen die beweglichen Bänder und Umhänge anderer Figuren. Die Finger sind modelliert und bleiben in einer festen Pose.
- Die Figuren tragen alltagstaugliche Kleidung, sind erwachsen proportioniert und unterscheiden sich durch Frisur, Kleidung, Farben und Augen. Die Wahl ist rein optisch.

---

## 2. Projektbaum

```
.
├── README.md                     Diese Anleitung
├── package.json                  Abhängigkeiten und Skripte (dev, build, start, test, smoke)
├── package-lock.json             Exakte Versionen für "npm ci"
├── vite.config.js                Vite: Frontend in client/, Ausgabe nach dist/, Dev-Proxy
├── project.yaml                  Einstellungen der Claude-Code-Skills (Claude Code Game Studios)
├── .claude/                      Claude-Code-Skills und -Agenten (siehe Abschnitt „Claude-Code-Skills“)
├── .gitignore
├── client/
│   ├── index.html                Menü, Lobby, HUD, Overlays
│   ├── public/portraits/         Sechs lokal aus den 3D-Figuren gerenderte WebP-Porträts
│   ├── public/bergtal.png        Ingame-Aufnahme des Tempeltors für Menü und Ladebild
│   ├── public/textures/          Gemalte Texturen (mit ElevenLabs erzeugt): Himmel, Berge, Boden, Gebäude, Laub, Gesichter
│   └── src/
│       ├── main.js               Ablaufsteuerung (Menü ↔ Lobby ↔ Partie ↔ Ergebnis)
│       ├── net.js                Socket.IO-Client (gleicher Ursprung, keine feste Adresse)
│       ├── game.js               Szene, Interpolation, Kamera, Effekte, 3D-Menühintergrund
│       ├── prediction.js         Bewegungsvorhersage und Server-Abgleich der eigenen Figur
│       ├── input.js              Tastatur, Maus, Pointer Lock
│       ├── ui.js                 HUD, Menü, Lobby, Ergebnis
│       ├── minimap.js            Minikarte
│       ├── audio.js              Prozedurale Soundeffekte, Raumklang, Lautstärke
│       ├── music.js              Menümusik (Komposition und Klangerzeugung)
│       ├── styles.css            Lobby, HUD, Ladebild und Ergebnis
│       ├── showcase.css          Charakterstudio und Menüs
│       └── scene/
│           ├── toon.js           Cel-Shading-Material (Randlicht, weiche Hauttöne), Konturen-Shader
│           ├── pipeline.js       Licht, Bloom, Farbstimmung, Qualitätsstufen
│           ├── characters.js     Anime-Figuren: Kopf, gezeichnetes Gesicht, Haarsträhnen, Kleidung, Animation
│           ├── silk.js           Schals, Bänder und Schulterumhänge
│           ├── contact.js        Kontaktschatten und Tiefenschärfe
│           ├── stance.js         Anpassung der Beine an die Hangneigung
│           ├── wardrobe.js       Uniformen, Stoffbahnen und Accessoires
│           ├── weapons.js        Waffenmodelle
│           ├── worldMesh.js      Gelände, Wasser, Gras, Architektur, Himmel
│           ├── interiors.js      Innenräume und Fassaden der öffentlichen Gebäude
│           ├── valley.js         Wege, Baumkronen, Wildblumen, Berghänge
│           └── effects.js        Leuchtspuren, Treffersterne, Blüten, Zonenbarriere, Beute
├── shared/                       Von Server UND Client genutzt
│   ├── constants.js              Spielkonstanten, Tastenbits, Zonenphasen
│   ├── districts.js              Gebäudepositionen, Grundrisse, Mobiliar und Dächer
│   ├── world.js                  Arena-Generator, Bewegung, Kollision, Strahltests
│   ├── weapons.js                Waffenwerte, Schadensabfall, Streuungszuwachs
│   ├── characters.js             Figurendefinitionen, KI-Namen
│   ├── vehicles.js               Fahrzeugwerte, Fahrphysik, Fahrzeugschaden und -platzierung
│   └── rng.js                    Deterministischer Zufall
├── server/
│   ├── index.js                  Express + Socket.IO, Validierung, Flutschutz, Shutdown
│   ├── config.js                 Umgebungsvariablen und Standardwerte
│   ├── security.js               Client-IP hinter Proxys, Ursprungsprüfung, Sicherheits-Header, Rate-Limit
│   ├── auth.js                   Konten: scrypt-Hash, Namensregeln, Sitzungs-Cookie, Bremse gegen Durchprobieren
│   ├── authRoutes.js             /api/auth/register, /login, /logout, /me
│   ├── db.js                     SQLite (better-sqlite3) mit Fallback bei Ausfall
│   └── game/
│       ├── RoomManager.js        Matchmaking, Räume, feste Tick-Schleife
│       ├── Room.js               Maßgebliche Partie-Simulation
│       ├── Bot.js                KI-Gegner
│       ├── Zone.js               Schrumpfende Zone
│       └── validation.js         Prüfung aller Client-Werte
├── scripts/
│   ├── round-times.js            Reproduzierbare Simulation der Rundenlängen
│   └── smoke-test.js             End-to-End-Test gegen einen laufenden Server
├── test/
│   ├── districts.test.js        Tests für die drei Gebäude und die Zonendauer
│   ├── client.test.js            Zonenhinweise und Zurücksetzen der Steuerung
│   ├── movement.test.js          Beschleunigung, Sprung, Wasser, Fußstellung und Modelle
│   ├── silk.test.js              Anker, Dehnung und Bewegung aller Stoffvarianten
│   ├── wardrobe.test.js          Geometrie und Farbwerte aller sechs Uniformen
│   ├── prediction.test.js        Vorhersage, Abgleich, Glättung der eigenen Bewegung
│   ├── security.test.js          Proxy-IP, Ursprung, Raumlimit, Namensschutz, Sichtbarkeitsfilter
│   ├── weapons.test.js           Waffenrollen, Schadensabfall, Streuung, Schilddurchschlag
│   └── simulation.test.js        Unit-Tests + komplette KI-Partie ohne Netzwerk
└── deploy/
    ├── kumo-royale.service       systemd-Dienst
    └── nginx-kumo-royale.conf    Nginx-Reverse-Proxy mit WebSocket-Upgrade
```

Laufzeitdaten (nicht im Repository): `dist/` (Build-Ergebnis), `data/kumo-royale.db` (SQLite), `node_modules/`.

### Konfiguration (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `3000` | HTTP- und WebSocket-Port (beides auf einem Port) |
| `HOST` | `0.0.0.0` | Netzwerkschnittstelle. `0.0.0.0` = von anderen Geräten erreichbar. Hinter Nginx auf demselben Host: `127.0.0.1` |
| `DB_PATH` | `data/kumo-royale.db` | Pfad der SQLite-Datei (relativ zum Projektordner oder absolut) |
| `LOBBY_WAIT_SECONDS` | `30` | Wartezeit öffentlicher/privater Lobbys bis zum automatischen Start |
| `MAX_ROOMS` | `40` | Maximale gleichzeitige Räume. Die Teilnehmerzahl ist nicht einstellbar, sie kommt immer von der Karte (Bergtal 50, Kirschhof 32, Tokio 100), freie Plätze bekommen KI. Eine volle Tokio-Partie kostet rund 1,5 ms pro Tick (Budget 33 ms), auf schwacher Hardware mit vielen Räumen diesen Wert senken |
| `MAX_CONNECTIONS_PER_IP` | `8` | Schutz gegen Verbindungsfluten |
| `MAX_ROOMS_PER_IP` | `3` | Höchstens so viele gleichzeitige Partien darf eine IP-Adresse eröffnen (Schutz davor, dass ein Skript alle Räume belegt) |
| `TRUST_PROXY` | `0` | Auf `1` setzen hinter Nginx. `X-Forwarded-For` wird **nur** ausgewertet, wenn die Verbindung von `127.0.0.1`/`::1` oder einer Adresse aus `TRUSTED_PROXIES` kommt; verwendet wird der letzte (vom Proxy selbst angehängte) Eintrag. Gefälschte Header direkter Clients werden ignoriert. |
| `REAL_IP_HEADER` | leer | Hinter Cloudflare `CF-Connecting-IP` eintragen (nur zusammen mit `TRUST_PROXY=1`). Sonst sieht der Server statt der Besucheradresse nur die Adresse des Cloudflare-Knotens, und Adresslimits (Verbindungen, Räume, Anmeldeversuche) treffen viele Spieler gemeinsam. |
| `TRUSTED_PROXIES` | leer | Kommagetrennte IP-Adressen weiterer vertrauenswürdiger Proxys (z. B. Nginx auf einem anderen Rechner: `10.0.0.5`) |
| `ALLOWED_ORIGINS` | leer | Zusätzlich erlaubte Browser-Ursprünge für die Spielverbindung, kommagetrennt (z. B. `https://spiel.example.de`). Standard: nur dieselbe Adresse, über die die Seite geladen wurde. |
| `LEGAL_INFO` | `impressum.json` neben der Datenbank | JSON-Datei mit den Betreiberangaben für Impressum und Datenschutzerklärung (siehe unten). |

### Eingebaute Schutzmaßnahmen

- **Server ist maßgeblich:** Treffer, Schaden, Beute, Zone und Bewegung berechnet nur der Server; Eingaben werden geprüft und begrenzt.
- **Sichtbarkeitsfilter (gegen Wallhacks):** Jeder Spieler erhält nur Positionen von Gegnern, die er tatsächlich sehen kann (Sichtlinie, Entfernung bis 260 m, Nahbereich 22 m immer). Lebend-Status und K.-o.-Zahlen aller Spieler kommen als schlanke Liste ohne Positionen.
- **Verbindungs- und Raumlimits pro IP** (`MAX_CONNECTIONS_PER_IP`, `MAX_ROOMS_PER_IP`), dazu ein Anfrage-Limit für `/api/` (40 Anfragen je 10 s, danach HTTP 429).
- **Ursprungsprüfung:** Socket.IO-Verbindungen von fremden Webseiten werden mit HTTP 403 abgelehnt.
- **Sicherheits-Header:** Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy` u. a.
- **Konten:** Benutzernamen sind eindeutig (ohne Beachtung von Groß/Klein), 3–16 Zeichen. Namen wie `Spieler1234`, `Gast` und Bot-Namen sind reserviert. Kennwörter (mindestens 8 Zeichen) werden nur als scrypt-Hash mit eigenem Salz gespeichert (N=2^15, r=8, p=1; die Berechnung läuft außerhalb der Spielschleife).
- **Sitzung:** Zufälliges 256-Bit-Token im Cookie `kumo_sid` (`HttpOnly`, `SameSite=Strict`, über HTTPS `Secure`). Die Datenbank kennt nur dessen SHA-256-Hash. „Angemeldet bleiben“: 30 Tage, sonst endet die Sitzung mit dem Browser (serverseitig spätestens nach 1 Tag). Abmelden löscht die Sitzung auf dem Server.
- **Bremse gegen Durchprobieren:** Nach 8 falschen Kennwörtern für einen Namen ist dieser 15 Minuten gesperrt, nach 20 Fehlversuchen von einer Adresse ebenso diese Adresse. Höchstens 10 neue Konten je Adresse und Stunde. Ohne echte Besucheradresse (Proxy ohne `TRUST_PROXY`) gilt nur die Sperre je Name, damit nicht alle Spieler gemeinsam gesperrt werden. Anmeldeanfragen von fremden Webseiten werden abgelehnt.
- **Rangliste nur für Konten:** Gewertet werden nur angemeldete Spieler unter ihrem Kontonamen. Gäste spielen mit Standardnamen und können keinen eigenen Namen wählen, daher kann niemand unter fremdem Namen spielen.
- **Absturzverhalten:** Bei einem unerwarteten Fehler protokolliert der Server ihn, schließt die Datenbank sauber und beendet sich mit Fehlercode; systemd (`Restart=on-failure`) startet ihn nach 3 s neu.

---

## Herkunft der Texturen

Die Bilddateien in `client/public/textures/` wurden mit den Bildwerkzeugen von ElevenLabs (Modell „GPT Image") nach eigenen Beschreibungen erzeugt: ein Himmelspanorama, ein Bergpanorama, kachelbare Texturen für Wiese, Pflaster, Putz, Dachziegel, Steinmauer, Fels, Rinde, Kirschblüten und Laub, eine Kistenfläche sowie je ein Gesicht für die sechs Figuren. Sie zeigen keine bestehenden Figuren oder Marken. Fehlt eine Gesichtsdatei, zeichnet das Spiel das Gesicht ersatzweise selbst.

---

## Claude-Code-Skills (Claude Code Game Studios)

Im Ordner `.claude/` liegen Skills und Agenten aus [Claude Code Game Studios](https://github.com/donchitos/claude-code-game-studios) (Version 1.3.0, MIT-Lizenz, siehe `.claude/LICENSE-claude-code-game-studios.txt`). Claude Code lädt sie automatisch, wenn das Repository geöffnet ist (auch in Claude Code im Web). Für das Spiel selbst haben sie keine Bedeutung: Build, Server und Tests sind davon unabhängig.

- **Übernommen:** 78 Skills (`.claude/skills/`, aufrufbar als `/name`, z. B. `/help`, `/code-review`, `/perf-profile`, `/balance-check`, `/playtest-report`, `/bug-report`, `/smoke-check`), 49 Agenten (`.claude/agents/`) sowie die Hilfsdateien, die sie brauchen: `.claude/scripts/`, `.claude/docs/`, `.claude/rules/`, `.claude/engines/`, `.claude/genres/`, `.claude/hooks/yaml-helper.sh` (ein Hilfsskript, kein Hook) und `project.yaml` im Projektstamm.
- **Bewusst nicht übernommen:** alle automatischen Hooks und die `settings.json` des Gerüsts (Hooks, Berechtigungen, Statuszeile), dessen `CLAUDE.md` sowie die Update-Prüfung. Nichts davon greift automatisch in Sitzungen ein.
- **Hinweis:** Das Gerüst ist für eigene Ordner wie `design/` und `production/` ausgelegt; Skills, die Design-Dokumente oder Aufgabenlisten anlegen, schreiben dorthin. Manche Skills erwarten Teile des Gerüsts, die hier fehlen, und melden das dann. Aktualisieren: neue Version des Repositorys holen und dieselben Ordner erneut kopieren.

---

## 3. Quellcode

Der vollständige Quellcode aller oben gelisteten Dateien liegt in diesem Repository. Es gibt keine Platzhalter, und alle referenzierten Dateien sind enthalten.

---

## 4. Installation und Start auf einem frischen Ubuntu-/Debian-Server

Getestet mit Node.js 22 LTS (mindestens **22.12**) unter Ubuntu 22.04/24.04 und Debian 12.

```bash
# 1) Systempakete (curl/gnupg für das Node-Repository; build-essential + python3 nur als Rückfall,
#    falls better-sqlite3 selbst kompiliert werden muss; rsync/git zum Kopieren)
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg build-essential python3 git rsync

# 2) Node.js 22 LTS aus dem offiziellen NodeSource-Repository
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v      # muss v22.12.0 oder neuer anzeigen
npm -v

# 3) Eigener Systembenutzer und Zielordner
sudo useradd --system --create-home --home-dir /opt/kumo-royale --shell /usr/sbin/nologin kumo

# 4) Projektdateien kopieren – eine der beiden Varianten:
#    a) vom eigenen Rechner aus (im Projektordner ausführen):
#       rsync -av --exclude node_modules --exclude dist --exclude data ./ BENUTZER@SERVER:/tmp/kumo-royale/
#       danach auf dem Server: sudo rsync -a /tmp/kumo-royale/ /opt/kumo-royale/
#    b) direkt per git auf dem Server:
#       sudo git clone https://github.com/adblocker-1/BR-game.git /opt/kumo-royale-src
#       sudo rsync -a /opt/kumo-royale-src/ /opt/kumo-royale/
sudo mkdir -p /opt/kumo-royale/data
sudo chown -R kumo:kumo /opt/kumo-royale

# 5) Abhängigkeiten installieren, bauen, testen (als Benutzer kumo)
cd /opt/kumo-royale
sudo -u kumo npm ci                # installiert exakt die Versionen aus package-lock.json
sudo -u kumo npm run build         # erzeugt dist/ (Frontend)
sudo -u kumo npm test              # Unit-Tests + komplette KI-Testpartie (dauert ~1 s)

# 6) Starten (Vordergrund, Abbruch mit Strg+C)
sudo -u kumo env PORT=3000 HOST=0.0.0.0 npm start
```

Danach im Browser öffnen:

- auf dem Server selbst: `http://localhost:3000`
- von einem anderen Gerät: `http://<IP-des-Servers>:3000` (IP anzeigen: `hostname -I`)

**Schnelltest in einem zweiten Terminal:**

```bash
curl http://localhost:3000/api/health          # {"ok":true,...,"db":true,...}
cd /opt/kumo-royale && npm run smoke           # End-to-End-Test (HTTP, Einzel- und Mehrspieler, Abbruch)
```

Für den dauerhaften Betrieb: siehe Abschnitt 7 (systemd).

### Entwicklung (optional)

```bash
npm install
npm run dev     # startet Node-Server (Port 3000, mit --watch) und Vite-Dev-Server (Port 5173)
# Browser: http://localhost:5173  (Vite leitet /socket.io und /api an Port 3000 weiter)
```

In der Produktion wird **kein** Vite-Server benötigt. Das gebaute Frontend verbindet sich immer mit dem Server, von dem die Seite geladen wurde.

---

### Impressum und Datenschutzerklärung

Die Seiten `/impressum` und `/datenschutz` (Quelle: `client/public/impressum.html`, `datenschutz.html`) enthalten im Repository nur Platzhalter wie `{{NAME}}`. Name, Anschrift und E-Mail stehen in einer JSON-Datei auf dem Server, die nicht ins Git gehört; der Server setzt sie beim Ausliefern ein. Änderungen an der Datei gelten sofort, ohne Neustart.

```bash
sudo cp /opt/kumo-royale/deploy/impressum.example.json /opt/kumo-royale/data/impressum.json
sudo nano /opt/kumo-royale/data/impressum.json      # name, strasse, ort, land, email eintragen
sudo chown kumo: /opt/kumo-royale/data/impressum.json
```

Fehlt die Datei oder ein Feld, warnt der Server beim Start (`[Impressum] …`) und die Seite zeigt „[Angabe fehlt]“. Die übrigen Texte (Hosting, Cloudflare, Aufsichtsbehörde, Speicherdauer der nginx-Protokolle) stehen direkt in `datenschutz.html` und müssen bei Änderungen dort angepasst werden.

## 5. SQLite

- **Datei:** standardmäßig `data/kumo-royale.db` im Projektordner (bei der systemd-Variante `/opt/kumo-royale/data/kumo-royale.db`), änderbar über `DB_PATH`. Ordner und Tabellen werden beim Start automatisch angelegt. Daneben entstehen `-wal`/`-shm`-Dateien (WAL-Modus).
- **Kein separater SQL-Server nötig:** SQLite ist eine eingebettete Datenbank in einer Datei. Die Bibliothek `better-sqlite3` bringt SQLite selbst mit.
- **Systempakete:** `better-sqlite3` (ab Version 13) bringt fertig kompilierte Binärdateien für Linux x64/arm64 (glibc ab 2.34, also z. B. Ubuntu 22.04+ und Debian 12+, sowie musl/Alpine), Windows und macOS direkt im npm-Paket mit. `npm ci` lädt nichts nach und kompiliert nichts, dafür werden keine weiteren Pakete benötigt. Nur auf anderen Systemen (exotische Architektur, ältere glibc) muss man selbst kompilieren. Dafür braucht man `build-essential` (gcc/g++/make) und `python3`:
  `sudo apt-get install -y build-essential python3 && (cd node_modules/better-sqlite3 && npx --yes node-gyp rebuild --release --force_build=1)`
- **Tabellen:** `matches` (jede abgeschlossene Partie), `match_players` (Platzierung, Eliminierungen, Schaden je Teilnehmer inkl. KI), `player_stats` (Summen je Konto), `accounts` (Benutzername, scrypt-Hash des Kennworts), `sessions` (SHA-256 der Sitzungstokens mit Ablaufzeit), `friend_requests` und `friendships` (Freundesliste, seit 1.41.0; werden beim Start automatisch angelegt), `name_owners` (alte Namensbindung an Geräte vor 1.23.0, wird nicht mehr befüllt).
- **Alte Rangliste löschen (einmalig beim Umstieg auf Konten, 1.23.0):** `scripts/reset-players.js` legt zuerst eine Sicherungskopie `<datei>.sicherung-<datum>` an und leert dann `player_stats` und `name_owners`. Partien (`matches`, `match_players`), Konten und Sitzungen bleiben. Ohne `--ja` zeigt es nur an, was gelöscht würde:
  ```bash
  sudo systemctl stop kumo-royale
  cd /opt/kumo-royale && sudo -u kumo DB_PATH=/opt/kumo-royale/data/kumo-royale.db node scripts/reset-players.js        # Probelauf
  sudo -u kumo DB_PATH=/opt/kumo-royale/data/kumo-royale.db node scripts/reset-players.js --ja                             # löschen
  sudo systemctl start kumo-royale
  ```
- **Ausfall:** Kann die Bibliothek nicht geladen oder die Datei nicht geöffnet werden, startet der Server trotzdem. Er protokolliert `[DB] … Statistiken werden NICHT gespeichert`, `/api/health` meldet `"db": false`, und das Menü zeigt „Datenbank nicht verfügbar“. Spielen bleibt uneingeschränkt möglich.
- Optional ansehen: `sudo apt-get install -y sqlite3 && sqlite3 data/kumo-royale.db 'SELECT * FROM player_stats;'`
- Sicherung: Dienst kurz stoppen und die `.db`-Datei kopieren, oder im laufenden Betrieb `sqlite3 data/kumo-royale.db ".backup backup.db"`.

---

## 6. Zugriff aus dem Internet

### Variante A: direkt (am einfachsten, z. B. im LAN oder zum Testen)

Der Server lauscht mit `HOST=0.0.0.0` auf allen Schnittstellen. Port in der Firewall freigeben:

```bash
sudo ufw allow OpenSSH          # SSH-Zugang nicht aussperren!
sudo ufw allow 3000/tcp
sudo ufw enable
sudo ufw status
```

Bei Cloud-Servern zusätzlich in der Sicherheitsgruppe/Firewall des Anbieters TCP 3000 öffnen. Zu Hause muss der Router Port 3000 an den Rechner weiterleiten.
**Spieler öffnen:** `http://<öffentliche-IP-oder-Domain>:3000`

### Variante B: hinter Nginx (empfohlen, Port 80/443, HTTPS möglich)

```bash
sudo apt-get install -y nginx
sudo cp /opt/kumo-royale/deploy/nginx-kumo-royale.conf /etc/nginx/sites-available/kumo-royale
sudo nano /etc/nginx/sites-available/kumo-royale        # server_name auf eigene Domain/IP setzen
sudo ln -s /etc/nginx/sites-available/kumo-royale /etc/nginx/sites-enabled/kumo-royale
sudo rm -f /etc/nginx/sites-enabled/default              # optional: Standardseite deaktivieren
sudo nginx -t && sudo systemctl reload nginx

sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'      # Ports 80 und 443
sudo ufw delete allow 3000/tcp   # falls vorher freigegeben – Node ist dann nur noch lokal nötig
sudo ufw enable
```

In der systemd-Datei dann `HOST=127.0.0.1` und `TRUST_PROXY=1` setzen (siehe Abschnitt 7), damit Node nur lokal erreichbar ist.

Die mitgelieferte Konfiguration [`deploy/nginx-kumo-royale.conf`](deploy/nginx-kumo-royale.conf) leitet alles an `127.0.0.1:3000` weiter und reicht das **WebSocket-Upgrade** durch. Das ist für Socket.IO entscheidend:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

upstream kumo_royale {
    server 127.0.0.1:3000;
    keepalive 16;
}

server {
    listen 80;
    # Für IPv6 zusätzlich: listen [::]:80;
    server_name spiel.example.de;

    client_max_body_size 64k;

    location / {
        proxy_pass http://kumo_royale;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
        proxy_buffering off;
    }
}
```

HTTPS mit kostenlosem Let's-Encrypt-Zertifikat (Domain muss auf den Server zeigen):

```bash
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d spiel.example.de
```

**Spieler öffnen:** `http://spiel.example.de` bzw. nach certbot `https://spiel.example.de` (ohne Port).

### Zwei Geräte in dieselbe Partie bringen

1. Alle öffnen **dieselbe Adresse** (z. B. `http://203.0.113.10:3000` oder `https://spiel.example.de`).
2. **Öffentliches Matchmaking:** Alle wählen „Mehrspieler“ und lassen den Raumcode leer. Sie landen in derselben offenen Lobby, solange diese noch nicht gestartet ist.
   **Private Lobby:** Eine Person wählt „+ Private lobby“ und gibt den Code weiter (oder lädt Freunde direkt aus der Lobby ein). Die anderen tragen den Code ein und wählen „Mehrspieler“. Ein selbst ausgedachter Raumcode (z. B. `SAKURA1`) funktioniert genauso.
   **Party:** Unter „Friends“ eine Party gründen und den Code teilen; die Führung startet für alle.
3. Öffentliche Lobbys starten automatisch nach `LOBBY_WAIT_SECONDS` oder sofort, wenn die erste Person (Host, ★) „Start now“ klickt. Private Lobbys warten auf den Host. Freie Plätze füllen KI-Gegner.
4. Lokal testen: zwei Browserfenster (oder ein normales und ein privates Fenster) auf `http://localhost:3000`, beide „Mehrspieler“ mit gleichem Raumcode.

---

## 7. Dauerbetrieb mit systemd

Die Datei [`deploy/kumo-royale.service`](deploy/kumo-royale.service):

```ini
[Unit]
Description=Kumo Royale – Anime-Battle-Royale-Spielserver (Node.js)
Documentation=file:///opt/kumo-royale/README.md
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=kumo
Group=kumo
WorkingDirectory=/opt/kumo-royale
Environment=NODE_ENV=production
# Direkter Zugriff aus dem Netz: HOST=0.0.0.0. Nur über Nginx auf demselben Server: HOST=127.0.0.1 und TRUST_PROXY=1.
Environment=HOST=0.0.0.0
Environment=PORT=3000
Environment=TRUST_PROXY=0
Environment=DB_PATH=/opt/kumo-royale/data/kumo-royale.db
Environment=LOBBY_WAIT_SECONDS=30
Environment=MAX_ROOMS_PER_IP=3
# Weitere Proxys (andere Rechner) bzw. zusätzliche Domains, kommagetrennt:
# Environment=TRUSTED_PROXIES=10.0.0.5
# Environment=ALLOWED_ORIGINS=https://spiel.example.de
ExecStart=/usr/bin/node server/index.js
Restart=on-failure
RestartSec=3
# Etwas Härtung: Dateisystem schreibgeschützt bis auf den Datenordner
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/kumo-royale/data

[Install]
WantedBy=multi-user.target
```

Einrichten:

```bash
# Voraussetzung: Abschnitt 4 (npm ci, npm run build) ist erledigt und /opt/kumo-royale/data existiert
which node                                      # muss /usr/bin/node sein, sonst ExecStart anpassen
sudo cp /opt/kumo-royale/deploy/kumo-royale.service /etc/systemd/system/kumo-royale.service
sudo nano /etc/systemd/system/kumo-royale.service   # bei Nginx: HOST=127.0.0.1, TRUST_PROXY=1
sudo systemctl daemon-reload
sudo systemctl enable --now kumo-royale         # beim Booten starten + sofort starten

sudo systemctl status kumo-royale               # Status prüfen
journalctl -u kumo-royale -f                    # Logs live verfolgen
curl http://127.0.0.1:3000/api/health           # Erreichbarkeit prüfen
sudo systemctl restart kumo-royale              # Neustart (z. B. nach Update)
sudo systemctl stop kumo-royale                 # Stoppen
```

**Update einspielen:** neue Dateien nach `/opt/kumo-royale` kopieren, dann
`cd /opt/kumo-royale && sudo -u kumo npm ci && sudo -u kumo npm run build && sudo systemctl restart kumo-royale`.

---

## 8. Verifikation und Fehlerbehebung

### Verifikationsschritte

```bash
node -v                       # ≥ v22.12.0
npm ci && npm run build       # Build ohne Fehler → dist/index.html existiert
npm test                      # 50 Tests grün, u. a. komplette KI-Partie mit genau einem Sieger
npm start                     # Log: "Kumo Royale läuft auf http://0.0.0.0:3000" und "[DB] SQLite-Datenbank geöffnet"
curl -s localhost:3000/api/health
npm run smoke                 # im zweiten Terminal: alle Punkte mit ✔
SMOKE_URL=https://spiel.example.de npm run smoke   # dasselbe über Nginx/Internet (vom eigenen Rechner aus)
```

Im Browser:

1. `http://<server>:3000` öffnen. Unten rechts im Menü steht „Mit Server verbunden ✓“.
2. **Einzelspieler:** Figur wählen, „Einzelspieler“ klicken, ins Bild klicken (Pointer Lock), abspringen, Waffe einsammeln, kämpfen. Nach Partieende erscheint die Ergebnistabelle, und die Rangliste im Menü zeigt den Eintrag.
3. **Mehrspieler:** zweites Fenster/Gerät, beide „Mehrspieler“ mit gleichem Raumcode. Beide sehen sich in der Lobby, der Host startet, beide landen in derselben Arena und sehen sich gegenseitig (Namensschild ohne „· KI“).
4. `sqlite3 data/kumo-royale.db 'SELECT id, mode, winner_name, humans FROM matches;'` zeigt die gespeicherten Partien.

### Typische Probleme

| Problem | Ursache und Lösung |
|---|---|
| `Node.js … ist zu alt` oder Syntaxfehler beim Start, `npm ci` meldet `EBADENGINE` | Node 22 LTS (≥ 22.12) installieren (Abschnitt 4), danach `node -v` prüfen. Alte Version entfernen: `sudo apt-get remove nodejs` und NodeSource-Schritt wiederholen. |
| `better-sqlite3`: `gyp ERR!`, `prebuild-install warn`, `make: not found` | Kein fertiges Binary verfügbar → wird kompiliert. `sudo apt-get install -y build-essential python3` und `npm rebuild better-sqlite3` (oder `rm -rf node_modules && npm ci`). |
| Log `[DB] better-sqlite3 konnte nicht geladen werden … NODE_MODULE_VERSION` | Modul mit anderer Node-Version gebaut (z. B. Node nach `npm ci` gewechselt): `npm rebuild better-sqlite3`. Das Spiel läuft bis dahin ohne Statistiken weiter. |
| `Port 3000 ist bereits belegt` | Anderen Port nutzen (`PORT=3001 npm start`) oder den Prozess finden: `sudo ss -ltnp \| grep :3000`, ggf. läuft schon der systemd-Dienst (`sudo systemctl stop kumo-royale`). |
| Seite zeigt „Das Frontend wurde noch nicht gebaut“ | `npm run build` im Projektordner ausführen und Server neu starten. |
| Menü zeigt „Server nicht erreichbar“ / „Verbindung getrennt“, Spiel startet nicht | Socket.IO-Verbindung scheitert. Direkt: Port in Firewall/Cloud-Firewall offen? Hinter Nginx: `Upgrade`/`Connection`-Header gesetzt (Abschnitt 6) und `proxy_http_version 1.1`? Browser-Entwicklertools → Netzwerk → `socket.io/?EIO=4&transport=websocket` muss Status **101** haben. Bei weiteren Proxys/CDNs WebSockets dort aktivieren. Socket.IO weicht notfalls auf HTTP-Polling aus, das ist aber träger. |
| Andere Geräte erreichen den Server nicht | `HOST=0.0.0.0` gesetzt? (`sudo ss -ltnp \| grep 3000` muss `0.0.0.0:3000` zeigen, nicht `127.0.0.1:3000`, außer bei Nginx-Betrieb.) `sudo ufw status`, Cloud-Firewall, Router-Portweiterleitung prüfen. Mit `curl http://<server-ip>:3000/api/health` von einem anderen Rechner testen. Die richtige Adresse ist die des Servers, nicht `localhost`. |
| Nginx: `502 Bad Gateway` | Node-Dienst läuft nicht oder auf anderem Port: `systemctl status kumo-royale`, Port in `upstream` prüfen. |
| Nginx: `[emerg] … [::]:80 failed (97: Address family not supported)` | Server ohne IPv6: Zeile `listen [::]:80;` weglassen (ist in der mitgelieferten Datei bereits auskommentiert). |
| Maus steuert die Kamera nicht | Ins Spielbild klicken (Pointer Lock). Nach `Esc` verlangen Browser ca. 1 s Pause, bevor erneut gesperrt werden kann. |
| Niedrige Bildrate, träge Darstellung | Im Hauptmenü unter „Einstellungen“ → „Grafik“ auf **Mittel** oder **Niedrig** stellen. **Niedrig** spart am meisten: kein Gras, kein Bloom, keine Schatten, gröberes Gelände, kürzere Sichtweite für Vegetation und Beute und frühere Detailstufen bei Figuren (im Gleitflug etwa halb so viele Draw-Calls und Dreiecke wie zuvor). Hardwarebeschleunigung im Browser aktivieren. |
| Ruckeln/Zurücksetzen der eigenen Figur | Hohe Latenz oder Paketverlust. Der Server ist maßgeblich und korrigiert die Vorhersage; eine kabelgebundene Verbindung bzw. ein näher gelegener Server hilft. |
| `Von deiner Adresse laufen schon zu viele Partien` | Mehr als `MAX_ROOMS_PER_IP` eigene Partien gleichzeitig (z. B. viele Einzelspieler-Tabs). Eine beenden oder den Wert erhöhen. Hinter Nginx `TRUST_PROXY=1` nicht vergessen. |
| `Der Name „…“ gehört bereits jemand anderem` | Der Name wurde auf einem anderen Gerät/Browser zuerst gewertet. Anderen Namen wählen. Admin-Freigabe: `sqlite3 data/kumo-royale.db "DELETE FROM name_owners WHERE name='Name';"` |
| Spiel verbindet nicht, Server-Log/Browser zeigt `403` bei `socket.io` | Die Seite wird über eine andere Adresse geladen als die, die beim Server ankommt (z. B. eigener Proxy ohne `proxy_set_header Host $host;`). Header setzen oder die Adresse in `ALLOWED_ORIGINS` eintragen. |
| `Zu viele Verbindungen von deiner Adresse` | Viele Tabs/Geräte hinter einer IP (z. B. LAN-Party hinter NAT): `MAX_CONNECTIONS_PER_IP` erhöhen. Hinter Nginx `TRUST_PROXY=1` setzen, sonst teilen sich alle die Proxy-IP. |
| systemd: Dienst startet nicht, `status=226/NAMESPACE` | Ordner aus `ReadWritePaths` fehlt: `sudo mkdir -p /opt/kumo-royale/data && sudo chown kumo:kumo /opt/kumo-royale/data`. |

---

## Spielsteuerung

| Taste | Aktion |
|---|---|
| `W` `A` `S` `D` | Bewegen (beim Absprung: lenken bzw. gleiten) |
| Maus | Kamera/Zielen (nach Klick ins Bild, Pointer Lock) |
| `Shift` | Sprinten (beim Absprung: Sturzflug bzw. schneller sinken) |
| `Leertaste` | Springen (Kisten und Mauern sind überspringbar); auf dem Drachen: abspringen; im freien Fall: Fallschirm öffnen |
| `C` | Ducken (gedrückt halten); im Sprint: Slide |
| Linksklick | Angreifen/Schießen (gedrückt halten = Dauerfeuer im Takt der Waffe) |
| `1` `2` `3` / Mausrad | Waffe wählen (1 = Energieklinge) |
| `E` | Waffe aufnehmen bzw. gegen die aktuelle tauschen (in freie Slots automatisch) |
| `F` | In Auto/Motorrad ein- und aussteigen; am Steuer: `W` Gas, `S` Bremse/rückwärts, `A` `D` lenken, `Leertaste` Handbremse |
| `G` / `H` | Sprenggranate / Rauchgranate: gedrückt halten zeigt die Flugbahn, Loslassen wirft |
| `Tab` | Teilnehmerübersicht |
| `M` | Große Karte auf- und zuklappen (die Figur hält sie in den Händen; Klick oder Zielen klappt sie zu) |
| Mittlere Maustaste / `Q` | Markieren (Ping): Gegner, Beute, Fahrzeug oder Ort unter dem Fadenkreuz |
| `Enter` | Chat (Duo/Squad: Team, Solo: alle); `Enter` sendet, `Esc` bricht ab |
| `Esc` | Maus freigeben (Menü zum Verlassen der Partie) |

Munition, Medikits (+40 LP), Schilde (+50) und Granaten (höchstens 4 Spreng-, 3 Rauchgranaten) werden beim Darüberlaufen automatisch aufgenommen. Außerhalb des lila Zonenrings verliert man Lebenspunkte; der gestrichelte weiße Kreis auf der Minikarte zeigt die nächste Zone.
