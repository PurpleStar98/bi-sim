# BI-SIM v0.6 – Analyse, Entscheidungen, Umsetzung

## 1. Analyse und Ursachen

| Problem | Ursache im Code |
|---|---|
| Tagestraining: Fortschritt nach versehentlicher Navigation weg | `SessionRunner` hielt Schritt, Ergebnisse und alle Zwischenstände (Serienantworten, eingetippte Namen, erzeugter Startort …) nur im React-Zustand. Jeder Menüwechsel hängt die Seite aus → alles verworfen. `DailyPage` erzeugte bei jedem Öffnen einen **neuen, zufälligen Plan** – andere Aufgaben, bereits beantwortete wurden erneut gestellt. Gewertete Antworten lagen zwar in der Datenbank, aber ohne Bezug zur Sitzung. |
| Multiple Choice: 4. Antwort abgeschnitten | Feste Anteile: Karte mind. 34 %, Antwortbereich max. 45 %, dazu Aufgabenleiste und (im Tagestraining) Schritt- und Begründungszeile. Auf kleinen Displays (z. B. 360 × 640) und im Querformat überstieg die Summe die Höhe: Antworten lagen unter der Navigationsleiste bzw. wurden in der Seitenleiste (Grid-Zeilen `max-content`, `overflow: hidden`) abgeschnitten. Unter 361 px Breite zusätzlich einspaltig. |
| Luftbild ODER Straßen | `MapView` blendete die eigenen Straßenlinien bei aktivem Luftbild bewusst aus („Bild unverfälscht“); bei der Online-Karte lag das Luftbild als oberste Rasterebene über den Straßen der Vektorkarte. Geodaten und Layerdefinition waren unverändert – es fehlte schlicht eine Straßenebene **über** dem Luftbild. |
| Nähe-Training | Vorhandene Aufgaben (`nahe`, `parallel`, `kreuzt`) nutzten teils Mittelpunktabstände; es gab keinen Modus für einen kleinen Bereich verwechselbarer Straßen. |

## 2. Entscheidungen und Umsetzung

### Tagestraining fortsetzbar (zwei Ebenen)

1. **Im Speicher halten** (`components/KeepAlive.tsx`): Die Seite `/training` bleibt nach dem ersten Öffnen eingehängt und wird beim Wechsel in andere Menüpunkte nur ausgeblendet (`hidden` + `inert`). Beim Zurückkehren ist alles exakt wie vorher – auch Kartenausschnitt, halb eingetippter Text, gezeichnete Linien. Hinweis: Punkt am Menüpunkt „Training“, „Tagestraining fortsetzen“ in der Trainingsübersicht, „Fortsetzen“ auf der Startseite.
2. **Dauerhaft speichern** (`learning/sessionStore.ts`, kv `dailySession`, gerätebezogen, kein Teil der Sicherung): Plan (Schritte mit ihren Aufgaben), Status, Schritt, Ergebnisse und das „Gedächtnis“ des aktuellen Schritts. Verweise auf Straßen/Kanten werden als Index gespeichert (`dehydrate`/`rehydrate`), gültig nur für denselben Datenstand (`meta.builtAt`). Geschrieben wird entprellt (300 ms) und sofort bei Schrittwechsel sowie beim Verlassen/Ausblenden der Seite.
   - **Schrittgedächtnis** (`components/StepMemory.tsx`): `useStepState`/`useStepRef` ersetzen in den Trainingsbausteinen `useState`/`useRef` für alles, was zum Fortsetzen nötig ist. Außerhalb des Tagestrainings verhalten sie sich wie bisher. Darüber laufen u. a. alle Aufgabenserien (`useSeries`: Position, Antworten, Eingaben, Tipps, Wertungen), Simulation (Startort, Foto, Fragenauswahl, „bereits gespeichert“), Streckenverfolgung (Strecke, Fortschritt, Teilwertungen), Route im Kopf (eingegebene Straßenfolge, Tipps, „geprüft“) und Routenplanung (Zeichnung, gewählte Abschnitte, Zwischenpunkte, Zielsuche).
   - **Keine Doppelwertung**: Jede Antwort im Tagestraining trägt einen eindeutigen Schlüssel (`Sitzung:Schritt:Unteraufgabe`, `recordAnswer({ dedupeKey })`). Existiert bereits ein Lernereignis mit diesem Schlüssel, wird nichts erneut verbucht – auch wenn die App genau zwischen Speichern der Antwort und Speichern des Zwischenstands beendet wurde. Eine gewählte, aber durch die Unterbrechung noch nicht gewertete Antwort wird beim Fortsetzen abgeschlossen.
   - **Status**: `geplant` (gleicher Plan beim erneuten Öffnen am selben Tag und im selben Gebiet; Gebietswechsel → neu planen), `laufend` (≤ 18 h → genau dort fortsetzen), `abgeschlossen` (am selben Tag: Zusammenfassung statt Neustart; „Weiteres Training“ bewusst möglich). Neu: „Beenden“ schließt ab, offene Schritte werden als nicht bearbeitet aufgeführt.

### Antworten immer vollständig sichtbar

- Hochformat: Antwortbereich erhält seine volle Höhe (bis „Höhe − 190 px“), die Karte den Rest (mind. 120 px), die Aufgabenleiste darf notfalls in sich scrollen. Zwei Spalten mit kompakteren Feldern; lange Antworten (> 32 Zeichen, z. B. „A / B / C“) einspaltig. Nichts ragt mehr aus dem Trainingsbereich.
- Querformat/PC: Frage, Antworten und Rückmeldung in voller Höhe untereinander in der Seitenleiste; reicht der Platz nicht, scrollt die Seitenleiste als Ganzes, die Karte bleibt stehen (`position: sticky`, Höhe = sichtbarer Bereich, von `MapView` per `ResizeObserver` als `--trainer-h` gesetzt – bewusst nicht per `container-type`, das würde Vollbild-Dialoge einschließen). Im Querformat: Navigationsleiste nur mit Symbolen, Serien-Navigation in der Kopfzeile, lange Antworten einspaltig.
- Tagestraining: Kopfzeile einzeilig, Begründung über „Warum?“ (am PC sichtbar).
- Gemessen (Tagestraining, ungünstigste Aufgaben): 320 × 568, 360 × 640, 390 × 844, quer 667 × 375 und 740 × 360 – alle Antworten innerhalb des sichtbaren Bereichs; im Querformat nur bei sehr langen Antworten/Mehrfachauswahl mit Tipp scrollbar.

### Luftbild + Straßennetz

Eigene Ebenen `bisim-roads-img*` aus den mitgelieferten OSM-Geometrien direkt über dem Luftbild, unter Bezirksgrenzen und Aufgabenmarkierungen: helle Linie (Hauptstraßen gelb, übrige weiß, Wege grau) mit dunkler, halbtransparenter Kontur → auf hellen und dunklen Bildpartien erkennbar, schmal genug, um Fahrbahnen und Kreuzungen im Bild nicht zu verdecken. In der Stadtübersicht (< Zoom 13) nur Hauptstraßen, danach das ganze Netz. Keine Namen. Angelegt erst, wenn benötigt; Kacheln der Quelle bis Zoom 15. Einstellung „Straßen über dem Luftbild einzeichnen“ (Standard: an). Lage: OSM und Orthofotos sind beide in WGS84/Web-Mercator – deckungsgleich (geprüft an Kreuzungen und Feldwegen).

### Nachbarstraßen (`tasks/neighborhood.ts`, Seite `/nachbarstrassen`)

- **Nähe**: kürzester Abstand zwischen den Straßenverläufen (Segment zu Segment, lokale metrische Projektion), Kandidaten über den räumlichen Index entlang der ganzen Straße – nicht über Mittelpunkte.
- **Verwechslungsgefahr** je Paar: Nähe + Parallelverlauf (Hauptachse ≤ 20°, gerade, ohne gemeinsame Kreuzung) + ähnliche Länge + ähnliche Straßenklasse + direkte Kreuzung (geringer).
- **Gruppe**: ab einer Ausgangsstraße schrittweise die Straße mit der höchsten Verwechslungsgefahr zu allen bisherigen Mitgliedern; eindeutige Namen, ≥ 60 m, benannt, trainierbar, nur aus dem Trainingsgebiet, kompakt (größte Ausdehnung 800/1300/2300 m je Nähe-Stufe), keine Hauptverkehrsstraßen als Nachbarn kleiner Wohnstraßen, mind. 4 Straßen.
- **Automatische Auswahl**: bis zu 24 Ausgangsstraßen, gewichtet nach Lernbedarf (rot > orange > gelb > untrainiert > grün); gewählt wird eine der drei Gruppen mit höchster Verwechslungsgefahr × Lernbedarf. Alternativ Ausgangspunkt per Tipp auf die Karte.
- **Training**: (1) jede Straße der Gruppe auf der Karte des Bereichs finden (Gruppe nicht beschriftet), (2) neuer Aufgabentyp `nachbar`: „Welche Straße ist hier markiert?“, Optionen = engste Nachbarn. `nachbar` ist auch im Kreuzungs-/Netztraining wählbar, über `fromKey` wiederholbar und die erste Übungsform für den Fehler „Nachbarstraße“ im Tagesplan.
- Beispiele aus den echten Daten: Komponistenviertel Brackwede (Leo-Fall-, Künneke-, Heuberger-, Lehar-, Lanner-, Zellerstraße), Sauerland-Flüsse Brackwede (Vollme-, Ennepe-, Lenne-, Sorpestraße), Erfinderstraßen Schildesche (Siemens-, Schuckert-, Daimler-, Diesel-, Max-Eyth-Straße).

## 3. Datenstrukturen

- kv `dailySession` (gerätebezogen, `DEVICE_KV_KEYS`): `{ v, id, data, createdAt, updatedAt, completedAt?, status, areaKey, areaName, goal, steps, i, results, stepState }`.
- Lernereignisse im Tagestraining: `detail.dedupeKey`.
- Einstellung `imageryRoads` (Standard `true`).
- Neuer Aufgabentyp `nachbar`, Lernobjekt `relation:nachbar:<Straßen-ID>`.

## 4. Tests

- Unit (Vitest, 162): `v06-session.test.ts` (Plan übersteht Speichern/Laden mit identischen Straßenobjekten und Aufgaben; Startort mit Straßen-/Kantenverweisen; gleicher Antwortschlüssel → genau ein Lernereignis; Zwischenstand nach „Neustart“ lesbar), `v06-neighborhood.test.ts` (Geometrieabstand, Gruppen je Nähe-Stufe in Bezirks- und Umriss-Gebiet: im Gebiet, kompakt, eindeutig, jede Straße mit nahem Nachbarn; Kartenpunkt; Aufgabe `nachbar` inkl. Wiederholung; Rechenzeit).
- Browser (Playwright, Smartphone + Desktop, 90): Navigation weg und zurück + Neuladen ohne Verlust und ohne Doppelwertung; abgeschlossenes Training startet nicht neu, „Beenden“; nicht gewertete Antworten („am Ende“) überstehen das Neuladen; Luftbild und Straßennetz gleichzeitig gerendert, abschaltbar; Nachbarstraßen (automatisch, per Karte, beide Schritte) sowie alle bisherigen Abläufe.
