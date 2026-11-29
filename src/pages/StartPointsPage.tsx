import { useEffect, useState } from 'react';
import { useDataset } from '../data/useDataset';
import { autoStartStreet, startNodeOf, startStreetOf, streetsAtStart, useStartPoints, type StartPoint } from '../data/startPoints';
import { placeForNode } from '../tasks/routeTasks';
import type { LngLat } from '../geo/geo';
import { MapView, type MapHandle } from '../map/MapView';
import { useSettings } from '../settings/settings';
import { Card, ErrorBox, Loading } from '../components/ui';
import { Page } from '../components/Layout';

/**
 * Eigene Startpunkte: Ausgangsort für Routenaufgaben, „Route im Kopf“ und Streckenverfolgung.
 * Gespeichert nur auf diesem Gerät.
 */
export function StartPointsPage() {
  const { ds, error } = useDataset();
  const { points, save, remove } = useStartPoints();
  const { settings, update } = useSettings();
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [draft, setDraft] = useState<{ id?: string; name: string; point: LngLat | null; street?: string | null }>({ name: 'Mein Startpunkt', point: null });
  const [msg, setMsg] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const snapped = ds && draft.point ? startNodeOf(ds, { point: draft.point }) : null;
  const place = ds && snapped !== null ? placeForNode(ds, snapped) : null;

  useEffect(() => {
    if (!handle || !ds) return;
    handle.setPoints(
      'sp',
      (points ?? []).filter((p) => p.id !== draft.id).map((p) => ({ p: p.point, color: '#1f6feb', radius: 7 })),
    );
    handle.setLabels('sp', (points ?? []).filter((p) => p.id !== draft.id).map((p) => ({ p: p.point, text: p.name, tone: 'info' as const })));
    if (draft.point) {
      handle.setPoints('draft', [{ p: draft.point, color: '#e8590c', radius: 9 }, ...(snapped !== null ? [{ p: ds.nodes[snapped], color: '#2f9e44', radius: 6 }] : [])]);
    } else handle.clear('draft');
  }, [handle, ds, points, draft, snapped]);

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !points) return <Loading />;

  const useGps = () => {
    if (!navigator.geolocation) return setMsg('Dieses Gerät/dieser Browser unterstützt keine Standortabfrage.');
    setLocating(true);
    setMsg(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const p: LngLat = [pos.coords.longitude, pos.coords.latitude];
        if (!ds.cityPolys || ds.districtOf(p) === null) setMsg('Dein Standort liegt außerhalb von Bielefeld bzw. der Stadtbezirke – bitte auf der Karte tippen.');
        setDraft((d) => ({ ...d, point: p }));
        handle?.map.flyTo({ center: p, zoom: 16 });
      },
      (e) => {
        setLocating(false);
        setMsg(e.code === 1 ? 'Standortzugriff wurde nicht erlaubt. Tippe stattdessen auf die Karte.' : 'Standort konnte nicht bestimmt werden. Tippe stattdessen auf die Karte.');
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };

  const doSave = async () => {
    if (!draft.point || snapped === null) return setMsg('Bitte zuerst den Ort auf der Karte antippen.');
    const sp: StartPoint = { id: draft.id ?? `s${Date.now().toString(36)}`, name: draft.name.trim() || 'Mein Startpunkt', point: draft.point, created: points.find((p) => p.id === draft.id)?.created ?? Date.now(), ...(draft.street !== undefined ? { street: draft.street } : {}) };
    await save(sp);
    update({ startPointId: sp.id });
    setDraft({ name: 'Mein Startpunkt', point: null });
    setMsg(`„${sp.name}“ gespeichert und als Start ausgewählt.`);
  };

  return (
    <Page title="Startpunkte">
      <p className="muted">
        Ein eigener Startpunkt ist ein fester Ausgangsort. Routenaufgaben, „Route im Kopf“ und die Streckenverfolgung können dort beginnen. Der Startpunkt wird <strong>nur auf diesem Gerät</strong> gespeichert und nirgends hochgeladen (nur in deinem eigenen Backup enthalten).
      </p>
      {msg && (
        <p className="notice" role="status">
          {msg}
        </p>
      )}
      {points.length > 0 && (
        <Card title="Gespeicherte Startpunkte">
          <ul className="street-list">
            {points.map((p) => {
              const n = startNodeOf(ds, p);
              return (
                <li key={p.id} className="row wrap sp-row">
                  <span className="grow">
                    <strong>{p.name}</strong>
                    {settings.startPointId === p.id && <span className="pill"> ausgewählt</span>}
                    <br />
                    <span className="muted small">{n !== null ? `nächster Straßenknoten: ${placeForNode(ds, n).label}` : 'kein befahrbarer Straßenknoten in der Nähe'}</span>
                    <br />
                    <span className="muted small" data-testid="sp-street">
                      Startstraße (Route im Kopf): {startStreetOf(ds, p) ?? 'keine Vorbelegung'}
                      {p.street === undefined && startStreetOf(ds, p) ? ' (automatisch)' : ''}
                    </span>
                  </span>
                  {settings.startPointId !== p.id && (
                    <button type="button" className="btn" onClick={() => update({ startPointId: p.id })}>
                      Auswählen
                    </button>
                  )}
                  <button type="button" className="btn" onClick={() => setDraft({ id: p.id, name: p.name, point: p.point, street: p.street })}>
                    Ändern
                  </button>
                  <button
                    type="button"
                    className="btn danger"
                    onClick={async () => {
                      if (!confirm(`Startpunkt „${p.name}“ löschen?`)) return;
                      if (settings.startPointId === p.id) update({ startPointId: '' });
                      await remove(p.id);
                    }}
                  >
                    Löschen
                  </button>
                </li>
              );
            })}
          </ul>
          <label className="check">
            <input type="checkbox" checked={settings.dailyFromStart} onChange={(e) => update({ dailyFromStart: e.target.checked })} data-testid="daily-from-start" /> Routen im Tagestraining vom ausgewählten Startpunkt beginnen
          </label>
        </Card>
      )}
      <Card title={draft.id ? 'Startpunkt ändern' : 'Neuer Startpunkt'}>
        <label className="field">
          <span>Name (frei wählbar)</span>
          <input type="text" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} data-testid="sp-name" />
        </label>
        <div className="row wrap">
          <button type="button" className="btn" onClick={useGps} disabled={locating}>
            {locating ? 'Bestimme Standort …' : 'Aktuellen Standort verwenden'}
          </button>
          <span className="muted small">oder den Ort auf der Karte antippen</span>
        </div>
        <div className="area-map">
          <MapView ds={ds} onReady={setHandle} onClick={(p) => setDraft((d) => ({ ...d, point: p }))} className="inline-map" />
        </div>
        {place && <p className="small">Aufgaben starten an: <strong>{place.label}</strong> (nächster befahrbarer Straßenknoten, grün)</p>}
        {draft.point && (
          <label className="field">
            <span>Startstraße bei „Route im Kopf“ (wird als erste Straße vorausgefüllt, jederzeit änderbar)</span>
            <select
              value={draft.street === undefined ? '__auto' : draft.street === null ? '__none' : draft.street}
              onChange={(e) => setDraft((d) => ({ ...d, street: e.target.value === '__auto' ? undefined : e.target.value === '__none' ? null : e.target.value }))}
              data-testid="sp-street-select"
            >
              <option value="__auto">Automatisch: {autoStartStreet(ds, { point: draft.point }) ?? '–'} (Straße am Startpunkt)</option>
              {streetsAtStart(ds, { point: draft.point }).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
              {draft.street && !streetsAtStart(ds, { point: draft.point }).includes(draft.street) && <option value={draft.street}>{draft.street}</option>}
              <option value="__none">Keine Vorbelegung</option>
            </select>
          </label>
        )}
        <button type="button" className="btn primary big" onClick={doSave} disabled={!draft.point} data-testid="sp-save">
          Speichern
        </button>
      </Card>
    </Page>
  );
}
