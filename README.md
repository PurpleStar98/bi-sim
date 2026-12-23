# BI-SIM – Bielefeld Orientation Simulator

**Version 0.9.0** – **Nordpfeil** mit roter Spitze, **einklappbare Aufgaben-, Hinweis- und Lösungstexte** in allen Übungen (mehr Karte), **Lagehinweise zu unbekannten Straßen** auf Abruf (Nachbarstraßen, Kreuzungen, Verlauf, Anfang und Ende – ausschließlich aus den Kartendaten berechnet), **feste Himmelsrichtungsplätze** an jeder Kreuzung (Norden oben, Osten rechts …), sichtbarer Startort in der Navigation, Kreuzungsvorausschau ohne doppelte Aufgaben (Details: [docs/ENTWICKLUNG-v0.9.md](docs/ENTWICKLUNG-v0.9.md)). Version 0.8.1 – Navigationssimulation mit **Luftbild** und **freier Richtungswahl**: links, rechts, geradeaus und Wenden sind überall wählbar, wo die Straße es hergibt – auch gegen Einbahnstraßen oder Abbiegeverbote der Kartendaten (mit ⚠ markiert, wird vermerkt, zählt nicht als Fehler; Details: [docs/ENTWICKLUNG-v0.8.md](docs/ENTWICKLUNG-v0.8.md), Abschnitt 3a). Version 0.8.0 – neue **Navigationssimulation** (Zielstraße ansteuern: an jeder Kreuzung die Richtung wählen, „Sonstiges“ mit *geradeaus bis …*, *über n Kreuzungen*, *Wenden*, *Rückgängig*, Tipps; Bewertung gegen die kürzeste erlaubte Fahrstrecke), **Streckenverfolgung mit Kreuzungen und Einmündungen statt Metern** („Nimm die dritte Straße rechts …“), **Vollbild-Knopf** statt Drehtasten, **Gesten wie in Karten-Apps** (Doppeltipp zoomt statt zu antworten, doppeltippen-halten-ziehen: hoch = vergrößern), **automatisches Weiter** nach der Rückmeldung, **robuste Wiederherstellung** (beschädigte Zwischenstände werden verworfen, Antworten erst vorgemerkt, dann gespeichert), **Trainingsserie als Flamme**, Hinweis „Sicherungsdatei verknüpfen“, **Tipp lange drücken = unbekannt** (kommt später wieder, eigene Statistik), Bedienhinweise ausblendbar, **Straße des Tages mit Namensgeber-Biografie** (belegt/unsicher gekennzeichnet, Quellen). Details: [docs/ENTWICKLUNG-v0.8.md](docs/ENTWICKLUNG-v0.8.md). Version 0.7.0 – Zuverlässigkeit: **jedes Training ist fortsetzbar** (Quiz, Kreuzungen & Netz, Nachbarstraßen, Simulation, Routen, Fokus- und Tagestraining – nach Neuladen, geschlossenem Tab oder Menüwechsel an derselben Stelle), **keine automatische Neuladung mehr bei App-Updates** (Hinweis „Neue Version verfügbar“), Antworten werden **sofort ausgewertet und im Hintergrund atomar gespeichert** (keine hängenden Aufgaben, keine Doppelwertung, Ausgangskorb bei Speicherproblemen), **Kreuzungstraining startet robust**, **vorhandene Sicherungsdatei verknüpfen** (alte Formate werden übernommen, danach automatisch aktualisiert), Zusammenführen ohne Überschreiben neuerer Daten, Fehlerprotokoll. Details: [docs/ENTWICKLUNG-v0.7.md](docs/ENTWICKLUNG-v0.7.md). Version 0.6.0: **Tagestraining geht nicht mehr verloren** (bleibt beim Wechsel in andere Menüpunkte erhalten, wird laufend gespeichert und nach Neuladen/geschlossenem Tab genau an derselben Stelle fortgesetzt – ohne doppelte Lernereignisse), **alle Antwortmöglichkeiten immer vollständig sichtbar** (auch auf kleinen Handys und im Querformat), **Luftbild mit eingezeichnetem Straßennetz**, neuer Modus **Nachbarstraßen** (eng beieinanderliegende, leicht verwechselbare Straßen gezielt unterscheiden). Details: [docs/ENTWICKLUNG-v0.6.md](docs/ENTWICKLUNG-v0.6.md). Version 0.5.0: **automatische Datensicherung** (nach jeder Änderung auf dem Gerät und – einmal eingerichtet – in eine selbst gewählte, immer überschriebene Datei; Prüfsumme, Schutz vor Abbruch und vor versehentlichem Überschreiben, Wiederherstellung mit Vergleich und Verlustwarnung), **Antworten verdecken die Karte nicht mehr** (Antwortbereich unter bzw. neben der Karte, maximierte Karte mit einklappbarer Antwortleiste), **Lernprognose** für das Trainingsgebiet, **Trainingsgebiet gilt konsequent** für alle Aufgaben, Antwortoptionen, Statistiken und die Startseite, aufgeräumte Startseite und Trainingsübersicht. Details: [docs/ENTWICKLUNG-v0.5.md](docs/ENTWICKLUNG-v0.5.md). Version 0.4.0: Himmelsrichtung korrekt aus der berechneten Blickrichtung der Fotos (Panoramen und ungeprüfte Kompasswerte ausgeschlossen), Korrektur falsch zugeordneter Straßenfotos mit nachvollziehbarer Neubewertung, gestufte Tipps mit Gewichtung, „Weiß nicht“ differenziert, Straße des Tages, Orientierung auf der Karte als Einzelaufgaben, Startstraße je Startpunkt für „Route im Kopf“, Kartenvergleich bei falsch eingegebenen Straßennamen, Kartenmaximierung, Zurückblättern in Aufgabenserien (optional Auswertung am Ende). Details: [docs/ENTWICKLUNG-v0.4.md](docs/ENTWICKLUNG-v0.4.md). Version 0.3.2: Rückgängig mit kurzer Bedenkzeit statt Doppelbestätigung, Beschriftung sicher bekannter Straßen, Luftbild überall wählbar, Zeichnen mit einem Finger (zwei Finger bewegen die Karte) und Live-Erkennung, Zwischenpunkte ohne Lösungsvorschau, markierte Schnittpunkte, gleichnamige Straßen auffindbar, Ortskenntnis-Karte auf der Startseite, Fotos passend zur Fahrtrichtung. Version 0.3.1: eigene Startpunkte. Version 0.3: Ortskenntnis-Karte (Heatmap) mit Kompetenzen, adaptives Tagestraining mit Begründungen, Fokus-Training, 7 Simulationsstufen (inkl. Streckenverfolgung und Route im Kopf), neue Aufgaben zum Netzverständnis, Routenvergleich, Kompetenzprofil. Details: [docs/ENTWICKLUNG-v0.3.md](docs/ENTWICKLUNG-v0.3.md).

BI-SIM ist ein persönliches Trainingsprogramm, mit dem du Bielefeld so kennenlernst, dass du Straßen, Kreuzungen, Stadtbezirke und Routen zunehmend ohne Navigation einordnen kannst. Es läuft als **Web-App im Browser** und lässt sich auf Android wie eine normale App installieren (Progressive Web App, „PWA“). Es gibt **kein Konto, keinen Server und keine Kosten**.

> Kurzanleitung für die Bedienung: [docs/BEDIENUNGSANLEITUNG.md](docs/BEDIENUNGSANLEITUNG.md)

---

## Was kann BI-SIM? (Stand v0.9)

| Bereich | Was du tust | Status |
|---|---|---|
| **Ortskenntnis-Karte** | Heatmap des Straßennetzes nach deinem echten Lernstand (grau = untrainiert, rot → grün), 6 Ansichten (Gesamt, Erkennung, Kreuzungen, räumliche Orientierung, Routen, Simulation), Filter, Statistik, Bezirksübersicht, Straßendetails mit Wissenslücken, Training direkt aus der Karte | fertig |
| **Tagestraining** | Adaptiv: fällige Wiederholungen, Schwächen (mit passender Übungsform je Fehlerart), neue Straßen, Zusammenhänge, Simulation/Route – mit geografischem Schwerpunkt und Begründung je Schritt. Fortsetzbar: versehentliche Navigation, Neuladen oder geschlossener Tab kosten keinen Fortschritt | fertig |
| **Nachbarstraßen** | Kleiner Bereich mit dicht beieinanderliegenden, leicht verwechselbaren Straßen (automatisch nach Lernbedarf oder per Karte gewählt, Nähe einstellbar): erst jede Straße finden, dann markierte Straßen unter ihren Nachbarn erkennen | fertig |
| **Straßenquiz** | Straßenname wird genannt → du tippst auf der **unbeschrifteten** Karte, wo sie liegt. Bewertet wird die Entfernung zur echten Straßengeometrie (alle Abschnitte, nicht nur ein Mittelpunkt) | fertig |
| **Routenplanung** | Start und Ziel vorgegeben → Route **mit dem Finger zeichnen**, **Straßenabschnitte antippen** oder **Zwischenpunkte setzen**. Bewertung gegen das echte Straßennetz inkl. Einbahnstraßen, mit mehreren plausiblen Vergleichsrouten | fertig |
| **Orientierungssimulation** | Unbekannter Startpunkt im **Luftbild** (oder Straßenfoto), **in Fahrtrichtung gedreht**, mit Hinweis zur Fahrtrichtung (z. B. „FR Nordosten · stadteinwärts“): Straße erkennen → nächste Querstraße → Lage in der Stadt tippen → **Ziel wird nur genannt und muss erst gefunden werden** → Route zeichnen (beginnt in Fahrtrichtung, kein Wenden) | fertig |
| **Navigationssimulation** | Start im Trainingsgebiet, Ziel ist nur ein Straßenname: an jeder Entscheidungsstelle Richtung wählen (Richtungsfeld mit festen Plätzen: Norden oben, Osten rechts, Süden unten, Westen links; fehlende Richtungen grau; auch laut Karte verbotene Richtungen, mit ⚠ markiert), Wenden jederzeit, Luftbild oder Karte, „Sonstiges“: geradeaus bis Straße X, über n Kreuzungen, zurück zur vorherigen Straße, Tipps, Rückgängig, Aufgeben. Bewertung gegen die kürzeste erlaubte Strecke (Einbahnstraßen, Abbiegeverbote), Effizienz, richtige/falsche Entscheidungen, übergangene Kartenregeln, Gesamtstatistik | fertig |
| **Lagehinweise** | Straße unbekannt? In Navigation, Routenplanung und „Route im Kopf“ zeigt „Hinweise zur Lage“ einen Hinweis nach dem anderen: Bezirk, Art und Verlauf der Straße, zwischen welchen Hauptstraßen, Nachbarstraßen, Kreuzungen und Einmündungen, Anfang und Ende, bekannte Orte in der Nähe. Alles aus dem Straßennetz berechnet; je Hinweis −3 % | fertig |
| **Startpunkte** | Eigenen Ausgangsort festlegen (Karte antippen oder GPS-Standort) – Routen, „Route im Kopf“, Streckenverfolgung und auf Wunsch die Routen im Tagestraining beginnen dort. Nur lokal gespeichert | fertig |
| **Trainingsgebiete** | Stadtbezirke frei kombinieren und/oder einen **eigenen Umriss mit dem Finger ziehen** (z. B. dein Alltagsgebiet). Gilt verbindlich für alle Trainingsarten, Antwortoptionen, Tipps, Wiederholungen, Statistiken, Straße des Tages und Prognose | fertig |
| **Lernprognose** | Wann sind alle Straßen des Gebiets gefestigt? Aus dem Netto-Lerntempo der letzten 14 Tage (Spanne 7/28 Tage), ehrlich „noch keine Prognose“ bei zu wenig Daten | fertig |
| **Kreuzungstraining** | 8 Aufgabentypen, u. a. **Kreuzung im Luftbild benennen** (eine markierte oder alle Straßen eintippen, mit Vorschlägen und Tippfehler-Toleranz), Welche Straßen treffen sich hier? Wo kreuzen sich A und B? Welche Straße kreuzt X? Verlaufsrichtung, Lage zueinander (nördlich/südlich …), parallele Straße, Verbindung zwischen Stadtbezirken | fertig |
| **Stadtbezirke** | Alle 10 Bezirke mit Straßenliste, Lernstand je Straße, Karte, Favoriten, Training direkt im Bezirk | fertig |
| **Fortschritt** | Kenntnis je Bereich, Verlauf, Trefferquoten, Reaktionszeiten, Fehlerentwicklung, Fehlermuster, schwächste Straßen/Bezirke | fertig |
| **Karte & Gesten** | Vollbild-Knopf (Android: echtes Vollbild), Doppeltipp = vergrößern (keine Antwort), Zwei-Finger-Tipp = verkleinern, doppeltippen-halten-ziehen (hoch = vergrößern, umkehrbar), drehen mit zwei Fingern; Kompass stellt Norden wieder her | fertig |
| **Trainingsserie** | Flamme auf der Startseite: Tage in Folge mit mind. 5 Antworten (Routen/Simulation dreifach), Rekord | fertig |
| **Offline** | App und Bielefeld-Daten werden auf dem Gerät gespeichert. Mit „Offline-Karte“ funktioniert alles ohne Internet | fertig |
| **Datensicherung** | Automatisch nach jeder Änderung: auf dem Gerät und in eine selbst gewählte Datei (wird immer überschrieben), Statusanzeige auf der Startseite, Wiederherstellung mit Vergleich, manueller Export/Teilen | fertig |

**Bewusst nicht enthalten:** Adressen/Hausnummern (Start und Ziel sind Kreuzungen oder Straßenpunkte), Google Street View (siehe unten), kleinere Stadtteile (in OSM für Bielefeld nicht flächendeckend erfasst – stattdessen eigene Trainingsgebiete).

---

## 1. Starten (am PC)

Voraussetzung: **Node.js 20 oder neuer** (kostenlos von https://nodejs.org, „LTS“-Version installieren).

Im Projektordner ein Terminal öffnen (Windows: im Ordner mit gedrückter Umschalttaste rechtsklicken → „In Terminal öffnen“) und eingeben:

```bash
npm install
```

```bash
npm run dev
```

Dann im Browser **http://localhost:5173** öffnen. Beenden mit `Strg + C` im Terminal.

Die fertigen Bielefeld-Daten liegen bereits im Projekt (`public/data/`). Du musst nichts herunterladen, um loszulegen.

## 2. Auf dem Android-Smartphone installieren

Eine PWA muss über **https** erreichbar sein, damit Android sie installieren kann. Der einfachste kostenlose Weg ist **GitHub Pages**:

1. Projekt in ein eigenes GitHub-Repository hochladen (kostenloses Konto genügt).
2. Im Repository: **Settings → Pages → Build and deployment → Source: „GitHub Actions“** wählen.
3. Der mitgelieferte Workflow (`.github/workflows/deploy.yml`) baut die App bei jedem Push automatisch und veröffentlicht sie unter `https://<dein-name>.github.io/<repo-name>/`.
4. Diese Adresse in **Chrome auf dem Smartphone** öffnen → Menü (⋮) → **„App installieren“** bzw. „Zum Startbildschirm hinzufügen“.

Danach startet BI-SIM wie eine App, im Vollbild und auch offline. Updates kommen automatisch beim nächsten Start mit Internet.

**Datenschutz:** Öffentlich sind nur Programmcode und OSM-Kartendaten. Lernstand, Trainingsgebiete, Startpunkte und Einstellungen bleiben ausschließlich auf deinem Gerät. Für maximale Zurückhaltung: Einstellungen → „Offline-Karte“, Luftbild aus, Fotoquelle „Keine“ – dann lädt die App nach dem ersten Start nichts mehr von Kartendiensten.

*Alternativ im Heimnetz testen:* `npm run dev` zeigt auch eine „Network“-Adresse (z. B. `http://192.168.x.x:5173`). Die App läuft dort im Handy-Browser, ist aber ohne https **nicht installierbar** und nicht offline-fähig.

## 3. Kartendaten

* **Quelle:** OpenStreetMap (© OpenStreetMap-Mitwirkende, Lizenz **ODbL**). Die Quellenangabe wird in der App auf jeder Karte und unter „Hilfe & Daten“ angezeigt.
* **Extrakt:** BBBike-Stadtextrakt Bielefeld (`download.bbbike.org`), wöchentlich aus OSM erzeugt. Ein fertiger Extrakt ist robuster als viele Einzelabfragen an die Overpass-API.
* **Aufbereitung** (`scripts/build-data.mjs`):
  * Straßen (Kfz-Straßen, Wohnstraßen, Fußgängerzonen, benannte Zufahrten) innerhalb der Stadtgrenze, plus direkt anschließende Stücke im Umland (für Routing an der Grenze).
  * Zerlegung in **Straßenabschnitte** zwischen Kreuzungen → Straßengraph für Routing und Map-Matching (Einbahnstraßen, Kreisverkehre, Tempolimits, Kfz-Freigabe).
  * **Lernobjekt „Straße“** = alle Abschnitte gleichen Namens, die zusammenhängen (oder näher als 150 m liegen). **Gleichnamige Straßen an verschiedenen Orten bleiben getrennte Lernobjekte** und werden mit Bezirk angezeigt (z. B. „Bielefelder Straße (Dornberg)“).
  * **Stadtbezirk** je Straße nach Längenanteil (Grenzen aus OSM, admin_level 9). Straßen über Bezirksgrenzen erhalten mehrere Anteile.
  * **Kreuzungen** = Knoten, an denen ≥ 2 verschiedene benannte Straßen zusammentreffen.
  * **Prüfbericht** (`public/data/meta.json`): ungültige Geometrien, unbenannte Wege, doppelte Namen, Netz-Zusammenhang, Warnungen.
* **Aktueller Datensatz:** 2.566 Straßen, 14.920 Abschnitte, 3.973 Kreuzungen, 298 Abbiegeverbote, 10 Stadtbezirke (OSM-Stand 20.11.2026).

### Daten aktualisieren

```bash
npm run data:update
```

Das lädt den aktuellen Extrakt (~175 MB) nach `data/raw/` und erzeugt `public/data/` neu (dauert ca. 1 Minute). Danach `npm run build` bzw. Änderungen hochladen.

`npm run data:landmarks` erneuert die bekannten Orientierungspunkte für die Lagehinweise (`public/data/landmarks.json`) aus demselben Extrakt.

Alternativ: Eine eigene OSM-Datei (`.osm`/`.osm.gz`) oder einen **Overpass-Turbo-GeoJSON-Export** angeben:

```bash
node scripts/build-data.mjs --input data/raw/mein-export.geojson
```

(GeoJSON-Exporte enthalten meist nur einen Ausschnitt und keine Bezirksgrenzen – dann gibt es kein Bezirkstraining.)

Nach einem Daten-Update bleiben Lernstände erhalten, solange Straßenname und ungefähre Lage gleich bleiben (die ID einer Straße ist „Name@Koordinate“).

## 3a. Kenntnisbewertung (Ortskenntnis-Karte)

* Grundlage sind **alle gespeicherten Antworten**; die Kenntnis wird daraus berechnet (keine zusätzliche Speicherung).
* Schätzwert = gewichteter Mittelwert mit vorsichtiger Annahme (35 %, Gewicht 1,5), ältere Antworten zählen weniger (Halbwertszeit 60 Tage). **Ein einzelner Treffer ergibt höchstens „Mittel“.**
* „Gefestigt“ (grün) nur mit mind. 3 Antworten, richtigen Antworten an mind. 2 Tagen, stabilen Ergebnissen, richtiger letzter Antwort und Übung in den letzten 90 Tagen.
* Gesamtkenntnis grün erst mit Belegen aus **mind. zwei Kompetenzen** – ein gutes Straßenquiz allein ist keine umfassende Ortskenntnis.
* Grau = keine Daten (nicht „schlecht“), gestrichelt = nur 1–2 Antworten.
* Ausführlich: [docs/ENTWICKLUNG-v0.3.md](docs/ENTWICKLUNG-v0.3.md).

## 4. Wie die Trainingsmodi bewerten

* **Straßenquiz:** Entfernung vom Tipp zur nächstgelegenen Stelle der Straße. Treffer-Toleranz ≈ Fingerbreite beim aktuellen Zoom (25–80 m). Danach weich abnehmend: 300 m ≈ 50 %, 800 m ≈ 15 %. Wer eine gleichnamige Straße woanders trifft, erhält 50 % und den Hinweis.
* **Route:** Zeichnungen werden per **Map-Matching** (Hidden-Markov-Modell nach Newson & Krumm, Viterbi-Algorithmus) auf reale Straßenabschnitte übertragen – nie als Luftlinie. Verglichen wird mit der schnellsten, der kürzesten und weiteren plausiblen Routen (Alternativen über Strafkosten-Verfahren). Bewertet werden: Start/Ziel erreicht, zusammenhängend, Umwegfaktor, Fahrten gegen Einbahnstraßen, für Kfz gesperrte Wege. Wenn > 25 % der Zeichnung neben Straßen liegen, gibt es **bewusst keine Bewertung**.
* **Routing-Entscheidung:** OSRM, GraphHopper und Valhalla wurden geprüft. Für einen persönlichen MVP bräuchten sie einen eigenen Server oder kostenpflichtige APIs (die öffentlichen Demo-Server sind nicht für Apps freigegeben). Bielefelds Netz ist mit ~15.000 Abschnitten klein genug, dass Routing, Alternativrouten und Map-Matching **direkt im Browser** laufen – schnell, offline, kostenlos.
* **Fahrbarkeit:** Das Pkw-Routing ist abbiegegenau: Einbahnstraßen, die in OSM erfassten **Abbiegeverbote** (298 Regeln mit Knoten als Bezugspunkt; Regeln über ganze Wegstücke werden übersprungen), **kein Wenden** außer in Sackgassen, Zeitzuschlag fürs Abbiegen (links mehr als rechts). In der Simulation beginnt die Route in der aktuellen Fahrtrichtung. Eigene Routen werden auf dieselben Punkte geprüft („Abbiegeverbot missachtet“, „Wenden auf …“). Fahrzeiten bleiben Schätzungen.
* **Himmelsrichtung (Simulation):** Referenz ist die **berechnete Blickrichtung** des Fotos (Mapillary `computed_compass_angle` bzw. Panoramax `view:azimuth`); reine Gerätekompass-Werte (oft 0°) und 360°-Panoramen werden nie verwendet. Ohne Foto ist die simulierte Fahrtrichtung (Pfeil) die Referenz. Acht Sektoren zu 45°, richtiger Sektor 100 %, Nachbarsektor 50 %; liegt die wahre Richtung ≤ 7,5° an einer Sektorgrenze, zählen beide Nachbarn als richtig. Aufgabe, Pfeil, FR-Hinweis und Rückmeldung nutzen denselben Wert.
* **Tipps:** gestuft und je Aufgabentyp automatisch aus den Geodaten erzeugt (Bezirk/Lage → Zusammenhang im Netz → Eingrenzung auf der Karte → Namensfragmente bzw. Antworten ausblenden). Jeder Tipp kostet 10–25 %, zusammen höchstens 50 %. Mit Tipp gelöste Antworten zählen nicht als „richtig an einem Tag“; war die letzte Antwort nur mit Tipp richtig, ist die Stufe höchstens „mittel“.
* **Bildkorrekturen:** Ein falsch zugeordnetes Foto kann korrigiert werden (Ort, Straße, Blickrichtung, „nicht mehr verwenden“). Betroffene Lernereignisse werden nach festen Regeln neu bewertet (Ursprungsstand bleibt in `detail.corrBase` erhalten, Korrekturen sind rücknehmbar), der Lernstand der betroffenen Objekte wird vollständig aus den Antworten neu berechnet – ohne doppelte Lernereignisse.
* **Wiederholungssystem:** SM-2-ähnlich (wie Anki). Ausführlich erklärt in der App unter „Fortschritt“. Kurz: Genauigkeit → Note 0–5 (langsam = eine Note schlechter) → bei Fehlern Wiederholung nach 10 Minuten, sonst 1 Tag → 3 Tage → × Leichtigkeitsfaktor. Gespeichert werden Versuche, richtig/falsch, Reaktionszeit, Genauigkeit, Schwierigkeit, Fehlermuster, nächste Wiederholung, Status (Neu/Lernend/Gefestigt/Sicher).

## 5. Datenspeicherung, Datensicherung

* Alles liegt **nur im Browser deines Geräts** (IndexedDB): Lernstand, jede Antwort, Trainingseinheiten, Einstellungen, Favoriten, Simulationshistorie, Startpunkte, Trainingsgebiete, Bildkorrekturen.
* **Automatische Sicherung** (wenige Sekunden nach jeder Änderung, spätestens nach 60 s, sofort beim Verlassen der App):
  1. *Gerätesicherung* im privaten Dateisystem der App (Origin Private File System) – aktuelle und vorherige Version. Schützt vor Fehlbedienung, nicht vor dem Löschen der Website-Daten.
  2. *Sicherungsdatei* außerhalb des Browsers (File System Access API, Chrome/Edge am PC/Tablet): einmal „Sicherungsdatei wählen“, danach wird **dieselbe Datei** überschrieben. Braucht der Browser nach einem Neustart erneut die Freigabe, zeigt die Startseite „Fortsetzen“ (ein Tipp).
  3. *Manuell*: Herunterladen bzw. Teilen (Android: dort gibt es kein dauerhaftes Überschreiben einer Datei).
* Schreiben ist atomar (vollständige neue Datei, dann Austausch), jede Sicherung trägt Format-/Schemaversion, Anzahl und SHA-256-Prüfsumme. Schrumpft der Bestand plötzlich stark, wird nicht überschrieben (Freigabe nötig).
* **Vorhandene Sicherungsdatei verknüpfen** (Chrome/Edge mit Datei-Zugriff): die bisherige, z. B. manuell gespeicherte Datei auswählen – was nur in der Datei steht, wird übernommen (alle Formate seit v0.3), eine Kopie des alten Inhalts bleibt auf dem Gerät, danach wird dieselbe Datei automatisch aktuell gehalten.
* **Maßgeblich** ist immer der Lernstand in IndexedDB. Zwischenstände laufender Trainings (`run:*`, gerätebezogen, zusätzlich synchron gespiegelt) dienen nur dem Fortsetzen; Gerätesicherung und Sicherungsdatei sind Kopien.
* **Wiederherstellen**: Einstellungen → Datensicherung → „Wiederherstellen …“ (Vergleich, Zusammenführen oder Ersetzen mit Verlustwarnung; vorher automatische Rückfallkopie). Ausführlich: [Bedienungsanleitung](docs/BEDIENUNGSANLEITUNG.md#datensicherung).
* Beim Start bittet die App den Browser um dauerhafte Speicherung (Schutz vor automatischem Löschen bei Speichermangel).

## 6. Externe Dienste, Kosten, Datenschutz

| Dienst | Wofür | Kosten | Schlüssel nötig? | Was wird übertragen |
|---|---|---|---|---|
| **OpenFreeMap** (`tiles.openfreemap.org`) | Hintergrundkarte (Gebäude, Wald, Gewässer) – alle Beschriftungen werden entfernt | kostenlos | nein | angesehene Kartenausschnitte, IP-Adresse |
| **Geobasis NRW** (`www.wmts.nrw.de`) | Luftbilder (Digitale Orthophotos, Lizenz „Datenlizenz Deutschland – Zero“) | kostenlos | nein | angesehene Bildausschnitte, IP-Adresse |
| **Panoramax** (`api.panoramax.xyz`) | freie Straßenfotos ohne Anmeldung (CC BY-SA), in Bielefeld bisher wenige | kostenlos | nein | Suchgebiet/Startort |
| **Mapillary** (`graph.mapillary.com`) | Straßenbilder in der Simulation (optional) | kostenlos | ja, eigener Client-Token | ungefährer Trainingsort, Token |
| **BBBike** (`download.bbbike.org`) | nur beim Daten-Update am PC | kostenlos | nein | – |
| **Wikidata** (`www.wikidata.org`), **Wikipedia** (`de.wikipedia.org`) | nur beim Daten-Update am PC (`npm run data:street-info`): Namensherkunft, Lebensdaten, Orte und Tätigkeit (optional Wikipedia-Kurzfassung) für „Straße des Tages“, wird mitgeliefert – die App fragt diese Dienste nicht ab (nur die Links „Wikidata“/„Wikipedia“ öffnen sie auf Wunsch) | kostenlos | nein | – |

Es entstehen **keine Kosten**. Es werden keine personenbezogenen oder internen Daten verwendet – nur öffentliche OpenStreetMap-Daten und deine eigenen Trainingsdaten.

### Bilder in Simulation und Kreuzungstraining

* **Luftbild (Standard, immer verfügbar):** amtliche Orthofotos des Landes NRW, sehr hoch aufgelöst (bis ca. 10 cm). Umschaltbar mit dem Knopf „Luftbild/Karte“ oben links auf der Karte.
* **Straßenfotos:** Einstellungen → „Fotoquelle“. *Automatisch* = Mapillary, wenn ein Token eingetragen ist, sonst Panoramax. Panoramax braucht keine Anmeldung, hat in Bielefeld aber bisher nur wenige Bilder (Stichprobe: an ca. 1 von 40 Straßen); die Simulation sucht dann gezielt Startorte, an denen ein Foto existiert. Mit Mapillary-Token gibt es deutlich mehr Fotos.

### Straßenansicht: warum Mapillary und nicht Google?

* **Google Street View** benötigt ein Google-Cloud-Konto **mit hinterlegter Zahlungsart** und API-Schlüssel; die Nutzungsbedingungen sind strenger. Deshalb nicht eingebunden. Die Schnittstelle (`src/streetview/provider.ts`) ist so gebaut, dass ein weiterer Anbieter ergänzt werden kann.
* **Mapillary** ist kostenlos, offiziell per API nutzbar, Bilder unter CC BY-SA. Abdeckung in Bielefeld: gut auf Hauptstraßen, lückenhaft in Wohngebieten. Ohne Bild an einem Ort sucht die App bis zu 6 Orte ab und fällt sonst auf den Kartenmodus zurück. Die **Blickrichtung** kommt aus den Bildmetadaten (`computed_compass_angle`); ohne Bild aus dem Straßenverlauf (wird angezeigt).
* **Token einrichten:** auf https://www.mapillary.com anmelden → Dashboard → „Developers“ → „Register application“ (Name beliebig, z. B. „BI-SIM“, Berechtigung „READ“) → den **Client Token** (beginnt mit `MLY|`) in BI-SIM unter Einstellungen → Straßenansicht einfügen → „Token testen“.

## 7. Einschränkungen

* Qualität und Aktualität entsprechen OpenStreetMap.
* Offline: Training, Routing und Offline-Karte funktionieren ohne Netz; die Online-Hintergrundkarte nur für bereits angesehene Ausschnitte (bis zu ~4.000 Kacheln werden zwischengespeichert); Straßenbilder brauchen Internet.
* Fahrzeiten: grobe Schätzung aus Tempolimits und Abbiegezuschlägen; keine Ampeln, kein Verkehr.
* „Sackgasse“ in der Straßenliste bedeutet: laut Daten ein Ende ohne Anschluss an eine andere befahrbare Straße.

## 8. Für Entwickler

```bash
npm run test       # Unit-Tests (Vitest): Routing, Map-Matching, Bewertung, Lernsystem, Aufgaben, Backup, Import
npm run test:e2e   # Browser-Tests (Playwright): Smartphone + Desktop
npm run lint
npm run build      # Produktionsversion in dist/
```

Für die Browser-Tests einmalig `npx playwright install chromium` ausführen.

Aufbau (`src/`):

| Ordner | Inhalt |
|---|---|
| `geo/` | Geometrie (Abstände, Projektion, Linien), Himmelsrichtungen (`heading.ts`) |
| `data/` | Laden/Dekodieren der Datendateien, räumlicher Index |
| `routing/` | Graph, Dijkstra, Alternativrouten, Map-Matching, Routenbewertung, Abschnittsauswahl |
| `learning/` | Wiederholungssystem, Quiz-Auswahl und -Bewertung, Speichern von Antworten, Tipps, Namenszuordnung, Bildkorrekturen, Straße des Tages |
| `tasks/` | Aufgabengeneratoren (Kreuzungen, Zusammenhänge, Routen, Simulationsstart), Kreuzungs-Anweisungen (`junctions.ts`), Navigationssimulation (`navsim.ts`) |
| `storage/` | IndexedDB, Backup/Import |
| `stats/` | Kennzahlen für Übersicht und Fortschritt |
| `streetview/` | austauschbare Straßenansicht-Anbieter (Mapillary) |
| `map/` | MapLibre-Karte, Stile, Rotation, Zeichenmodus |
| `modules/` | die Trainingsabläufe (Quiz, Route, Kreuzung, Simulation) |
| `pages/` | Seiten der App |

Technik: React 19, TypeScript, Vite, MapLibre GL JS (Vektorkarte mit nativer Rotation), IndexedDB (`idb`), vite-plugin-pwa (Workbox).

## Lizenz und Quellen

* Kartendaten © OpenStreetMap-Mitwirkende, verfügbar unter der Open Database License (ODbL) – https://www.openstreetmap.org/copyright
* Hintergrundkarte: OpenFreeMap / OpenMapTiles
* Straßenbilder (optional): Mapillary-Mitwirkende, CC BY-SA 4.0
* Orientierungspunkte für Lagehinweise (`public/data/landmarks.json`): OpenStreetMap (ODbL)
* Straße des Tages: Wikidata (CC0); optional Kurzfassungen aus der deutschen Wikipedia (CC BY-SA 4.0, mit Quellenangabe), sofern sie beim Datenaufbau abrufbar sind – im mitgelieferten Datenstand v0.8 nicht enthalten
