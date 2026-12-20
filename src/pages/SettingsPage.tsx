import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useSettings } from '../settings/settings';
import { Card, Segmented } from '../components/ui';
import { Page } from '../components/Layout';
import { MapillaryProvider } from '../streetview/provider';
import { BackupPanel } from '../components/BackupPanel';
import { backupManager } from '../storage/backup';

export function SettingsPage() {
  const { settings, update } = useSettings();
  const [msg, setMsg] = useState<string | null>(null);
  const [tokenState, setTokenState] = useState<string | null>(null);
  const testToken = async () => {
    setTokenState('Prüfe …');
    try {
      const p = new MapillaryProvider(settings.mapillaryToken);
      if (!p.isConfigured()) return setTokenState('Der Token muss mit „MLY|“ beginnen.');
      const img = await p.findNear([8.5325, 52.0217], 150);
      setTokenState(img ? 'Token funktioniert – Bilder in Bielefeld gefunden.' : 'Token angenommen, aber hier wurden keine Bilder gefunden.');
    } catch (e) {
      setTokenState((e as Error).message);
    }
  };

  return (
    <Page title="Einstellungen">
      {msg && (
        <p className="notice" role="status">
          {msg}
        </p>
      )}
      <Card title="Darstellung">
        <div className="field">
          <span>Farbschema</span>
          <Segmented ariaLabel="Farbschema" value={settings.theme} onChange={(v) => update({ theme: v })} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Hell' }, { value: 'dark', label: 'Dunkel' }]} />
        </div>
        <div className="field">
          <span>Basiskarte</span>
          <Segmented
            ariaLabel="Basiskarte"
            value={settings.basemap}
            onChange={(v) => update({ basemap: v })}
            options={[
              { value: 'auto', label: 'Automatisch' },
              { value: 'online', label: 'Online-Karte' },
              { value: 'offline', label: 'Offline-Karte' },
            ]}
          />
          <p className="muted small">Online: detaillierte Karte von OpenFreeMap (Gebäude, Wald, Gewässer), alle Beschriftungen entfernt. Offline: nur die mitgelieferten Straßen und Bezirksgrenzen – funktioniert ohne Internet.</p>
        </div>
        <div className="field" id="gesten">
          <span>Bedienung der Karte</span>
          <p className="muted small">
            Verschieben: ein Finger · Zoomen: zwei Finger auseinander/zusammen oder <strong>doppelt tippen</strong> (vergrößert an der getippten Stelle) · Drehen: zwei Finger drehen (PC: rechte Maustaste ziehen) · Norden oben: Kompass rechts oben antippen ·
            Vollbild: Knopf oben links. Doppeltippen und Kartengesten lösen nie eine Antwort aus.
          </p>
          <label className="check">
            <input type="checkbox" checked={settings.zoomDragUp} onChange={(e) => update({ zoomDragUp: e.target.checked })} data-testid="zoom-drag-up" /> Ein-Finger-Zoom: doppelt tippen, halten und <strong>nach oben ziehen = vergrößern</strong> (nach unten = verkleinern)
          </label>
          <p className="muted small">Ausgeschaltet gilt die umgekehrte Richtung (wie bei Google Maps: nach unten ziehen vergrößert).</p>
        </div>
        <div className="field">
          <span>Standard-Ansicht der Trainingskarten</span>
          <Segmented ariaLabel="Kartenansicht" value={settings.imagery ? 'luft' : 'karte'} onChange={(v) => update({ imagery: v === 'luft' })} options={[{ value: 'luft', label: 'Luftbild' }, { value: 'karte', label: 'Karte' }]} />
          <p className="muted small">Gilt für Quiz, Kreuzungen, Routen und Simulation. Auf jeder Karte oben links umschaltbar – die letzte Wahl wird gemerkt. Luftbilder: Geobasis NRW, benötigen Internet.</p>
        </div>
        <label className="check">
          <input type="checkbox" checked={settings.imageryRoads} onChange={(e) => update({ imageryRoads: e.target.checked })} data-testid="imagery-roads" /> Straßen über dem Luftbild einzeichnen
        </label>
        <p className="muted small">Das Luftbild bleibt Hintergrund, das Straßennetz liegt als feine Linien darüber (ohne Namen) – erleichtert die Zuordnung von Kreuzungen und Straßenverläufen.</p>
        <label className="check">
          <input type="checkbox" checked={settings.labelKnown} onChange={(e) => update({ labelKnown: e.target.checked })} /> Straßen, deren Lage ich sicher kenne (Straßenerkennung „gefestigt“), auf den Karten beschriften
        </label>
        <p className="muted small">Die Beschriftung verschwindet automatisch, wenn eine Straße den Status verliert. Straßen, nach denen gerade gefragt wird, werden nie beschriftet.</p>
        <label className="check">
          <input type="checkbox" checked={settings.showDistrictBorders} onChange={(e) => update({ showDistrictBorders: e.target.checked })} /> Stadtbezirksgrenzen auf der Karte zeigen
        </label>
      </Card>
      <Card title="Training">
        <div className="field">
          <span>Bedenkzeit vor der Auswertung (Rückgängig)</span>
          <Segmented ariaLabel="Bedenkzeit" value={String(settings.undoDelay)} onChange={(v) => update({ undoDelay: Number(v) })} options={[{ value: '0', label: 'aus' }, { value: '1500', label: '1,5 s' }, { value: '2500', label: '2,5 s' }, { value: '4000', label: '4 s' }]} />
          <p className="muted small">Nach dem Antippen einer Antwort oder Kartenstelle bleibt kurz Zeit für „Rückgängig“ oder eine andere Wahl. Die Antwortzeit wird ab dem Antippen gemessen.</p>
        </div>
        <div className="field">
          <span>Auswertung bei Aufgabenserien</span>
          <Segmented ariaLabel="Auswertung" value={settings.seriesFeedback} onChange={(v) => update({ seriesFeedback: v })} options={[{ value: 'sofort', label: 'Nach jeder Aufgabe' }, { value: 'ende', label: 'Am Ende (änderbar)' }]} />
          <p className="muted small">Zurückblättern ist immer möglich. „Nach jeder Aufgabe“: Lösung sofort, danach nur noch ansehen. „Am Ende“: Antworten bleiben bis zur Auswertung der Serie änderbar; jede Aufgabe wird genau einmal gewertet.</p>
        </div>
        <label className="check">
          <input type="checkbox" checked={settings.tipsEnabled} onChange={(e) => update({ tipsEnabled: e.target.checked })} data-testid="tips-enabled" /> Tipps während der Aufgaben anbieten
        </label>
        <p className="muted small">Jeder Tipp kostet 10–25 % der Punkte (höchstens 50 % je Aufgabe). Mit Tipp gelöste Aufgaben zählen nicht als „selbstständig gelöst“ – für „gefestigt“ ist eine Lösung ohne Tipp nötig.</p>
        <p className="muted small">Tipp-Knopf <strong>ca. 1 Sekunde gedrückt halten</strong>: Die Straße wird als „unbekannt“ markiert, die Lösung gezeigt und die Aufgabe nach einigen anderen Aufgaben wiederholt.</p>
        <div className="field">
          <span>Nach der Rückmeldung automatisch weiter</span>
          <Segmented ariaLabel="Automatisch weiter" value={String(settings.autoNext)} onChange={(v) => update({ autoNext: Number(v) })} options={[{ value: '0', label: 'aus' }, { value: '4', label: '4 s' }, { value: '6', label: '6 s' }, { value: '10', label: '10 s' }]} />
          <p className="muted small">Gilt für Aufgabenserien mit Auswertung „Nach jeder Aufgabe“ (z. B. Nachbarstraßen, Quiz). Antippen der Rückmeldung hält den Countdown an; „Nächste Aufgabe“ geht sofort weiter.</p>
        </div>
        <label className="check">
          <input type="checkbox" checked={settings.streak} onChange={(e) => update({ streak: e.target.checked })} data-testid="show-streak" /> Trainingsserie (Flamme) auf der Startseite zeigen
        </label>
        <p className="muted small">Ein Tag zählt, wenn du an ihm mindestens 5 Aufgaben beantwortest (Routen und Simulation zählen dreifach). Ein ausgelassener Tag beendet die Serie.</p>
        <label className="check">
          <input type="checkbox" checked={settings.resumeOnStart} onChange={(e) => update({ resumeOnStart: e.target.checked })} data-testid="resume-on-start" /> Beim Öffnen der App das zuletzt unterbrochene Training direkt fortsetzen (bis 4 Stunden danach)
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.showHints} onChange={(e) => update({ showHints: e.target.checked })} data-testid="show-hints" /> Bedienhinweise in den Aufgaben anzeigen (z. B. „Tippe auf die Karte, wo du die Straße vermutest …“)
        </label>
        <p className="muted small">Ausgeblendete Hinweise schaffen mehr Platz für die Karte. Einzelne Hinweise lassen sich auch direkt mit „×“ ausblenden.</p>
        <label className="field">
          <span>Dauer des Tagestrainings</span>
          <select value={settings.dailyMinutes} onChange={(e) => update({ dailyMinutes: Number(e.target.value) })}>
            {[8, 12, 15, 20].map((m) => (
              <option key={m} value={m}>
                ca. {m} Minuten
              </option>
            ))}
          </select>
        </label>
      </Card>
      <Card title="Straßenfotos (optional)">
        <div id="streetview" />
        <div className="field">
          <span>Fotoquelle für die Simulation</span>
          <Segmented
            ariaLabel="Fotoquelle"
            value={settings.photoSource}
            onChange={(v) => update({ photoSource: v })}
            options={[
              { value: 'auto', label: 'Automatisch' },
              { value: 'mapillary', label: 'Mapillary' },
              { value: 'panoramax', label: 'Panoramax' },
              { value: 'none', label: 'Keine' },
            ]}
          />
          <p className="muted small">Automatisch: Mapillary, wenn ein Token eingetragen ist, sonst Panoramax (frei, ohne Anmeldung, in Bielefeld bisher nur wenige Bilder). Ohne Foto dient das Luftbild zur Orientierung.</p>
        </div>
        <p className="muted small">
          Für Straßenbilder in der Simulation wird <strong>Mapillary</strong> genutzt (kostenlos). Du brauchst dafür einen eigenen Client-Token: auf mapillary.com anmelden → Dashboard → Developers → „Register application“ → den <em>Client Token</em> (beginnt mit „MLY|“) hier einfügen. Der Token wird nur lokal in diesem Browser gespeichert. Beim Abruf wird dein ungefährer Trainingsort an Mapillary übertragen.
        </p>
        <label className="field">
          <span>Mapillary-Client-Token</span>
          <input type="password" autoComplete="off" value={settings.mapillaryToken} placeholder="MLY|…" onChange={(e) => update({ mapillaryToken: e.target.value })} />
        </label>
        <div className="row">
          <button type="button" className="btn" onClick={testToken} disabled={!settings.mapillaryToken}>
            Token testen
          </button>
          {tokenState && <span className="muted small">{tokenState}</span>}
        </div>
        <p className="muted small">Google Street View ist nicht eingebunden: Es erfordert ein Google-Cloud-Konto mit hinterlegter Zahlungsart und hat strengere Nutzungsbedingungen.</p>
        <p className="small">
          <Link to="/bilder" data-testid="link-images">Straßenfotos prüfen und Zuordnungen korrigieren</Link>
        </p>
      </Card>
      <Card title="Datensicherung">
        <div id="backup" />
        <BackupPanel />
      </Card>
      <Card title="Daten löschen">
        <p className="muted small">Löscht den gesamten Lernstand auf diesem Gerät. Vorher wird automatisch eine Rückfallkopie angelegt (Wiederherstellen → „Stand vor der letzten Wiederherstellung/Löschung“).</p>
        <button
          type="button"
          className="btn danger"
          onClick={async () => {
            if (confirm('Wirklich den gesamten Lernstand löschen? Eine Rückfallkopie bleibt auf diesem Gerät erhalten.')) {
              await backupManager.clearAllSafely();
              setMsg('Alle Daten gelöscht.');
              setTimeout(() => location.reload(), 800);
            }
          }}
        >
          Alles löschen
        </button>
      </Card>
    </Page>
  );
}
