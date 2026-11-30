import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Dataset } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { MapView, type MapHandle } from '../map/MapView';
import { useKnowledge } from '../stats/useKnowledge';
import { LEVEL_COLOR, LEVEL_LABEL, streetEstimate, type Level } from '../stats/knowledge';
import { heatOverlays, HEAT_LEVELS } from '../stats/heatLines';

/** Kompakte Ortskenntnis-Karte für die Startseite */
export function HeatPreview({ ds, area }: { ds: Dataset; area: AreaFilter | null }) {
  const nav = useNavigate();
  const { model } = useKnowledge(ds);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const rows = useMemo(() => (model ? ds.streets.filter((s) => !area || area.hasStreet(s)).map((s) => ({ s, est: streetEstimate(model.streets.get(s.idx), 'gesamt') })) : null), [ds, model, area]);
  const counts = useMemo(() => {
    const c: Record<Level, number> = { none: 0, rot: 0, orange: 0, gelb: 0, gruen: 0 };
    for (const r of rows ?? []) c[r.est.level]++;
    return c;
  }, [rows]);
  useEffect(() => {
    if (!handle || !rows) return;
    for (const [id, ov] of heatOverlays(ds, rows)) handle.setLines(id, ov);
    handle.fit(area?.bbox ?? ds.meta.bbox, { padding: 10, duration: 0 });
  }, [handle, rows, ds, area]);
  const total = rows?.length ?? 0;
  return (
    <section className="card heat-preview" data-testid="heat-preview">
      <div className="card-head">
        <h2>Deine Ortskenntnis{area ? ` · ${area.name}` : ''}</h2>
        <Link to="/uebersicht">Karte öffnen</Link>
      </div>
      <div className="heat-preview-map" onClick={() => nav('/uebersicht')} role="link" aria-label="Ortskenntnis-Karte öffnen">
        <MapView ds={ds} onReady={setHandle} className="inline-map preview" showDistricts maximizable={false} />
      </div>
      <div className="stack" aria-label="Verteilung der Kenntnisstufen">
        {(['gruen', 'gelb', 'orange', 'rot'] as Level[]).map((l) => (counts[l] ? <div key={l} className="stack-seg" style={{ width: `${(counts[l] / Math.max(1, total)) * 100}%`, background: LEVEL_COLOR[l] }} /> : null))}
      </div>
      <div className="legend">
        {HEAT_LEVELS.slice()
          .reverse()
          .map((l) => (
            <span key={l}>
              <span className="swatch" style={{ background: LEVEL_COLOR[l] }} /> {LEVEL_LABEL[l]} {counts[l]}
            </span>
          ))}
      </div>
    </section>
  );
}
