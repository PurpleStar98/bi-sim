# BI-SIM v0.9 – Orientierung in Navigationsübungen, einklappbare Bereiche, Lagehinweise

## 1. Behobene Fehler und Ursachen

| Problem | Ursache | Änderung |
|---|---|---|
| **Kreuzungsvorausschau: Aufgaben doppelt** | Beide Fragen eines Durchgangs („Welche Straße kreuzt als Nächstes?“ und „Du biegst an dieser Kreuzung ab …“) bezogen sich auf **dieselbe** Kreuzung. In 49 % von 4000 geprüften Startorten war die Lösung der zweiten Frage bereits die der ersten. Dazu kamen: der Verlauf der letzten Startorte wurde verspätet geschrieben (schnelles „Nächste Aufgabe“ konnte denselben Ort liefern), die Ausweichsuche beachtete die Sperrliste nicht, getrennte Fahrbahnen erzeugten zwei Kreuzungen mit derselben Straße | `tasks/simQuestions.ts` `lookaheadItems`: je Kreuzung genau eine Frage, zu zwei verschiedenen Kreuzungen mit verschiedenen Straßen; `uniqueQuestions` entfernt Wiederholungen nach Schlüssel **und** gesuchter Lösung. `tasks/routeTasks.ts` `crossingsAhead` nennt jede Straße nur einmal. `learning/simHistory.ts`: Verlauf sofort im Speicher, dann dauerhaft; Startorte werden nach „wie lange her“ gewichtet |
| **Navigation: Startpunkt weicht ab** | Die Aufgabe nannte bzw. wählte einen Startpunkt, der Pfeil stand beim Öffnen aber schon an der ersten Entscheidungsstelle – im Mittel 141 m, im Extremfall 5,1 km weiter, ohne Hinweis. Bei eigenen Startpunkten konnte außerdem die nächste befahrbare Stelle merklich vom gespeicherten Punkt entfernt liegen | Start ist markiert und mit Straße/Ecke benannt; die Fahrt bis zur ersten Entscheidung wird gezeigt und ihre Länge genannt. `generateNavTask` verwirft Starts mit mehr als 350 m Vorlauf, solange es andere Startorte gibt (400 Stichproben: höchstens 348 m) und Aufgaben, die ohne Entscheidung am Ziel enden. Abstand zum gespeicherten eigenen Startpunkt wird genannt und gestrichelt gezeichnet |
| **Richtungen wechselten den Platz** | Die Knöpfe waren nach dem Winkel zur Ankunftsrichtung sortiert – Platz und Zahl der Spalten hingen von Zahl und Lage der Abzweige ab; die Karte drehte sich zusätzlich mit | siehe 2.3 |
| **Fortgesetzte Routenaufgabe verlor Zeichnung und gefundenes Ziel** | Das Zurücksetzen für „neue Aufgabe“ lief auch beim ersten Anzeigen | `RouteRunner.tsx`: nur noch bei tatsächlich neuer Aufgabe |
| Stufe 2: „Karte“/„Luftbild“ lag über dem Vollbild-Knopf | eigene, zweite Knopfleiste an derselben Stelle | gemeinsame Leiste (`OrientationBar`) |
| Straßenschilder zweier Abzweige verdeckten sich | alle Schilder mittig über ihrem Punkt | Schilder stehen von der Kreuzung aus nach außen (`LabelOverlay.towards`) |

## 2. Neue Funktionen

### 2.1 Nordpfeil
Klassische Kompassnadel mit **roter Nordspitze** und „N“ (`styles.css`, Steuerelement von MapLibre). Die Drehung kommt aus der Kartenlage: Pfeilwinkel = −Kartendrehung (geprüft bei 0°, 37°, 90°, −120°, 180°). Antippen stellt Norden nach oben. In Stufe 2 der Simulation erst nach der Antwort sichtbar.

### 2.2 Einklappbare Bereiche
Ein Baustein für alle Übungen: `components/InfoPanel.tsx`. Bereiche: Aufgabe, Lösung, Hinweis, Strecke, Lagehinweise.
* Eingeklappt bleibt eine Leiste (Überschrift + Kurzfassung), der Platz geht an die Karte. Im Querformat und am PC stehen die Texte neben der Karte; dort gewinnen die Antworten den Platz.
* Der Inhalt bleibt eingebunden (nur ausgeblendet): keine Aufgabe wird unterbrochen oder zurückgesetzt, Countdown und Weiter-Knöpfe bleiben sichtbar.
* Zustand je Bereich in den Einstellungen (`collapsed`), gilt für alle Übungen und nach dem Neuladen. Ältere Einstellungen/Sicherungen: Standard „aufgeklappt“.

### 2.3 Feste Himmelsrichtungen
`components/CompassRose.tsx`: 3×3-Feld, Norden oben, Osten rechts, Süden unten, Westen links, Diagonalen in den Ecken – für die Navigationssimulation **und** die Frage „In welche Himmelsrichtung …?“. Fehlende Richtungen bleiben grau und gesperrt an ihrem Platz; zwei Straßen in derselben Achtelrichtung teilen sich einen Platz.

Drei Angaben sind getrennt: **geografische Richtung** (`NavOption.heading`, Richtung der Straße ab der Kreuzung → Platz), **Straßenverlauf** (Achse der Straße, nur in Lagehinweisen und Verlaufsfragen) und **Fahrmanöver/Fahrerlaubnis** (`turn` relativ zur Ankunft, `rule` aus Einbahnstraßen und Abbiegeverboten → Zusatzzeile). Die Karte steht standardmäßig mit Norden oben; „↑ Fahrtrichtung“ schaltet um.

### 2.4 Lagehinweise zu unbekannten Straßen
`learning/streetClues.ts` (Berechnung), `components/StreetClues.tsx` (Anzeige). Reihenfolge vom Groben zum Genauen; jeder Hinweis einzeln auf Abruf, −3 % je Hinweis, mit Tipps zusammen höchstens −50 %.

| Hinweis | Herleitung | Wird weggelassen, wenn |
|---|---|---|
| Bezirk, Lage zur Innenstadt | Längenanteile je Bezirk, Straßenmitte | – |
| Art, Länge | Straßenklasse, Anschlüsse der Enden; getrennte Fahrbahnen zählen einmal | – |
| Verlauf | Hauptachse und Geradlinigkeit | Straße ohne klare Achse |
| Zwischen A und B | nächste Hauptstraßen beiderseits, an sieben Punkten der Straße geprüft | nicht durchgehend gültig oder Straße länger als 1,8 km |
| Orientierungspunkt, bekannte Kreuzung | Entfernung und Richtung; Straßen mit gutem Lernstand bevorzugt | nichts Bekanntes in der Nähe |
| Nachbarstraßen | höchstens 150 m Abstand, parallele zuerst | keine vorhanden |
| Kreuzt / mündet ein | Knoten bis 35 m gelten als eine Kreuzung; „kreuzt“ nur, wenn die andere Straße auf **beiden** Seiten weitergeht | keine vorhanden |
| Anfang und Ende | Straßen an den beiden Enden | mehrdeutig (Ringe, mehrere Äste) |

**Fehlende Daten und Lösung:** Der Straßendatensatz enthielt keine markanten Orte. `scripts/build-landmarks.mjs` (`npm run data:landmarks`) gewinnt sie aus demselben OpenStreetMap-Extrakt: 109 allgemein bekannte Orte (Bahnhöfe, Krankenhäuser, Hochschulen, Museen, Parks …), mehrdeutige Namen entfallen. Die Datei (7 KB) liegt offline bei.

## 3. Prüfung
* Neue Tests: `tests/unit/v09-lookahead.test.ts`, `v09-clues.test.ts`, `v09-directions.test.ts` (künstliche Netze **und** echter Datensatz), `tests/e2e/v09.spec.ts` (Bedienung auf Handy- und PC-Größe).
* Richtungen: 13 940 echte Abzweige gegen den weiteren Straßenverlauf (40 m) nachgerechnet – 0,1 % weichen um 45° oder mehr ab; bei den durchgesehenen Beispielen knickt die Straße kurz nach der Kreuzung ab.
* „Kreuzt“ wurde unabhängig über die Geometrie beiderseits der Straße gegengeprüft.

## 4. Grenzen
* Orientierungspunkte sind auf die 109 hinterlegten Orte begrenzt; am Stadtrand fehlt dieser Hinweis häufiger.
* Aufgaben beginnen an Knoten des Straßennetzes (Kreuzung, Straßenende). Ein eigener Startpunkt mitten in einer langen Straße wird daher auf das nächste Ende dieses Abschnitts gelegt – der Abstand wird angezeigt.
* „Kreuzt“ und „mündet ein“ gelten auf Kartenebene; Brücken und Unterführungen ohne gemeinsamen Knoten zählen nicht als Kreuzung.
