import { useEffect, useState } from 'react';
import { useDataset } from '../data/useDataset';
import { clearErrorLog, readErrorLog, type ErrorEntry } from '../storage/errorLog';
import { Card, Loading } from '../components/ui';
import { Page } from '../components/Layout';

export function HelpPage() {
  const { ds } = useDataset();
  return (
    <Page title="Hilfe & Daten">
      <Card title="Kurzanleitung">
        <ol>
          <li><strong>Tagestraining</strong> (Startseite): adaptiver Mix aus Wiederholungen, Schwächen, neuen Straßen, Zusammenhängen, Route/Simulation – jeder Schritt mit Begründung. Unterbrechen jederzeit möglich: andere Menüpunkte, Neuladen oder geschlossener Tab kosten keinen Fortschritt („Tagestraining fortsetzen“); bereits gewertete Antworten zählen nie doppelt.</li>
          <li><strong>Nachbarstraßen</strong> (Training → Lernen): dicht beieinanderliegende, leicht verwechselbare Straßen eines kleinen Bereichs – erst finden, dann unter ihren Nachbarn erkennen. Bereich automatisch oder per Tipp auf die Karte, Nähe einstellbar.</li>
          <li><strong>Karte</strong> (Ortskenntnis): Heatmap deines Wissens je Straße; Straße antippen für Details und gezieltes Training. Grau = untrainiert, gestrichelt = wenige Daten.</li>
          <li><strong>Straßenquiz</strong>: Straßenname lesen, auf der unbeschrifteten Karte antippen. Zoomen/Verschieben ist erlaubt.</li>
          <li><strong>Route</strong>: Start (grün) und Ziel (rot) verbinden. Beim Zeichnen schaltet der Knopf unten zwischen „Zeichnen“ und „Karte bewegen“ um.</li>
          <li><strong>Simulation</strong>: unbekannter Startpunkt im Luftbild (oder Straßenfoto), in Fahrtrichtung (FR) gedreht – Straße erkennen, Lage bestimmen, dann ein genanntes Ziel auf der Karte suchen und die Route zeichnen. Die Streckenverfolgung beschreibt den Weg nach Kreuzungen und Einmündungen („Nimm die dritte Straße rechts“).</li>
          <li><strong>Navigationssimulation</strong> (Simulation): Zielstraße nur als Name – an jeder Kreuzung die Richtung wählen. Die acht Himmelsrichtungen stehen immer am selben Platz (Norden oben, Osten rechts …), nicht vorhandene sind grau; wählbar auch gegen Einbahnstraßen/Abbiegeverbote der Kartendaten (mit ⚠ markiert, kein Fehler); Wenden jederzeit; Luftbild umschaltbar; „Sonstiges“: geradeaus bis Straße X, über n Kreuzungen, zurück, Tipps, Rückgängig. Bewertet gegen die kürzeste erlaubte Strecke.</li>
          <li><strong>Trainingsgebiete</strong>: Bezirke kombinieren oder einen eigenen Umriss ziehen; das gewählte Gebiet gilt verbindlich für alle Trainings, Antwortoptionen, Statistiken und die Prognose. Eine Straße gehört dazu, wenn mind. ein Viertel ihrer Länge im Gebiet liegt.</li>
          <li><strong>Kreuzungen</strong> und <strong>Stadtbezirke</strong>: gezieltes Training des Straßennetzes.</li>
          <li><strong>Straße unbekannt?</strong> „Hinweise zur Lage“ (Navigation, Routen, Route im Kopf) zeigt einzeln Bezirk, Art, Verlauf, Nachbarstraßen, Kreuzungen, Anfang und Ende – aus den Kartendaten berechnet, je Hinweis −3 %.</li>
          <li><strong>Texte einklappen</strong>: Der Pfeil an Aufgabe, Lösung und Hinweisen macht daraus eine schmale Leiste – mehr Karte. Gilt für alle Übungen, die Aufgabe läuft weiter.</li>
          <li><strong>Karte</strong>: Doppeltipp vergrößert (ohne zu antworten), Zwei-Finger-Tipp verkleinert, doppeltippen-halten-ziehen: hoch = vergrößern. Drehen mit zwei Fingern; die rote Spitze des Nordpfeils oben rechts zeigt immer nach Norden, Antippen stellt Norden wieder nach oben.</li>
          <li><strong>Luftbild mit Straßen</strong>: das Straßennetz liegt als feine Linien über dem Luftbild (ohne Namen); abschaltbar in den Einstellungen.</li>
          <li><strong>Antworten und Karte</strong>: Antworten und Rückmeldungen stehen unter der Karte (Querformat/PC: daneben) und verdecken sie nie. <strong>Vollbild</strong>: Schaltfläche mit den vier Ecken oben links auf der Karte (Zurück-Taste/Esc beendet). Aufgabe, Eingaben und Kartenausschnitt bleiben erhalten. Bedienhinweise lassen sich mit „×“ oder in den Einstellungen ausblenden.</li>
          <li><strong>Tipps</strong> (💡): gestufte Hilfen je Aufgabe, jeder Tipp kostet 10–25 % (höchstens 50 %). Mit Tipp gelöst zählt nicht als „gefestigt“. <strong>Lange drücken</strong> markiert die Aufgabe als „unbekannt“ – sie kommt später noch einmal.</li>
          <li><strong>Zurückblättern</strong>: ‹ 1 2 3 › über der Frage. Bei „Auswertung am Ende“ (Start-Einstellungen) bleiben Antworten bis zur Auswertung änderbar.</li>
          <li><strong>Straßenfoto falsch zugeordnet?</strong> Nach der Aufgabe „Korrigieren“ oder unter Einstellungen → „Straßenfotos prüfen“.</li>
          <li><strong>Unterbrechen</strong>: Jedes Training wird laufend gespeichert und nach Neuladen, geschlossenem Tab oder Menüwechsel an derselben Stelle fortgesetzt („Laufende Trainings“ auf der Startseite). „Beenden“ schließt einen Durchgang bewusst ab. Neue App-Versionen werden angeboten statt die App neu zu laden.</li>
          <li><strong>Datensicherung</strong>: automatisch nach jeder Änderung auf dem Gerät; zusätzlich in eine selbst gewählte Datei (Einstellungen → Datensicherung → „Sicherungsdatei wählen“), die immer überschrieben wird. Der Status steht auf der Startseite. Eine vorhandene (alte) Sicherungsdatei lässt sich verknüpfen: ihr Inhalt wird übernommen, danach wird sie automatisch aktualisiert. Wiederherstellen: Einstellungen → Datensicherung → „Wiederherstellen …“.</li>
          <li><strong>Trainingsserie</strong> (Flamme auf der Startseite): Tage in Folge mit mind. 5 Antworten; die Flamme leuchtet, sobald du heute genug geübt hast.</li>
          <li><strong>Lernprognose</strong> (Startseite): wann alle Straßen des Trainingsgebiets gefestigt sind – aus deinem Netto-Lerntempo der letzten 14 Tage, mit Spanne. Bei zu wenig Daten steht dort ehrlich, was noch fehlt.</li>
        </ol>
      </Card>
      <Card title="Datenquelle">
        {!ds ? (
          <Loading />
        ) : (
          <>
            <p>
              Straßennetz und Stadtbezirke: <strong>OpenStreetMap</strong> – {ds.meta.attribution}. Datenstand: {ds.meta.osmDataTimestamp ? new Date(ds.meta.osmDataTimestamp).toLocaleDateString('de-DE') : 'unbekannt'} ({ds.meta.source}), aufbereitet am {new Date(ds.meta.builtAt).toLocaleDateString('de-DE')}.
            </p>
            <table className="table">
              <tbody>
                <tr><td>Straßen (Lernobjekte)</td><td className="num">{ds.streets.length}</td></tr>
                <tr><td>Straßenabschnitte</td><td className="num">{ds.edges.length}</td></tr>
                <tr><td>Kreuzungen</td><td className="num">{ds.intersections.length}</td></tr>
                <tr><td>Stadtbezirke</td><td className="num">{ds.districts.length}</td></tr>
                <tr><td>Gleichnamige Straßen an mehreren Orten</td><td className="num">{String(ds.meta.report.duplicateNames ?? '–')}</td></tr>
              </tbody>
            </table>
            {ds.meta.report.warnings.length > 0 && (
              <ul className="muted small">
                {ds.meta.report.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </Card>
      <Card title="Externe Dienste">
        <ul>
          <li><strong>Geobasis NRW</strong> (www.wmts.nrw.de): Luftbilder (Digitale Orthophotos), kostenlos, ohne Schlüssel, Lizenz „Datenlizenz Deutschland – Zero“. Abgerufen werden die angesehenen Bildausschnitte.</li>
          <li><strong>Panoramax</strong> (api.panoramax.xyz) – für Straßenfotos ohne Token: freie Fotos (CC BY-SA), in Bielefeld bisher wenige. Beim Suchen wird der Kartenausschnitt bzw. Startort übertragen.</li>
          <li><strong>OpenFreeMap</strong> (tiles.openfreemap.org): Hintergrundkarte, kostenlos, ohne Schlüssel. Beim Laden werden Kartenausschnitte abgefragt (dabei sieht der Dienst deine IP-Adresse). Abschaltbar über „Offline-Karte“.</li>
          <li><strong>Mapillary</strong> (graph.mapillary.com) – nur wenn du einen Token einträgst: Straßenbilder für die Simulation, kostenlos, Bilder unter CC BY-SA. Verwendet werden nur Bilder mit berechneter Blickrichtung (keine 360°-Panoramen).</li>
          <li><strong>Straße des Tages</strong>: Namensherkunft aus OpenStreetMap (name:etymology) und Wikidata (CC0) – Lebensdaten, Orte, Tätigkeit; optional Kurzfassungen aus der deutschen Wikipedia (CC BY-SA 4.0) –, einmalig beim Erstellen der App abgerufen und mitgeliefert – die App selbst fragt diese Dienste nicht ab (nur die Quellen-Links öffnen sie). „Unsicher“ heißt: nur über den gleichen Namen zugeordnet.</li>
          <li>Routing, Map-Matching, Bewertung und Lernsystem laufen vollständig auf deinem Gerät. Es gibt keinen BI-SIM-Server und kein Konto.</li>
        </ul>
      </Card>
      <Card title="Grenzen">
        <ul className="small">
          <li>Datenqualität entspricht OpenStreetMap. Routing berücksichtigt Einbahnstraßen und die in OSM erfassten Abbiegeverbote (an Knoten); Wenden nur in Sackgassen.</li>
          <li>Fahrzeiten sind grobe Schätzungen aus Tempolimits, ohne Ampeln und Verkehr.</li>
          <li>Lagehinweise nennen nur, was sich aus dem Straßennetz eindeutig ergibt (z. B. „zwischen A und B“ nicht bei sehr langen Straßen). Als bekannte Orte sind rund 110 Bahnhöfe, Krankenhäuser, Museen, Parks usw. aus OpenStreetMap hinterlegt.</li>
          <li>Adressen (Hausnummern) sind nicht enthalten – Start und Ziel sind Kreuzungen oder Straßenpunkte.</li>
          <li>Offline funktionieren Training und Offline-Karte; die Online-Hintergrundkarte nur für bereits angesehene Ausschnitte, Straßenbilder gar nicht.</li>
          <li>Kleinere Stadtteile sind in OSM für Bielefeld nicht flächendeckend erfasst. Eigene Gebiete (z. B. dein Alltagsgebiet) lassen sich unter „Trainingsgebiete“ aus Bezirken und gezeichneten Umrissen zusammenstellen.</li>
        </ul>
      </Card>
      <ErrorLogCard />
      <p className="muted small">BI-SIM ist ein persönliches Trainingsprojekt und verwendet ausschließlich öffentlich verfügbare Daten. Version {typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '–'}.</p>
    </Page>
  );
}

/** Fehlerprotokoll dieses Geräts (ohne Lerndaten) – zum Nachvollziehen und Weitergeben */
function ErrorLogCard() {
  const [list, setList] = useState<ErrorEntry[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    readErrorLog().then(setList).catch(() => setList([]));
  }, []);
  const text = (list ?? [])
    .map((e) => `${new Date(e.ts).toLocaleString('de-DE')} · v${e.app ?? '?'} · ${e.url ?? ''}\n${e.where}: ${e.message}${e.stack ? `\n${e.stack}` : ''}`)
    .join('\n\n');
  return (
    <Card title="Fehlerprotokoll">
      {list === null ? (
        <Loading />
      ) : list.length === 0 ? (
        <p className="muted small" data-testid="error-log-empty">
          Keine Fehler protokolliert.
        </p>
      ) : (
        <>
          <p className="muted small">
            {list.length} Einträge auf diesem Gerät (ohne Lerndaten). Bei Problemen kannst du das Protokoll kopieren und weitergeben.
          </p>
          <pre className="error-log" data-testid="error-log">
            {[...list]
              .reverse()
              .slice(0, 10)
              .map((e) => `${new Date(e.ts).toLocaleString('de-DE')} – ${e.where}: ${e.message}`)
              .join('\n')}
          </pre>
          <div className="row wrap">
            <button
              type="button"
              className="btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(text);
                  setMsg('Kopiert.');
                } catch {
                  setMsg('Kopieren nicht möglich – bitte den Text oben markieren.');
                }
              }}
            >
              Protokoll kopieren
            </button>
            <button
              type="button"
              className="link-btn small"
              onClick={async () => {
                await clearErrorLog();
                setList([]);
              }}
            >
              Leeren
            </button>
          </div>
          {msg && <p className="muted small">{msg}</p>}
        </>
      )}
    </Card>
  );
}
