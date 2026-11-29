import { useEffect, useMemo, useState } from 'react';
import type { Dataset } from '../data/dataset';
import { formatDistance, haversine, type LngLat } from '../geo/geo';
import { correctionMap, imageKey, previewCorrection, removeCorrection, saveCorrection, SUB_LABEL, type ImageCorrection, type ImageProvider, type ReevalChange } from '../learning/corrections';
import { invalidateKnownStreets } from '../map/useKnownLabels';
import { MapView, type MapHandle } from '../map/MapView';

export interface ImageInfo {
  provider?: ImageProvider;
  id: string;
  url?: string;
  link?: string;
  point: LngLat;
  heading: number | null;
  /** Straße, der das Foto zugeordnet war */
  streetId?: string;
}

/**
 * Korrektur der Bildzuordnung: tatsächlichen Aufnahmeort auf der Karte antippen und/oder die richtige Straße wählen,
 * optional falsche Blickrichtung oder „Bild unbrauchbar“ markieren. Vor dem Speichern zeigt eine Vorschau,
 * welche Lernereignisse wie neu bewertet werden.
 */
export function ImageCorrectionPanel({ ds, image, onClose, onSaved }: { ds: Dataset; image: ImageInfo; onClose: () => void; onSaved?: (c: ImageCorrection | null) => void }) {
  const key = imageKey(image.provider, image.id);
  const orig = image.streetId ? ds.streets.find((s) => s.id === image.streetId) : undefined;
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [point, setPoint] = useState<LngLat | null>(null);
  const [streetId, setStreetId] = useState<string>('');
  const [headingWrong, setHeadingWrong] = useState(false);
  const [unusable, setUnusable] = useState(false);
  const [reevaluate, setReevaluate] = useState(true);
  const [existing, setExisting] = useState<ImageCorrection | null>(null);
  const [preview, setPreview] = useState<ReevalChange[] | null>(null);
  const [saved, setSaved] = useState<ImageCorrection | null>(null);
  const [busy, setBusy] = useState(false);

  // vorhandene Korrektur laden
  useEffect(() => {
    correctionMap().then((m) => {
      const c = m.get(key) ?? null;
      setExisting(c);
      if (c) {
        setPoint(c.corrected.point ?? null);
        setStreetId(c.corrected.streetId ?? '');
        setHeadingWrong(!!c.corrected.headingWrong);
        setUnusable(!!c.corrected.unusable);
        setReevaluate(c.reevaluate);
      }
    });
  }, [key]);

  // Straßen in der Nähe des Aufnahmeorts (Auswahlliste)
  const nearby = useMemo(() => {
    const ref = point ?? image.point;
    const seen = new Map<number, number>();
    for (const n of ds.edgesNear(ref, 300, (e) => e.street >= 0)) if (!seen.has(n.edge.street)) seen.set(n.edge.street, n.dist);
    return [...seen.entries()].sort((a, b) => a[1] - b[1]).slice(0, 14).map(([i, d]) => ({ s: ds.streets[i], d }));
  }, [ds, image.point, point]);

  // Antippen: Aufnahmeort setzen, Straße automatisch zuordnen (nächste benannte Straße ≤ 60 m)
  const onMapClick = (p: LngLat) => {
    setPoint(p);
    const n = ds.edgesNear(p, 60, (e) => e.street >= 0)[0];
    if (n) setStreetId(ds.streets[n.edge.street].id);
  };

  const chosen = streetId ? ds.streets.find((s) => s.id === streetId) : undefined;
  // Straße ohne angetippten Ort: Aufnahmeort = nächster Punkt dieser Straße am bisherigen Ort
  const effectivePoint: LngLat | undefined = point ?? (chosen && chosen.id !== orig?.id ? ds.distanceToStreet(image.point, chosen).point : undefined);
  const draft: Omit<ImageCorrection, 'createdAt' | 'updatedAt' | 'applied'> = {
    key, provider: image.provider ?? (key.split(':')[0] as ImageProvider), imageId: image.id, link: image.link,
    original: { point: image.point, heading: image.heading, streetId: orig?.id, streetName: orig?.name },
    corrected: { point: effectivePoint, streetId: chosen && chosen.id !== orig?.id ? chosen.id : undefined, streetName: chosen && chosen.id !== orig?.id ? chosen.name : undefined, headingWrong: headingWrong || undefined, unusable: unusable || undefined },
    reevaluate,
  };
  const hasChange = !!(draft.corrected.point || draft.corrected.streetId || headingWrong || unusable);

  useEffect(() => {
    let alive = true;
    if (!hasChange) {
      setPreview([]);
      return;
    }
    previewCorrection(ds, { ...draft, createdAt: 0, updatedAt: 0 }).then((p) => alive && setPreview(p));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, hasChange, draft.corrected.point?.join(','), draft.corrected.streetId, headingWrong, unusable, reevaluate]);

  // Karte: bisherige Zuordnung (orange), Aufnahmeort laut Daten (blau), neuer Ort/Straße (grün)
  useEffect(() => {
    if (!handle) return;
    handle.setLines('orig', orig ? [{ coords: ds.streetLines(orig), color: '#e8590c', width: 5, casing: true }] : []);
    handle.setLines('new', chosen && chosen.id !== orig?.id ? [{ coords: ds.streetLines(chosen), color: '#2f9e44', width: 6, casing: true }] : []);
    handle.setPoints('pts', [{ p: image.point, color: '#1c7ed6', radius: 8 }, ...(effectivePoint ? [{ p: effectivePoint, color: '#2f9e44', radius: 9 }] : [])]);
    handle.setLabels('pts', [{ p: image.point, text: 'laut Bilddaten', tone: 'info' as const }, ...(effectivePoint ? [{ p: effectivePoint, text: 'tatsächlich', tone: 'ok' as const }] : [])]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, streetId, point?.join(',')]);
  useEffect(() => {
    handle?.map.jumpTo({ center: image.point, zoom: 17 });
  }, [handle, image.point]);

  const save = async () => {
    setBusy(true);
    const c = await saveCorrection(ds, draft);
    invalidateKnownStreets();
    setSaved(c);
    setBusy(false);
    onSaved?.(c);
  };
  const remove = async () => {
    setBusy(true);
    await removeCorrection(ds, key);
    invalidateKnownStreets();
    setBusy(false);
    setExisting(null);
    onSaved?.(null);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Bildzuordnung korrigieren" data-testid="image-correction">
      <div className="modal">
        <header className="modal-head">
          <h2>Bildzuordnung korrigieren</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen">
            ✕
          </button>
        </header>
        {saved ? (
          <div className="modal-body">
            <p className="notice" role="status">
              Korrektur gespeichert ({new Date(saved.updatedAt).toLocaleString('de-DE')}). {saved.applied?.length ? `${saved.applied.length} Lernereignis(se) neu bewertet, Lernstand neu berechnet.` : 'Keine gespeicherten Lernereignisse betroffen.'}
            </p>
            <ChangeList ds={ds} changes={saved.applied ?? []} />
            <p className="muted small">Das Bild wird künftig {unusable || headingWrong ? 'nicht mehr verwendet' : 'mit dem korrigierten Ort/der korrigierten Straße verwendet'}.</p>
            <button type="button" className="btn primary block" onClick={onClose} data-testid="corr-close">
              Fertig
            </button>
          </div>
        ) : (
          <div className="modal-body">
            {image.url && <img className="corr-thumb" src={image.url} alt="Straßenfoto" />}
            <p className="small">
              Bisher zugeordnet: <strong>{orig?.name ?? 'unbekannt'}</strong>
              {image.heading !== null && <> · Blickrichtung laut Bilddaten {Math.round(image.heading)}°</>}
              {image.link && (
                <>
                  {' '}
                  ·{' '}
                  <a href={image.link} target="_blank" rel="noopener">
                    Bild beim Anbieter
                  </a>
                </>
              )}
            </p>
            <p className="muted small">1. Tippe auf der Karte, wo das Foto tatsächlich aufgenommen wurde (blau = Ort laut Bilddaten). Die nächste Straße wird automatisch zugeordnet.</p>
            <MapView ds={ds} onReady={setHandle} onClick={onMapClick} className="inline-map corr-map" imagery maximizable={false} />
            <label className="field">
              <span>2. Richtige Straße {point && effectivePoint && <span className="muted small">({formatDistance(haversine(image.point, effectivePoint))} vom bisherigen Ort)</span>}</span>
              <select value={streetId} onChange={(e) => setStreetId(e.target.value)} data-testid="corr-street">
                <option value="">{orig ? `${orig.name} (bisher)` : '– bitte wählen –'}</option>
                {nearby
                  .filter((x) => x.s.id !== orig?.id)
                  .map((x) => (
                    <option key={x.s.id} value={x.s.id}>
                      {ds.streetLabel(x.s)} · {formatDistance(x.d)}
                    </option>
                  ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={headingWrong} onChange={(e) => setHeadingWrong(e.target.checked)} data-testid="corr-heading" /> Blickrichtung passt nicht zum Bild (Richtungsfragen werden entfernt)
            </label>
            <label className="check">
              <input type="checkbox" checked={unusable} onChange={(e) => setUnusable(e.target.checked)} /> Bild nicht mehr verwenden
            </label>
            <label className="check">
              <input type="checkbox" checked={reevaluate} onChange={(e) => setReevaluate(e.target.checked)} data-testid="corr-reeval" /> 3. Betroffene Lernereignisse neu bewerten
            </label>
            {preview && hasChange && (
              <div className="corr-preview" data-testid="corr-preview">
                <strong className="small">Vorschau:</strong>
                {preview.length ? <ChangeList ds={ds} changes={preview} /> : <p className="muted small">Keine gespeicherten Lernereignisse zu diesem Bild gefunden – gespeichert wird nur die Korrektur für die künftige Verwendung.</p>}
              </div>
            )}
            <div className="row wrap">
              <button type="button" className="btn primary grow" onClick={save} disabled={!hasChange || busy} data-testid="corr-save">
                Korrektur speichern
              </button>
              {existing && (
                <button type="button" className="btn danger" onClick={remove} disabled={busy}>
                  Korrektur entfernen
                </button>
              )}
            </div>
            {existing && <p className="muted small">Bereits korrigiert am {new Date(existing.updatedAt).toLocaleString('de-DE')} (zuerst {new Date(existing.createdAt).toLocaleDateString('de-DE')}).</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function ChangeList({ ds, changes }: { ds: Dataset; changes: ReevalChange[] }) {
  if (!changes.length) return null;
  const name = (itemId: string) => ds.streets.find((s) => s.id === itemId.replace(/^location:/, ''))?.name ?? itemId;
  return (
    <ul className="feedback-list small">
      {changes.map((c) => (
        <li key={c.ts}>
          {new Date(c.ts).toLocaleDateString('de-DE')}
          {c.stage !== undefined ? `, Stufe ${c.stage}` : ''}: {c.itemFrom !== c.itemTo ? `${name(c.itemFrom)} → ${name(c.itemTo)}` : name(c.itemFrom)} · Ergebnis {Math.round(c.scoreFrom * 100)} % → {c.scoreTo === null ? 'ungültig (keine Teilbewertung übrig)' : `${Math.round(c.scoreTo * 100)} %`}
          {c.dropped.length > 0 && <span className="muted"> · entfernt: {c.dropped.map((k) => SUB_LABEL[k] ?? k).join(', ')}</span>}
          {c.rescored.length > 0 && <span className="muted"> · neu bewertet: {c.rescored.map((k) => SUB_LABEL[k] ?? k).join(', ')}</span>}
        </li>
      ))}
    </ul>
  );
}
