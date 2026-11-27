import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { Street } from '../data/dataset';
import { useDataset } from '../data/useDataset';
import { formatDistance } from '../geo/geo';
import { itemMap, streetItemId } from '../learning/service';
import { statusOf, STATUS_LABEL, weakness, type LearnItem, type Status } from '../learning/srs';
import { MapView, type MapHandle } from '../map/MapView';
import { allItems } from '../storage/db';
import { districtProgress, type DistrictProgress } from '../stats/stats';
import { useSettings } from '../settings/settings';
import { Bar, Card, ErrorBox, Loading, pct, Segmented } from '../components/ui';
import { Page } from '../components/Layout';

export const STATUS_COLOR: Record<Status, string> = { neu: 'var(--status-new)', lernend: 'var(--seq-1)', gefestigt: 'var(--seq-2)', sicher: 'var(--seq-3)' };

export function StatusStack({ counts, total }: { counts: Record<Status, number>; total: number }) {
  return (
    <div className="stack" role="img" aria-label={(Object.keys(counts) as Status[]).map((k) => `${STATUS_LABEL[k]} ${counts[k]}`).join(', ')}>
      {(['sicher', 'gefestigt', 'lernend', 'neu'] as Status[]).map((k) =>
        counts[k] ? <div key={k} className="stack-seg" title={`${STATUS_LABEL[k]}: ${counts[k]}`} style={{ width: `${(counts[k] / Math.max(1, total)) * 100}%`, background: STATUS_COLOR[k] }} /> : null,
      )}
    </div>
  );
}

export function StatusLegend() {
  return (
    <div className="legend">
      {(['sicher', 'gefestigt', 'lernend', 'neu'] as Status[]).map((k) => (
        <span key={k}>
          <span className="swatch" style={{ background: STATUS_COLOR[k] }} /> {STATUS_LABEL[k]}
        </span>
      ))}
    </div>
  );
}

export function DistrictsPage() {
  const { name } = useParams();
  return name ? <DistrictDetail name={decodeURIComponent(name)} /> : <DistrictOverview />;
}

function DistrictOverview() {
  const { ds, error } = useDataset();
  const { settings, update } = useSettings();
  const [dp, setDp] = useState<DistrictProgress[] | null>(null);
  useEffect(() => {
    if (ds) allItems('street').then((items) => setDp(districtProgress(ds, items)));
  }, [ds]);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !dp) return <Loading />;
  const fav = settings.favoriteDistricts;
  const sorted = [...dp].sort((a, b) => Number(fav.includes(b.name)) - Number(fav.includes(a.name)) || a.name.localeCompare(b.name, 'de'));
  return (
    <Page title="Stadtbezirke">
      <p className="muted">
        Bielefeld hat {ds.meta.districts.length} Stadtbezirke (Grenzen aus OpenStreetMap). Eine Straße zählt zu dem Bezirk, in dem der größte Teil ihrer Länge liegt. Kleinere Stadtteile sind in OSM für Bielefeld nicht flächendeckend erfasst und werden deshalb nicht verwendet.
      </p>
      <StatusLegend />
      <div className="district-cards">
        {sorted.map((d) => (
          <Card
            key={d.name}
            title={<Link to={`/stadtteile/${encodeURIComponent(d.name)}`}>{d.name}</Link>}
            actions={
              <button type="button" className={`icon-btn star ${fav.includes(d.name) ? 'on' : ''}`} aria-label={fav.includes(d.name) ? 'Favorit entfernen' : 'Als Favorit merken'} aria-pressed={fav.includes(d.name)} onClick={() => update({ favoriteDistricts: fav.includes(d.name) ? fav.filter((x) => x !== d.name) : [...fav, d.name] })}>
                {fav.includes(d.name) ? '★' : '☆'}
              </button>
            }
          >
            <StatusStack counts={d.counts} total={d.total} />
            <p className="muted small">
              {d.total} Straßen · {d.known} gefestigt/sicher · Ø Genauigkeit {pct(d.avgScore)}
            </p>
          </Card>
        ))}
      </div>
    </Page>
  );
}

type SortKey = 'status' | 'name' | 'len' | 'weak';

function DistrictDetail({ name }: { name: string }) {
  const { ds, error } = useDataset();
  const [items, setItems] = useState<Map<string, LearnItem> | null>(null);
  const [sort, setSort] = useState<SortKey>('status');
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [selected, setSelected] = useState<Street | null>(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    itemMap('street').then(setItems);
  }, []);
  const streets = useMemo(() => (ds ? ds.streets.filter((s) => s.d[0]?.n === name) : []), [ds, name]);
  const district = ds?.districts.find((d) => d.name === name);
  useEffect(() => {
    if (!handle || !ds || !district) return;
    handle.fit(district.bbox, { padding: 20, duration: 0 });
  }, [handle, ds, district]);
  useEffect(() => {
    if (!handle || !ds || !items) return;
    const byStatus: Record<Status, Street[]> = { neu: [], lernend: [], gefestigt: [], sicher: [] };
    for (const s of streets) byStatus[statusOf(items.get(streetItemId(s.id)))].push(s);
    const css = getComputedStyle(document.documentElement);
    const col = (v: string) => css.getPropertyValue(v).trim() || '#888';
    if (showAll) handle.setLines('status', (Object.keys(byStatus) as Status[]).map((k) => ({ coords: byStatus[k].flatMap((s) => ds.streetLines(s)), color: col(STATUS_COLOR[k].slice(4, -1)), width: 4 })));
    else handle.clear('status');
    if (selected) {
      handle.setLines('sel', [{ coords: ds.streetLines(selected), color: '#e8590c', width: 7, casing: true }]);
      handle.setLabels('sel', [{ p: selected.c, text: selected.name, tone: 'info' }]);
      handle.fit(ds.streetLines(selected).flat(), { padding: 60, maxZoom: 16 });
    } else {
      handle.clear('sel');
    }
  }, [handle, ds, items, streets, showAll, selected]);

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !items) return <Loading />;
  if (!district) return <ErrorBox>Stadtbezirk „{name}“ nicht gefunden.</ErrorBox>;
  const it = (s: Street) => items.get(streetItemId(s.id));
  const order: Record<Status, number> = { neu: 0, lernend: 1, gefestigt: 2, sicher: 3 };
  const list = [...streets].sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name, 'de');
    if (sort === 'len') return b.len - a.len;
    if (sort === 'weak') return (it(b) ? weakness(it(b)!) : -1) - (it(a) ? weakness(it(a)!) : -1);
    return order[statusOf(it(a))] - order[statusOf(it(b))] || b.len - a.len;
  });
  const dp = districtProgress(ds, [...items.values()]).find((d) => d.name === name)!;
  const q = `?district=${encodeURIComponent(name)}`;
  return (
    <Page title={`Stadtbezirk ${name}`} actions={<Link to="/stadtteile">Alle Bezirke</Link>}>
      <StatusStack counts={dp.counts} total={dp.total} />
      <StatusLegend />
      <div className="row wrap">
        <Link className="btn primary" to={`/quiz${q}`}>
          Straßenquiz
        </Link>
        <Link className="btn" to={`/quiz${q}&mode=weak`}>
          Schwächen üben
        </Link>
        <Link className="btn" to={`/kreuzung${q}`}>
          Kreuzungstraining
        </Link>
        <Link className="btn" to={`/route${q}`}>
          Routenaufgaben
        </Link>
      </div>
      <div className="district-detail">
        <div className="detail-map">
          <MapView ds={ds} onReady={setHandle} className="inline-map" />
          <label className="check map-overlay-check">
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Alle Straßen nach Lernstand einfärben
          </label>
        </div>
        <Card title={`${streets.length} Straßen`} className="street-list-card">
          <Segmented<SortKey>
            small
            ariaLabel="Sortierung"
            value={sort}
            onChange={setSort}
            options={[
              { value: 'status', label: 'Bekanntheit' },
              { value: 'weak', label: 'Schwäche' },
              { value: 'name', label: 'A–Z' },
              { value: 'len', label: 'Länge' },
            ]}
          />
          <ul className="street-list">
            {list.map((s) => {
              const i = it(s);
              const st = statusOf(i);
              return (
                <li key={s.id}>
                  <button type="button" className={`street-row ${selected?.idx === s.idx ? 'active' : ''}`} onClick={() => setSelected(selected?.idx === s.idx ? null : s)}>
                    <span className="swatch" style={{ background: STATUS_COLOR[st] }} title={STATUS_LABEL[st]} />
                    <span className="grow">
                      {s.name}
                      {s.dup ? <span className="muted small"> ({s.dup}× in BI)</span> : null}
                      {s.cul ? <span className="muted small"> · Sackgasse</span> : null}
                    </span>
                    <span className="muted small">{formatDistance(s.len)}</span>
                    <span className="small">{i ? pct(i.avgScore) : '–'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>
      <p className="muted small">Hinweis: Die Liste zeigt Straßennamen mit Karte – das ist der Lernmodus. Im Quiz sind keine Namen auf der Karte sichtbar.</p>
      <Bar value={dp.known} max={dp.total} label="Anteil gefestigt" />
    </Page>
  );
}
