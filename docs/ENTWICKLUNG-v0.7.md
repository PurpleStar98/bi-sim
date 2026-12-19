# BI-SIM v0.7 – Zuverlässigkeit: Ursachen, Änderungen, Tests

## 1. Gefundene Ursachen

| Problem | Ursache im Code |
|---|---|
| Fortschritt nach Neuladen weg | Nur das Tagestraining (v0.6) war fortsetzbar; Quiz, Kreuzungen, Nachbarstraßen, Simulation, Routen und Fokus-Training hielten ihren Stand ausschließlich im Speicher der Seite. Verschärft durch `registerType: 'autoUpdate'`: Nach jeder Veröffentlichung lud sich die App **von selbst neu** – auch mitten im Training. Dazu konnte Herunterziehen (Pull-to-Refresh) im Browser neu laden. |
| Antworten „hängen“ (Auswahl verschwindet, keine Rückmeldung), Antworten werden nicht angenommen | Die Rückmeldung erschien erst, **nachdem** die Antwort in IndexedDB stand. Stockte oder scheiterte das Speichern (große Datenbank, gleichzeitige Sicherung, Speicherfehler), blieb die Aufgabe stehen; die Sperre gegen Doppelwertung wurde nie gelöst, weitere Antworten wurden ignoriert. Lernobjekt und Lernereignis wurden in zwei Transaktionen geschrieben (halber Stand möglich). |
| Antwort geht beim Verlassen verloren | Die Bedenkzeit wurde beim Verlassen der Seite verworfen (Timer gelöscht, Antwort nie gewertet). |
| Zeitlimit „verschluckt“ Antworten | Lief das Zeitlimit ab, während eine bereits gegebene Antwort noch in der Bedenkzeit lag, wurde „Zeit abgelaufen“ gewertet und die Antwort verworfen. |
| Nachbarstraßen: Bereichssuche | Mehrere zeitversetzte Suchen (`setTimeout`) ohne Abbruch – ein älteres Ergebnis konnte ein neueres überschreiben; Suche lief auch während eines Trainings. |
| Kreuzungstraining startet nicht | `start()` war asynchron ohne Fehlerbehandlung: Eine Ausnahme bei einer einzigen Aufgabe (z. B. beim Wiederherstellen eines fälligen Lernobjekts, `hinaus()` konnte bei unpassenden Straßen abbrechen) ließ den Knopf wirkungslos. Zudem wurden alle fälligen Wiederholungen – auch außerhalb des Gebiets – vollständig erzeugt (bei großem Lernstand spürbar blockierend). |
| Einstellungen konnten zurückgesetzt werden | `update()` schrieb das ganze Einstellungsobjekt; ein Aufruf vor dem Laden hätte die gespeicherten Einstellungen mit Standardwerten überschrieben. |
| Zusammenführen alter Sicherungen | Je Lernobjekt gewann ein Stand komplett (Wiederholungsplan passte dann nicht zu allen Antworten); eigene Gebiete/Startpunkte nur aus der Sicherung gingen verloren, sobald das Gerät eigene hatte. |
| „Alles löschen“ | Ein noch ausstehender Zwischenstand konnte nach dem Löschen wieder geschrieben werden. |

## 2. Änderungen

### Speichern und Wiederherstellen (höchste Priorität)
- **Maßgeblicher Stand:** IndexedDB (`items`, `attempts`, `sessions`, `kv`). Zwischenstände laufender Trainings: kv `run:<Menüpunkt>` (gerätebezogen, nicht in der Sicherung) **plus synchroner Spiegel** in `localStorage` (`bisim-run:*`) – beim Laden gilt der neuere; beendete Durchgänge hinterlassen eine Ende-Markierung, damit kein älterer Stand zurückkommt. Gerätesicherung (OPFS) und Sicherungsdatei sind Kopien.
- **Alle Trainings fortsetzbar** (`components/RunHost.tsx`: `useRun`, `RunFrame`; Plan-Sitzungen über `newPlanSnapshot`/`planPersist`): Inhalt des Durchgangs + Zustand des Trainingsbausteins (`useStepState`/`useStepRef`, jetzt **synchron** geschrieben). „Beenden“ in jeder Kopfzeile. Startseite: „Laufende Trainings“; Trainingsübersicht und Menü zeigen laufende Durchgänge. Übernahme des Tagestrainings-Zwischenstands aus v0.6.
- **Antworten:** Auswertung sofort; Speichern im Hintergrund (`learning/answerQueue.ts`) mit Zeitlimit, bis zu vier Versuchen, eindeutigem Antwortschlüssel und **Ausgangskorb** (`localStorage`), der beim nächsten Start nachgetragen wird. Unbestätigte Speicherungen liegen im Serienstand und werden beim Fortsetzen nachgetragen. `recordAtomic`: Lernobjekt + Lernereignis in **einer** Transaktion, Doppelungsprüfung in derselben Transaktion.
- **Bedenkzeit** (`useDelayedCommit`): genau einmal übernommen – nach Ablauf, „Jetzt werten“, beim Ausblenden der Seite und beim Verlassen. **Zeitlimit**: eine bereits gegebene Antwort zählt als rechtzeitig.
- **Kein erzwungenes Neuladen:** `registerType: 'prompt'` + Hinweis „Neue Version verfügbar – Jetzt aktualisieren“ (vorher werden Zwischenstände geschrieben), stündliche Prüfung. `overscroll-behavior-y: none` verhindert Pull-to-Refresh.
- **Einstellungen:** Änderungen vor dem Laden werden eingemischt statt zu überschreiben.

### Sicherung und alte Kopien
- **Vorhandene Sicherungsdatei verknüpfen** (`showOpenFilePicker`): prüfen (Format 1 und 2) → Sicherheitskopie des alten Inhalts auf dem Gerät → fehlende Antworten übernehmen → Datei mit dem vollständigen Stand überschreiben → ab dann automatisch.
- **Zusammenführen:** Antworten dedupliziert (auch innerhalb der Sicherung), betroffene Lernobjekte aus **allen** Antworten neu berechnet (`reconcileItems`), Gebiete/Startpunkte/Verläufe vereinigt (aktueller Stand gewinnt), Einstellungen des Geräts bleiben.
- Startseite bei leerem Lernstand: „Gerätesicherung wiederherstellen“ / „Sicherungsdatei übernehmen“.

### Trainings
- Kreuzungstraining: sichtbarer Zustand „Aufgaben werden zusammengestellt …“, Fehlermeldung statt stummem Knopf; `TaskFactory.generate` überspringt fehlerhafte Einzelaufgaben, sortiert fällige Wiederholungen außerhalb des Gebiets vorab aus, begrenzt die Rechenzeit; `hinaus()` korrigiert.
- Nachbarstraßen: Bereichssuche mit Abbruch veralteter Ergebnisse, keine Suche während eines Trainings, fortsetzbar.
- Simulation: Startort, Fotos, Antwortoptionen (deterministisch je Startort) und Teilwertungen fortsetzbar; abschließendes Speichern blockiert „Weiter“ nicht mehr.

### Sichtbarkeit von Fehlern
- `ErrorBoundary` je Ansicht („Erneut versuchen“, Lernstand bleibt), globale Erfassung (`error`, `unhandledrejection`, harmlose Meldungen gefiltert), kurzer Hinweis oben, **Fehlerprotokoll** unter „Hilfe & Daten“ (kv `errorLog`, gerätebezogen, ohne Lerndaten, kopierbar).

## 3. Tests
- Unit (Vitest, 171): u. a. `v07-reliability.test.ts` – atomares Verbuchen, Doppelungsschutz bei mehrfachem Nachtragen, Format-1-Sicherung, wiederholtes Zusammenführen ohne Doppelungen, Einstellungen/Gebiete beim Zusammenführen, Neuberechnung der Lernobjekte, Format-2-Rundweg, Start trotz fehlerhafter Einzelaufgabe, Aussortieren fälliger Wiederholungen außerhalb des Gebiets; `v06-session.test.ts` um die Übernahme des v0.6-Zwischenstands ergänzt.
- Browser (Playwright, Smartphone + Desktop, 104): Kreuzungstraining Start → Antwort mit ablaufender Bedenkzeit → **sofortiges Neuladen** → Fortsetzen an derselben Aufgabe → Abschluss → erneuter Start; Verlassen während der Bedenkzeit; Quiz fortsetzen über die Startseite; Nachbarstraßen mit vielen Aufgaben (Bedenkzeit läuft ab), sofortigem Neuladen, Abschluss und neuem Bereich; alte Sicherungskopie (Format 1) verknüpfen → übernommen → als Format 2 mit allen Antworten weitergeführt; verlorener Lernstand → Gerätesicherung mit einem Tipp; Durchlauf durch alle Bereiche ohne protokollierten Fehler; alle bisherigen Abläufe.
