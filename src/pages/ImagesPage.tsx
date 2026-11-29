import { useEffect, useState } from 'react';
import { useDataset } from '../data/useDataset';
import { guessProvider, imageKey, loadCorrections, SUB_LABEL, type ImageCorrection } from '../learning/corrections';
import { kvGet } from '../storage/db';
import type { SimHistoryEntry } from '../modules/SimulationRunner';
import { ImageCorrectionPanel, type ImageInfo } from '../components/ImageCorrection';
import { Card, ErrorBox, Loading } from '../components/ui';
import { Page } from '../components/Layout';

/** Nachträgliche Prüfung der in Simulationen verwendeten Straßenfotos und Übersicht aller Korrekturen */
export function ImagesPage() {
  const { ds, error } = useDataset();
  const [hist, setHist] = useState<SimHistoryEntry[] | null>(null);
  const [corr, setCorr] = useState<ImageCorrection[]>([]);
  const [open, setOpen] = useState<ImageInfo | null>(null);
  const reload = () => {
    kvGet<SimHistoryEntry[]>('simHistory', []).then(setHist);
    loadCorrections().then(setCorr);
  };
  useEffect(reload, []);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !hist) return <Loading />;
  const byKey = new Map(corr.map((c) => [c.key, c]));
  // je Bild nur der jüngste Eintrag
  const seen = new Set<string>();
  const list = hist
    .filter((h) => h.image)
    .reverse()
    .filter((h) => {
      if (seen.has(h.image!)) return false;
      seen.add(h.image!);
      return true;
    })
    .slice(0, 60);
  const info = (h: SimHistoryEntry): ImageInfo => {
    const st = h.streetId ? ds.streets.find((s) => s.id === h.streetId) : (ds.byStreetName.get(h.street) ?? []).sort((a, b) => ds.distanceToStreet(h.point, a).dist - ds.distanceToStreet(h.point, b).dist)[0];
    return { provider: h.provider ?? guessProvider(h.image!), id: h.image!, url: h.url, link: h.link ?? (guessProvider(h.image!) === 'mapillary' ? `https://www.mapillary.com/app/?pKey=${h.image}` : undefined), point: h.imagePoint ?? h.point, heading: h.heading ?? null, streetId: st?.id };
  };
  return (
    <Page title="Straßenfotos prüfen">
      <p className="muted">
        Liegt ein Foto in Wirklichkeit an einer anderen Straße (z. B. Parallelstraße) oder passt die Blickrichtung nicht, kannst du die Zuordnung hier korrigieren. Betroffene Lernereignisse werden nachvollziehbar neu bewertet; die Korrektur gilt auch für künftige Simulationen und wird nur auf diesem Gerät gespeichert (im Backup enthalten).
      </p>
      <Card title={`Korrekturen (${corr.length})`}>
        {corr.length === 0 ? (
          <p className="muted small">Noch keine Korrekturen.</p>
        ) : (
          <ul className="street-list" data-testid="corr-list">
            {corr
              .slice()
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map((c) => (
                <li key={c.key} className="row wrap">
                  <span className="grow small">
                    <strong>{c.original.streetName ?? '?'}</strong> → <strong>{c.corrected.streetName ?? (c.corrected.unusable ? 'Bild nicht mehr verwenden' : c.corrected.headingWrong ? 'Blickrichtung falsch' : 'Ort korrigiert')}</strong>
                    <br />
                    <span className="muted">
                      {new Date(c.updatedAt).toLocaleString('de-DE')} · {c.applied?.length ?? 0} Lernereignis(se) neu bewertet
                      {c.applied?.some((x) => x.dropped.length) ? ` · entfernt: ${[...new Set(c.applied.flatMap((x) => x.dropped))].map((k) => SUB_LABEL[k] ?? k).join(', ')}` : ''}
                    </span>
                  </span>
                  <button type="button" className="btn" onClick={() => setOpen({ provider: c.provider, id: c.imageId, link: c.link, point: c.original.point, heading: c.original.heading, streetId: c.original.streetId })}>
                    Ansehen/ändern
                  </button>
                </li>
              ))}
          </ul>
        )}
      </Card>
      <Card title="Zuletzt verwendete Fotos">
        {list.length === 0 ? (
          <p className="muted small">Noch keine Simulation mit Straßenfoto.</p>
        ) : (
          <ul className="street-list" data-testid="image-list">
            {list.map((h) => {
              const i = info(h);
              const c = byKey.get(imageKey(i.provider, i.id));
              return (
                <li key={h.image} className="row wrap">
                  {h.url && <img className="thumb" src={h.url} alt="" loading="lazy" onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')} />}
                  <span className="grow small">
                    <strong>{h.street}</strong> {c && <span className="pill">korrigiert</span>}
                    <br />
                    <span className="muted">
                      {new Date(h.ts).toLocaleDateString('de-DE')}
                      {h.stage ? ` · Stufe ${h.stage}` : ''}
                      {i.link && (
                        <>
                          {' '}
                          ·{' '}
                          <a href={i.link} target="_blank" rel="noopener">
                            beim Anbieter
                          </a>
                        </>
                      )}
                    </span>
                  </span>
                  <button type="button" className="btn" onClick={() => setOpen(i)} data-testid="image-correct">
                    Prüfen/korrigieren
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      {open && (
        <ImageCorrectionPanel
          ds={ds}
          image={open}
          onClose={() => {
            setOpen(null);
            reload();
          }}
        />
      )}
    </Page>
  );
}
