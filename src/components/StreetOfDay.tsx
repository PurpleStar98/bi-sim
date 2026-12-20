import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Dataset, Street } from '../data/dataset';
import type { AreaFilter } from '../data/areas';
import { loadStreetInfo, streetFacts, streetOfToday, type NamedAfter, type StreetFacts, type StreetInfoFile } from '../learning/streetOfDay';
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
        <NamedAfterBlock n={f.namedAfter} />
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
        {f.local.length > 0 && <li data-testid="sod-local">{f.local.join(' · ')}.</li>}
        {f.oldNames.length > 0 && <li>Früherer Name laut OSM: {f.oldNames.join(', ')}.</li>}
        {f.streetItem?.since && <li>Entstanden/angelegt laut Wikidata: {f.streetItem.since}.</li>}
        {f.wordMeaning && (
          <li data-testid="sod-word">
            „{f.wordMeaning.part}“ ist {f.wordMeaning.text}. <span className="muted small">(allgemeine Wortbedeutung, nicht der belegte Benennungsanlass)</span>
          </li>
        )}
        {f.dup && <li className="muted">{f.dup}</li>}
      </ul>
      {f.streetItem?.summary && (
        <details className="sod-more">
          <summary>Mehr zur Straße</summary>
          <p>{f.streetItem.summary}</p>
          <p className="muted small">
            Quelle:{' '}
            {f.streetItem.wikipedia && (
              <>
                <a href={f.streetItem.wikipedia} target="_blank" rel="noopener noreferrer">
                  Wikipedia
                </a>{' '}
                (CC BY-SA 4.0),{' '}
              </>
            )}
            <a href={f.streetItem.wikidata} target="_blank" rel="noopener noreferrer">
              Wikidata
            </a>
          </p>
        </details>
      )}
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
      <p className="sod-sources muted small" data-testid="sod-sources">
        Quellen: {f.sources.map((x) => SOURCE_LABEL[x] ?? x).join(' · ')}
      </p>
    </section>
  );
}

const SOURCE_LABEL: Record<string, string> = {
  OpenStreetMap: 'OpenStreetMap (ODbL)',
  Wikidata: 'Wikidata (CC0)',
  Wikipedia: 'Wikipedia (CC BY-SA 4.0)',
  Namenkunde: 'allgemeine Namenkunde',
};

/** Namensgeber: kurze Zeile, Kennzeichnung belegt/vermutet, Details aufklappbar */
function NamedAfterBlock({ n }: { n: NamedAfter }) {
  const bio = n.person && (n.born || n.died || n.occupations.length > 0 || n.summary);
  return (
    <div className="sod-ety" data-testid="sod-named">
      <p>
        {n.certain ? 'Benannt nach' : 'Vermutlich benannt nach'} <strong>{n.label}</strong>
        {n.years ? ` (${n.years})` : ''}
        {n.desc ? ` – ${n.desc}` : ''}
        {n.certain ? (
          <span className="pill ok sod-src" title={n.basis}>
            belegt
          </span>
        ) : (
          <span className="pill warn sod-src" title={n.basis} data-testid="sod-uncertain">
            unsicher
          </span>
        )}
      </p>
      <details className="sod-more" data-testid="sod-more">
        <summary>{n.person ? 'Mehr zur Person' : 'Mehr zum Namensgeber'}</summary>
        {bio && (
          <ul className="sod-bio">
            {n.born && <li>* {n.born}</li>}
            {n.died && <li>† {n.died}</li>}
            {n.occupations.length > 0 && <li>Tätigkeit: {n.occupations.join(', ')}</li>}
          </ul>
        )}
        {n.summary && <p className="sod-summary">{n.summary}</p>}
        <p className="muted small">
          Zuordnung: {n.basis}. Daten:{' '}
          <a href={n.wikidata} target="_blank" rel="noopener noreferrer">
            Wikidata
          </a>
          {n.wikipedia && (
            <>
              {' · '}
              <a href={n.wikipedia} target="_blank" rel="noopener noreferrer">
                Wikipedia
              </a>
              {n.summary ? ' (Kurzfassung, CC BY-SA 4.0)' : ''}
            </>
          )}
        </p>
      </details>
    </div>
  );
}
