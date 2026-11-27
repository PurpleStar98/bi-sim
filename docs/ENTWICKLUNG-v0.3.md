# BI-SIM v0.3 – Analyse, Plan und Umsetzung

## 1. Ausgangslage (v0.2)

| Bereich | Stand | Bewertung |
|---|---|---|
| Geodaten | OSM-Graph: 14.920 Abschnitte, 2.566 Straßen-Lernobjekte, 3.973 Kreuzungen, 298 Abbiegeverbote, 10 Bezirke | tragfähig, unverändert weiterverwendet |
| Routing/Map-Matching | im Browser, abbiegegenau, HMM-Map-Matching | tragfähig |
| Lernsystem | SM-2 je Lernobjekt (Straße, Kreuzung, Zusammenhang, Route, Standort) + **jede Antwort gespeichert** | Basis für alles Weitere |
| Karte | MapLibre mit Overlays, Luftbild, Rotation, Zeichnen | reicht für Heatmap ohne neue Bibliothek |
| Lücken | keine geografische Wissensansicht; Kenntnis nur je Lernobjekt; grobe Fehlerarten; Wiederholung = gleiche Aufgabe; Simulation ohne Stufen; Tagesplan mit festen Anteilen | → v0.3 |

## 2. Architekturentscheidungen

1. **Kenntnis wird berechnet, nicht gespeichert** (`src/stats/knowledge.ts`). Alle Antworten liegen bereits in IndexedDB; das Kenntnismodell je Straße und Kompetenz entsteht beim Öffnen. Vorteile: keine Datenbank-Migration, bestehende Lernstände und Backups bleiben gültig, die Bewertungslogik kann verbessert werden, ohne Daten umzuschreiben.
2. **Antworten tragen optionale Zusatzinfos** (`detail.streets`, `detail.error`, `detail.fast`, `detail.slow`). Alte Antworten ohne diese Felder werden über die Lernobjekt-ID den Straßen zugeordnet (Kreuzung → ihre Straßen, Route → Straßen der Musterroute).
3. **Ein gemeinsamer Planer** (`src/learning/planner.ts`) erzeugt Tagestraining und Fokus-Training; ein **SessionRunner** führt beliebige Pläne aus und zeigt für jeden Schritt die Begründung.
4. **Trainingsgebiete** wurden um einzelne Straßen erweitert; derselbe Mechanismus dient intern für Fokus-Training („Simulation auf schwachen Straßen“).
5. Keine neuen Laufzeit-Abhängigkeiten.

## 3. Bewertungslogik (Kurzfassung)

* Schätzwert = (Σ w·Ergebnis + 0,35·1,5) / (Σ w + 1,5), w = 0,5^(Alter/60 Tage).
* Stufen: Schwach < 45 % ≤ Unsicher < 60 % ≤ Mittel < 80 % ≤ Gefestigt.
* „Gefestigt“ nur mit ≥ 3 Antworten, richtigen Antworten an ≥ 2 Tagen, stabilen Ergebnissen, richtiger letzter Antwort, Übung < 90 Tage.
* Gesamtkenntnis: „Gefestigt“ nur mit Belegen aus ≥ 2 Kompetenzen; die schwächste Kompetenz begrenzt die Gesamtstufe.
* Untrainiert = grau (nie „schlecht“). 1–2 Antworten = gestrichelt (unsichere Einstufung).
* Zeit: Eine langsame richtige Antwort wird höchstens um eine Note abgewertet und bleibt „richtig“; eine schnelle falsche bleibt falsch und wird zusätzlich als „schnell, aber falsch“ markiert.

## 4. Umgesetzte Phasen

| Phase | Inhalt | Dateien |
|---|---|---|
| 2 Heatmap | Ortskenntnis-Karte, 6 Ansichten, Filter (Gebiet/Bezirk, Stufen, fällig, wenige Daten), Statistik, Bezirksübersicht, Straßendetail, Trainingsstarts, Vorschlag | `pages/HeatmapPage.tsx`, `stats/knowledge.ts` |
| 3 Lernsystem | Fehlerarten (13), Fehler → passende Übungsform, Kompetenzprofil inkl. langfristiger Erinnerung | `learning/service.ts`, `learning/planner.ts`, `pages/ProgressPage.tsx` |
| 4 Netzverständnis | Nähe, Querstraße zwischen A und B, verbindende Straße, aus dem Bezirk hinaus, Umfeld einer Kreuzung, Straßen eines Bezirks, Hauptachsen; Mehrfachauswahl | `tasks/networkTasks.ts` |
| 5 Simulation | Stufen 1–7: Identifikation (3 Hilfestufen), Einordnung ohne Kompass, Vorausschau inkl. Abbiegen, Orientierung ohne Karte, Route im Kopf, Streckenverfolgung, schwere Stufe (gesperrt bis Grundlage) | `modules/SimStageRunner.tsx`, `tasks/track.ts` |
| 6 Tagestraining | adaptive Anteile, geografischer Schwerpunkt, Begründungen, Einsteiger-Pfad | `learning/planner.ts`, `components/SessionRunner.tsx` |
| 7 Routen | Straßenfolge planen, Bezirk → Bezirk, Routen vergleichen, Korridor-Bewertung (Parallelstraßen zählen) | `routing/sequence.ts`, `routing/evaluate.ts`, `modules/MentalRouteRunner.tsx`, `modules/RouteCompareRunner.tsx` |
| 9 Gebiete | Straßen antippen, per Name, entlang einer Route; „Angezeigte als Gebiet speichern“ aus der Heatmap | `pages/AreasPage.tsx`, `data/areas.ts` |
| 8 QS | 55 Unit-Tests, 46 Browser-Tests (Smartphone + Desktop), Demo-Backup für Tests | `tests/` |

## 5. Risiken und wie sie behandelt wurden

| Risiko | Maßnahme |
|---|---|
| Lernstand geht beim Update verloren | IndexedDB-Schema unverändert (Version 1); nur neue optionale Felder |
| Alte Backups nicht mehr lesbar | Format unverändert; Test „Backup einspielen“ + Heatmap mit Demo-Backup |
| Heatmap zu langsam | Kenntnis wird einmal je Seitenaufruf berechnet, Karte zeichnet je Stufe eine Ebene |
| Falsche Lerninhalte durch Datenfehler | Aufgaben nur bei eindeutiger Antwort; Datenhinweise im Straßendetail (Namensvetter, sehr kurz, keine Kfz-Freigabe, Sackgasse, mehrere Bezirke) |
| Offline | keine neuen Online-Dienste; alles Neue läuft lokal |
| Gefundener Fehler | Auswahl/Eingaben gingen verloren, wenn die Karte nach dem ersten Antippen fertig lud → behoben |

## 6. Grenzen / mögliche nächste Schritte

* Heatmap-Bewertung je Straße (alle Abschnitte gleich gefärbt), nicht je Abschnitt.
* Stufe 1–3 nutzen Luftbild; Straßenfotos nur mit Mapillary-Token zahlreich.
* Routenzeiten bleiben Schätzungen (keine Ampeln/Verkehr).
