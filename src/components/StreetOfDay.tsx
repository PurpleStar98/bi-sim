import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Dataset, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { loadStreetInfo, streetFacts, streetOfToday, type StreetFacts, type StreetInfoFile } from '../learning/streetOfDay';
import { MapView, type MapHandle } from '../map/MapView';

/**
 * Straße des Tages: Name, Einordnung und belegte Fakten. Lerneffekt: erst selbst überlegen, wo sie liegt,
 * dann auf der Karte zeigen – oder direkt als Fokus-Training üben.
 */
export function StreetOfDay({ ds, area }: { ds: Dataset; area: AreaFilter | null }) {
  const [data, setData] = useState<{ s: Street; f: StreetFacts; info: StreetInfoFile | null } | null>(null);
  const [show, setShow] = useState(false);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const info = await loadStreetInfo();
      const s = await streetOfToday(ds, info, area);
      if (alive) setData(s ? { s, f: streetFacts(ds, s, info), info } : null);
    })();
    return () => {
      alive = false;
    };
  }, [ds, area]);
  useEffect(() => {
    if (!handle || !data) return;
    const lines = ds.streetLines(data.s);
    handle.setLines('sod', [{ coords: lines, color: '#e8590c', width: 6, casing: true }]);
    handle.fit(lines.flat(), { padding: 30, maxZoom: 15.5, duration: 0 });
  }, [handle, data, ds]);
  if (!data) return null;
  const { s, f } = data;
  return (
    <section className="card street-of-day" data-testid="street-of-day">
      <header className="card-head">
        <h2>Straße des Tages</h2>
        <span className="muted small">{new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
      </header>
      <div className="sod-name">{ds.streetLabel(s)}</div>
      {f.namedAfter ? (
        <p className="sod-ety">
          Benannt nach <strong>{f.namedAfter.label}</strong>
          {f.namedAfter.years ? ` (${f.namedAfter.years})` : ''}
          {f.namedAfter.desc ? ` – ${f.namedAfter.desc}` : ''}
          <span className="muted small"> · laut OpenStreetMap/Wikidata</span>
        </p>
      ) : f.etymologyText ? (
        <p className="sod-ety">
          Namensherkunft: {f.etymologyText}
          <span className="muted small"> · laut OpenStreetMap</span>
        </p>
      ) : null}
      <ul className="sod-facts">
        <li>
          Liegt {f.district}
          {f.city ? `, ${f.city}` : ''}.
        </li>
        <li>
          Ca. {f.length} lang{f.course ? `, ${f.course}` : ''}
          {f.kind ? ` · ${f.kind}` : ''}.
        </li>
        {f.crossings.length > 0 && <li>Trifft u. a. auf: {f.crossings.join(', ')}.</li>}
        {f.oldNames.length > 0 && <li>Früherer Name laut OSM: {f.oldNames.join(', ')}.</li>}
        {f.dup && <li className="muted">{f.dup}</li>}
      </ul>
      {!show && <p className="muted small">Überlege zuerst: Wo verläuft sie genau – und welche Straße ist die nächste Querstraße?</p>}
      {show && <MapView ds={ds} onReady={setHandle} className="inline-map sod-map" maximizable={false} />}
      <div className="row wrap">
        <button type="button" className="btn" onClick={() => setShow((v) => !v)} data-testid="sod-show">
          {show ? 'Karte ausblenden' : 'Auf der Karte zeigen'}
        </button>
        <Link className="btn primary" to={`/fokus?streets=${encodeURIComponent(s.id)}`} data-testid="sod-train">
          Jetzt üben
        </Link>
      </div>
    </section>
  );
}
