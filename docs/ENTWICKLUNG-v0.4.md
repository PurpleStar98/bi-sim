# BI-SIM v0.4 – Analyse, Entscheidungen, Umsetzung

## 1. Analyse (Ausgangslage)

| Bereich | Befund im bestehenden Code |
|---|---|
| Himmelsrichtung / Mapillary | `provider.ts` nahm `computed_compass_angle ?? compass_angle`. Fehlte der berechnete Wert, wurde der **Rohwert des Gerätekompasses** verwendet – bei vielen Kameras ohne Kompass schlicht **0° (= Norden)**. 360°-Panoramen wurden wie normale Fotos behandelt. Bilder ohne Blickrichtung bekamen die Straßenrichtung, bei Zweirichtungsstraßen immer „vorwärts“ – unabhängig davon, wohin das Foto blickt. Abweichungen Kamera/Straße bis 60° wurden akzeptiert. |
| Himmelsrichtung Streckenverfolgung | `track.ts` überschrieb `headingAfter` bei **jedem** weiteren Schritt – gefragt wurde direkt nach dem Abbiegen, bewertet wurde die Richtung am Ende des nächsten Abschnitts (bei kurvigen Straßen eine andere Himmelsrichtung). Startrichtung wurde in der Kantenmitte gemessen, die Strecke beginnt aber am Knoten. |
| Grenzwerte | `compassName` (Rundung) und `compassScore` (Winkeldifferenz ≤ 22,5°) waren zwei verschiedene Rechnungen – an Sektorgrenzen (z. B. 22,5°) galten zwei Antworten als „richtig“, die Anzeige nannte nur eine. |
| Lernstand | Kenntnismodell und Statistik werden vollständig aus `attempts` berechnet; der Wiederholungsplan (`items`) wird inkrementell fortgeschrieben. Alle Leser gehen über `allAttempts()` → zentrale Stelle für ungültige Ereignisse. |
| Serien | Quiz und Kreuzungen werten jede Antwort sofort und speichern sie einzeln; Simulationsstufen speichern **ein** Ereignis am Ende. |
| Startpunkte | `StartPoint` ohne Bezug zu einer Straße; „Route im Kopf“ begann immer leer. |
| Mobile Karte | Ergebnisfelder (`.sheet`) bis 55 % der Höhe, keine Maximierung. |

## 2. Entscheidungen

* **Blickrichtung:** Nur `computed_compass_angle` (Mapillary) bzw. `view:azimuth` (Panoramax) gilt als verlässlich; Panoramen (`is_pano`, `camera_type` spherical/equirectangular, Panoramax `field_of_view` ≥ 300°) werden ausgeschlossen. Ein Foto wird nur verwendet, wenn die Kamera höchstens **40°** von einer Fahrtrichtung der Straße abweicht und diese Richtung befahrbar ist. Referenz für FR-Hinweis, Pfeil, Kompassfrage und Rückmeldung ist **dieselbe** Blickrichtung des Fotos (nicht die Straßenrichtung). Ohne verlässliche Richtung wird das Foto nicht verwendet – lieber Luftbild als eine scheinbar sichere, falsche Antwort.
* **Kompassbewertung:** ein Modul `geo/heading.ts` (Normierung, Sektoren, Bewertung). Grenzfälle ≤ 7,5° an einer Sektorgrenze: beide Nachbarn voll richtig (Bilddaten sind nicht gradgenau).
* **Bildkorrekturen** (kv `imageCorrections`): getrennt nach Ort, Straße, Blickrichtung/unbrauchbar und Neubewertung. Neubewertung immer vom Ursprungsstand (`detail.corrBase`) aus → idempotent, änderbar, rücknehmbar, auch nach Backup-Import. Regeln siehe `learning/corrections.ts`. Bleibt keine Teilbewertung übrig, wird das Ereignis **ungültig** (`detail.void`) statt gelöscht – nachvollziehbar, zählt aber nirgends. Danach wird der Wiederholungsplan der betroffenen Lernobjekte vollständig aus den Antworten neu berechnet (`replayItem`).
* **Tipps:** pro Aufgabentyp eine feste, lernpsychologisch begründete Reihenfolge (Abruf-Hinweis aus dem Kontext → Netzzusammenhang → räumliche Eingrenzung grob/eng → Namensfragmente bzw. Antworten ausblenden). Abzug 10–25 % je Tipp, gedeckelt bei 50 %. Kein Tipptext darf einen gesuchten Namen enthalten (`safeTips`). Kreise enthalten das Ziel immer, ihre Mitte liegt nie darauf.
* **„Weiß nicht“** → „Nie gehört“ (`unbekannt`) / „Komme nicht drauf“ (`abruf`) – beide 0 Punkte, aber eigene Fehlerarten mit eigener Übungsform im Tagesplan.
* **Zurückblättern:** gemeinsamer Baustein `useSeries` + `SubtaskNav`. Modus „Nach jeder Aufgabe“ (Standard, bisheriges Verhalten): bearbeitete Aufgaben ansehen, aber nicht ändern – nach dem Aufdecken der Lösung wäre eine Änderung keine echte Antwort mehr. Modus „Am Ende“: Antworten bis zur Auswertung änderbar, jede Aufgabe wird genau einmal gewertet. Streckenverfolgung: Zwischenfragen sind Orientierungshilfen während der Fahrt und werden sofort aufgelöst; Stufe 7 bewusst ohne Verlauf.
* **„Orientierung auf der Karte“** = Simulationsstufe 2 (bisher „Räumliche Einordnung“ mit bis zu vier Fragen zum selben Ort). Jetzt **eine** Frage pro Ort (Position, Himmelsrichtung, Bezirk oder Hauptstraße), Auswahl nach dem bisher schwächsten Teil, danach direkt „Nächste Aufgabe“. Bei der Positionsfrage wird der Ort zuerst gezeigt („Ort ansehen“), dann auf der Übersichtskarte getippt.
* **Startstraße für „Route im Kopf“:** bewusst ohne festen Ortsnamen im Code, sondern allgemein je Startpunkt: automatisch die Straße, an der der Startpunkt liegt (dieselbe Kante, deren Endknoten der Startknoten ist – also geografisch und technisch erreichbar), alternativ eine andere Straße am Startknoten oder keine Vorbelegung. Andere Startpunkte erhalten ihre eigene Straße, zufällige Starts keine.
* **Straße des Tages:** Auswahl aus dem Datenbestand (≥ 250 m, befahrbar), deterministisch je Tag, gespeichert (kv `streetOfDay`), keine Wiederholung innerhalb von 365 Tagen; Straßen mit belegter Namensherkunft etwa jeden dritten Tag bevorzugt. Namensherkunft nur aus OSM `name:etymology(:wikidata)` + Wikidata, beim Daten-Update vorab erzeugt (`public/data/street-info.json`), widersprüchliche Angaben werden verworfen. Ehrliche Einschränkung: Für Bielefeld sind derzeit nur rund 50 Straßen so belegt; sonst nur geografische Fakten.
* **Freitext-Visualisierung:** Zuordnung nur eindeutig (exakt oder genau ein Name mit Tippfehler); bei gleichnamigen Straßen wird die nächstgelegene gezeigt und die Mehrdeutigkeit genannt. Entfernung = kürzester Abstand der Geometrien (0 bei gemeinsamer Kreuzung), Richtung Mitte zu Mitte.
* **Kartenmaximierung:** dynamische Layout-Anpassung statt Fullscreen-API (funktioniert in PWA, Chrome, Safari gleich): die Karte wird `position: fixed` über alles gelegt, die Aufgabe bleibt als Kurzzeile, Zeichen-/Rückgängig-Leisten bleiben bedienbar, nichts wird ausgehängt (kein Zustandsverlust). Zurück-Taste und Esc verkleinern.

## 3. Neue Datenstrukturen / Migration

Keine Schemaänderung der IndexedDB (Version bleibt 1); alle Erweiterungen sind abwärtskompatibel:

| Ort | Neu |
|---|---|
| kv `imageCorrections` | `ImageCorrection[]` (Original, Korrektur, Zeitpunkte, Protokoll der Neubewertung) |
| kv `streetOfDay` | `{ day, id }[]` |
| kv `settings` | `seriesFeedback`, `tipsEnabled` |
| kv `startPoints` | optional `street` (Startstraße) |
| kv `simHistory` | optional Bildangaben (`provider`, `imagePoint`, `heading`, `streetId`, `url`, `link`, `stage`) |
| `attempts[].detail` | `tips`, `tipCost`, `rawScore`, `giveUp`, `answers`, `image`, `headingSource`, `slowMs`; nach Korrektur `corrBase`, `corr`, ggf. `void` |
| `public/data/street-info.json` | Namensherkunft je Straßen-ID (aus OSM + Wikidata) |

Backup: Korrekturen werden beim Zusammenführen je Bild vereinigt (neuere gewinnt) und danach erneut angewendet; doppelte Antworten werden über den ursprünglichen Schlüssel (`ts` + ursprüngliche Lernobjekt-ID) erkannt.

## 4. Tests

* `tests/unit/heading.test.ts`: Normierung, Sektoren (0/90/180/270, 359→0, knapp unter/über Grenzen), Kartendrehung, Bewertung inkl. Grenzfälle, Blickrichtung aus Bilddaten (berechnet/Rohwert/0°/fehlend/Panorama), Mapillary- und Panoramax-Auswahl, Startpunkt aus Foto (Blick schräg, entgegengesetzt, quer, unzuverlässig), Richtung nach dem Abbiegen.
* `tests/unit/corrections.test.ts`: Verschieben zur richtigen Straße, Neubewertung der gegebenen Antwort, Ungültigkeit, falsche Blickrichtung, Idempotenz, Ändern, Rücknahme, Zuordnung älterer Ereignisse, Backup-Zusammenführung ohne Duplikate.
* `tests/unit/v04.test.ts`: Namensfragmente (Sonderfälle), Tippstrategien und -gewichtung, Wirkung auf „gefestigt“, Namenszuordnung und Abstände, Straße des Tages (Stabilität, Rotation, keine erfundenen Angaben), Startstraße.
* `tests/e2e/app.spec.ts`: u. a. Tipps, Serie mit Auswertung am Ende (zurückblättern, ändern, genau einmal werten), Kartenmaximierung, Straße des Tages, Freitext-Einordnung und „Weiß nicht“, Startstraße, Stufe 2 als Einzelaufgaben.
