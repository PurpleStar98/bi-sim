# BI-SIM v0.5 – Analyse, Entscheidungen, Umsetzung

## 1. Analyse (Ausgangslage)

| Bereich | Befund im bestehenden Code |
|---|---|
| Gespeicherte Daten | IndexedDB `bi-sim` (Version 1) mit `items` (Wiederholungsplan je Lernobjekt), `attempts` (jede Antwort – Quelle aller Statistiken und des Kenntnismodells), `sessions`, `kv` (Einstellungen, Trainingsgebiete, Startpunkte, Favoriten, Bildkorrekturen, Straße des Tages …). |
| Sicherung | Nur manueller JSON-Export („Backup herunterladen“), Erinnerung nach 14 Tagen. Kein Schutz vor Datenverlust bei gelöschten Browserdaten, keine Prüfsumme, keine Versionierung über `version: 1` hinaus. |
| Gebietsfilter | Gebiet (`AreaFilter`, ≥ 25 % der Länge im Gebiet) wurde für die **gefragte** Straße genutzt, aber an vielen Stellen nicht für den Rest: falsche Antwortoptionen und Querstraßen aus der ganzen Stadt (Kreuzungsaufgaben, Simulation), Rückfall auf die ganze Stadt (Routen ab Startpunkt, „Route im Kopf“, Streckenverfolgung mit festem Start, Routenvergleich nach 8 Fehlversuchen, Tagesplan-Route), fällige Wiederholungen aus anderen Gebieten im Tagestraining, Fokus-Bezirk eines Umriss-Gebiets = ganzer Bezirk, Startseite/Fortschritt/Straße des Tages stadtweit. |
| Karte vs. Antworten | `.choices`, `.sheet`, `.action-bar` lagen auf dem Smartphone als `position: absolute`-Leiste **über** der unteren Kartenhälfte (bis 55 %); maximiert wurden sie ganz ausgeblendet. |
| Startseite / Übersicht | Viele gleichrangige Karten, Kennzahlen stadtweit, Trainingsübersicht als flache Liste. |

## 2. Entscheidungen

### Datensicherung

Geprüfte Möglichkeiten:

| Technik | Ergebnis |
|---|---|
| IndexedDB / LocalStorage | Primärspeicher, **keine** Sicherung (gleiches Schicksal beim Löschen der Website-Daten). |
| Origin Private File System (OPFS) | In allen aktuellen Browsern, ohne Nachfrage, atomares Schreiben (`createWritable` → `close`). Liegt aber ebenfalls im Browserspeicher → nur Schutz vor Fehlbedienung/Abbruch. |
| File System Access API (`showSaveFilePicker`) | Echte Datei außerhalb des Browsers, die immer wieder **überschrieben** werden kann. Nur Chromium am Desktop/Tablet. Dateiverweis lässt sich in IndexedDB speichern; nach einem Neustart verlangt der Browser i. d. R. eine Nutzergeste (`requestPermission`) – Chrome bietet „bei jedem Besuch erlauben“ an. Auf Android-Chrome nicht verfügbar. |
| Download / Web Share | Überall, aber jedes Mal eine neue Datei bzw. ein Teilen-Dialog → nur manuell sinnvoll. |

Umsetzung (dreistufig, `src/storage/backup.ts`):
1. **Gerätesicherung (OPFS)** automatisch, `bi-sim-sicherung.json` + `.prev.json`.
2. **Externe Sicherungsdatei** automatisch, sobald einmal gewählt und freigegeben; ohne Freigabe zeigt der Status „wartet auf Freigabe“ mit Ein-Tipp-„Fortsetzen“ (keine stillen Fehlschläge).
3. **Manuell** Herunterladen/Teilen (Android), Status erinnert nach 3 Tagen ohne Sicherung außerhalb des Browsers.

Auslöser: jede Schreiboperation meldet sich über `onDataWrite` (`db.ts`); Sicherung 6 s nach der letzten Änderung, spätestens nach 60 s, sofort bei `visibilitychange: hidden`/`pagehide`. Gerätespezifische Schlüssel (`backupHandle`, `backupState`, …) werden nie mitgesichert und beim Ersetzen nicht überschrieben.

Konsistenz und Wiederherstellbarkeit:
* Export liest alle Stores in **einer** Transaktion; Format `bi-sim-backup` Version 2, `schema` (Datenmodell), `app` (App-Version), `counts`, `checksum` (SHA-256 über die Nutzdaten). Version 1 wird migriert, neuere Versionen werden abgelehnt statt falsch gelesen.
* Schreiben atomar; bei Fehler bleibt die alte Datei. Vor dem Ersetzen der Gerätesicherung wird sie zur Vorversion.
* **Schrumpfschutz**: hat die letzte Sicherung ≥ 20 Antworten und der aktuelle Stand weniger als die Hälfte, wird nicht überschrieben (Status „angehalten“, bewusste Freigabe möglich).
* **Vorhandene Datei beim Verknüpfen:** Enthält die gewählte Datei bereits eine Sicherung mit Antworten, die im aktuellen Stand fehlen (neues Gerät, gelöschte Browserdaten), wird sie nicht überschrieben (`external.hold`), bis sie übernommen oder das Überschreiben ausdrücklich bestätigt wurde.
* Unveränderter Stand (gleiche Prüfsumme) wird nicht erneut geschrieben – die Vorgängerversion bleibt eine echte Vorversion. Beim App-Start findet ein Abgleich statt (verpasste Sicherung nachholen, stark geschrumpften Stand erkennen).
* „Alles löschen“ löst auch die Verknüpfung zur Sicherungsdatei – die Datei selbst bleibt unverändert.
* Vor „Ersetzen“ und „Alles löschen“ wird automatisch eine Rückfallkopie (`bi-sim-vor-wiederherstellung.json`) angelegt.
* Wiederherstellen: Vorschau mit Integritätsprüfung, Vergleich (Antworten, Lernobjekte, jüngste Antwort, nur hier/nur dort), Zusammenführen (Standard, Duplikate per Zeitstempel + Lernobjekt erkannt) oder Ersetzen mit Verlustanzeige und Pflichtbestätigung. Danach werden Bildkorrekturen erneut angewandt.

### Karte und Antwortbereich

* Kein Overlay mehr: Antwortbereich ist ein **eigener Bereich im Fluss** unter der Karte (Smartphone hochkant, max. ~45 % der Höhe, eigener Scrollbereich, Hauptknopf bleibt sichtbar) bzw. **rechte Spalte** (≥ 900 px Breite oder Querformat bis 560 px Höhe, CSS-Grid über `.trainer:has(> .map-wrap)`). Rein per CSS – keine Komponente musste umgebaut werden, Zustand bleibt erhalten.
* Maximierte Karte: Antwortleiste unten fest (max. 36 % Höhe; PC rechts 420 px), über „Antworten ▾/▴“ ein-/ausblendbar; beim Einpassen der Karte wird der Bereich der Leiste als Rand berücksichtigt.
* Tipps: nur der neueste ausgeschrieben („+N frühere Tipps“), Kartenattribution auf kleinen Karten eingeklappt.

### Startseite und Navigation

Eine Hauptaktion (Tagestraining) mit Gebietswahl, darunter Sicherungsstatus, Prognose, Ortskenntnis-Vorschau, Straße des Tages, vier kompakte Kennzahlen, Schwächen – alles bezogen auf das gewählte Gebiet. Trainingsübersicht gruppiert (Lernen · Anwenden · Überblick & Planung) mit Hinweis auf das aktive Gebiet. Fortschritt mit eigener Gebietsauswahl.

### Lernprognose (`src/stats/forecast.ts`)

* „Gelernt“ = vorhandene Logik: Straßenerkennung **grün** (`knowledge.ts`), keine neue Bewertung. Grundmenge = trainierbare Straßen des Gebiets (dieselbe wie Heatmap und Quiz).
* Bestand gelernter Straßen wird für jedes Tagesende der letzten 28 Tage aus den Antworten **bis zu diesem Zeitpunkt** rekonstruiert (inkl. Vergessen/Verfall).
* Tempo = Netto-Zuwachs / Kalendertage. Hauptwert 14 Tage (ein Ausreißertag zählt nur 1/14, Pausen senken das Tempo realistisch), Spanne aus 7/14/28 Tagen.
* Keine Prognose, solange < 7 Tage Daten, < 3 Trainingstage in den letzten 14 Tagen oder < 2 Straßen Netto-Zuwachs – stattdessen der konkrete Grund. Anzeige ohne Scheingenauigkeit (Tage → Wochen → Monate, „mehr als 3 Jahre“).

### Gebietsfilter (`src/data/scope.ts`)

Zentrale Bausteine: `inArea`, `nodeInArea`, `trainableStreets`, `AreaScope` (Lernobjekte/Antworten → Gebiet; Kreuzung = Knoten im Gebiet, Route = Start und Ziel im Gebiet, Straße = mind. eine gleichnamige Straße im Gebiet), `scopeData`, `districtWithin` (Bezirk ∩ Gebiet), `intersectAreas`. Verwendet von:
* `TaskFactory.setScope` – gefragte Objekte **und** Antwortoptionen/Ablenker; `taskInScope` filtert auch gespeicherte/fällige Aufgaben.
* `simQuestions.ts` – Ablenker-Namen, nächste Kreuzung, Hauptstraßen-Frage der Simulation.
* Tagesplan (fällige Objekte, Fokus-Bezirk ∩ Gebiet, Route ab Startpunkt), Routen, „Route im Kopf“, Streckenverfolgung, Routenvergleich, Tipps, Fokus-Training, Straße des Tages (je Gebiet eigene Historie), Startseite, Fortschritt, Prognose.
* Rückfälle bleiben im Gebiet (kürzere Aufgabe, weniger Optionen oder Aufgabe entfällt) – nie auf die ganze Stadt.
* **Dokumentierte Ausnahme:** „Verbindung zwischen Stadtbezirken“ nennt Nachbarbezirke auch außerhalb des Gebiets (das ist der Lerninhalt). Eine gefragte Route darf außerhalb verlaufen, wenn der kürzeste Weg das Gebiet verlässt; Start und Ziel liegen immer im Gebiet.

## 3. Datenstrukturen / Migration

* IndexedDB unverändert (Version 1); neue kv-Schlüssel `backupHandle`, `backupState` (gerätespezifisch).
* Sicherungsformat 2 (`schema: 1`, `app`, `counts`, `checksum`); Format 1 wird beim Einlesen migriert.
* `streetOfDay`-Historie mit optionalem Gebiet je Tag (alte Einträge bleiben gültig).

## 4. Tests

* Unit (Vitest, 148): `v05-area.test.ts` (alle Aufgabentypen in Bezirks- und Umriss-Gebiet inkl. Antwortoptionen, fällige Objekte von außerhalb, Quiz, Routen, Simulation, Tagesplan, Straße des Tages, 25 %-Regel), `v05-backup.test.ts` (Vollständigkeit, Prüfsumme, Migration, Änderungsmeldung, Vorversion, immer dieselbe externe Datei, kein Neuschreiben bei unverändertem Stand, fehlende Freigabe, vorhandene Datei wird nicht überschrieben, Schrumpfschutz, Rückfallkopie, Vorschau/Zusammenführen ohne Duplikate, Ersetzen, beschädigte Dateien), `v05-forecast.test.ts` (gleichmäßiges Tempo, Ausreißertag, zu wenig Daten/Trainingstage, kein Netto-Fortschritt, Tipps, Darstellung; Antworten aus fremden Gebieten in `v05-area.test.ts`).
* Browser (Playwright, Smartphone + Desktop, 80): automatische Sicherung in Gerät und (simulierte) Datei, vorhandene Datei wird übernommen statt überschrieben, Wiederherstellung mit Verlustwarnung, Layout „Antworten nie über der Karte“ inkl. maximierter Karte, Prognose und Gebiet auf Startseite/Übersicht/Quiz, sowie alle bisherigen Abläufe.
