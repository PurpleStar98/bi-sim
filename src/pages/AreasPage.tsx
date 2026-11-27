import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import { buildAreaFilter, useAreas, type TrainingArea } from '../data/areas';
import type { Dataset } from '../data/dataset';
import { lineLength, type LngLat } from '../geo/geo';
import { itemMap, streetItemId } from '../learning/service';
import { statusOf, type LearnItem, type Status } from '../learning/srs';
import { MapView, type MapHandle } from '../map/MapView';
import { useSettings } from '../settings/settings';
import { Card, ErrorBox, Loading, Segmented } from '../components/ui';
import { NameInput } from '../components/NameInput';
import { nearestNode, shortestPath } from '../routing/graph';
import { Page } from '../components/Layout';
import { StatusLegend, StatusStack } from './DistrictsPage';

export function AreasPage() {
  const { id } = useParams();
  const { ds, error } = useDataset();
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds) return <Loading />;
  return id ? <AreaEditor ds={ds} id={id} /> : <AreaList ds={ds} />;
}

function countsFor(ds: Dataset, area: TrainingArea, items: Map<string, LearnItem>) {
  const f = buildAreaFilter(ds, area, `a:${area.id}`);
  const counts: Record<Status, number> = { neu: 0, lernend: 0, gefestigt: 0, sicher: 0 };
  let total = 0;
  for (const s of ds.streets)
    if (f.hasStreet(s)) {
      total++;
      counts[statusOf(items.get(streetItemId(s.id)))]++;
    }
  return { counts, total };
}

function AreaList({ ds }: { ds: Dataset }) {
  const { areas, remove } = useAreas();
  const { settings, update } = useSettings();
  const [items, setItems] = useState<Map<string, LearnItem> | null>(null);
  useEffect(() => {
    itemMap('street').then(setItems);
  }, []);
  if (!areas || !items) return <Loading />;
  return (
    <Page title="Trainingsgebiete" actions={<Link className="btn primary" to="/gebiete/neu" data-testid="area-new">Neues Gebiet</Link>}>
      <p className="muted">
        Ein Trainingsgebiet kann mehrere Stadtbezirke kombinieren und/oder eigene, mit dem Finger gezogene Umrisse enthalten – z. B. dein Alltagsgebiet. Wähle es dann in Quiz, Kreuzungen, Route, Simulation und Tagestraining aus. Eine Straße gehört dazu, wenn mindestens 25 % ihrer Länge im Gebiet liegen.
      </p>
      {areas.length === 0 && <p className="notice">Noch keine eigenen Gebiete. Lege mit „Neues Gebiet“ eines an.</p>}
      {areas.length > 0 && <StatusLegend />}
      <div className="district-cards">
        {areas.map((a) => {
          const { counts, total } = countsFor(ds, a, items);
          const active = settings.areaKey === `a:${a.id}`;
          return (
            <Card key={a.id} title={a.name} actions={active ? <span className="pill">aktiv</span> : null}>
              <StatusStack counts={counts} total={total} />
              <p className="muted small">
                {total} Straßen · {a.districts.length ? `Bezirke: ${a.districts.join(', ')}` : 'keine ganzen Bezirke'} · {a.polygons.length} Umriss(e)
              </p>
              <div className="row wrap">
                {!active && (
                  <button type="button" className="btn" onClick={() => update({ areaKey: `a:${a.id}` })}>
                    Als Standard wählen
                  </button>
                )}
                <Link className="btn" to={`/gebiete/${a.id}`}>
                  Bearbeiten
                </Link>
                <button
                  type="button"
                  className="btn danger"
                  onClick={async () => {
                    if (!confirm(`Gebiet „${a.name}“ löschen? Der Lernstand der Straßen bleibt erhalten.`)) return;
                    if (active) update({ areaKey: '' });
                    await remove(a.id);
                  }}
                >
                  Löschen
                </button>
              </div>
            </Card>
          );
        })}
      </div>
      <p className="muted small">
        Einzelne Stadtbezirke mit Straßenlisten: <Link to="/stadtteile">Stadtbezirke</Link>
      </p>
    </Page>
  );
}

function AreaEditor({ ds, id }: { ds: Dataset; id: string }) {
  const nav = useNavigate();
  const { areas, save } = useAreas();
  const { update } = useSettings();
  const existing = areas?.find((a) => a.id === id);
  const [name, setName] = useState('');
  const [districts, setDistricts] = useState<string[]>([]);
  const [polygons, setPolygons] = useState<LngLat[][]>([]);
  const [drawing, setDrawing] = useState(false);
  const [streetIds, setStreetIds] = useState<string[]>([]);
  const [tool, setTool] = useState<'umriss' | 'strassen' | 'route'>('umriss');
  const [routePts, setRoutePts] = useState<number[]>([]);
  const [nameQ, setNameQ] = useState('');
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [loadedId, setLoadedId] = useState<string | null>(null);

  if (areas && loadedId !== id) {
    setLoadedId(id);
    setName(existing?.name ?? 'Mein Gebiet');
    setDistricts(existing?.districts ?? []);
    setPolygons(existing?.polygons ?? []);
    setStreetIds(existing?.streets ?? []);
  }

  const filter = useMemo(() => buildAreaFilter(ds, { name, districts, polygons, streets: streetIds }, 'preview'), [ds, name, districts, polygons, streetIds]);
  const allNames = useMemo(() => [...new Set(ds.streets.map((s) => s.name))].sort((a, b) => a.localeCompare(b, 'de')), [ds]);
  const toggleStreet = (id: string) => setStreetIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const onMapClick = (p: LngLat, mpp: number) => {
    if (tool === 'strassen') {
      const near = ds.edgesNear(p, Math.max(20, mpp * 14), (e) => e.street >= 0)[0];
      if (near) toggleStreet(ds.streets[near.edge.street].id);
    } else if (tool === 'route') {
      const n = nearestNode(ds, p, Math.max(60, mpp * 25));
      if (n === null) return;
      const pts = [...routePts, n];
      if (pts.length < 2) return setRoutePts(pts);
      const path = shortestPath(ds, pts[0], pts[1], 'car-time');
      setRoutePts([]);
      if (!path) return setMsg('Zwischen diesen Punkten wurde keine Route gefunden.');
      const len = new Map<number, number>();
      for (const st of path.steps) {
        const e = ds.edges[st.edge];
        if (e.street >= 0) len.set(e.street, (len.get(e.street) ?? 0) + e.len);
      }
      const add = [...len.entries()].filter(([, l]) => l >= 50).map(([i]) => ds.streets[i].id);
      setStreetIds((cur) => [...new Set([...cur, ...add])]);
      setMsg(`${add.length} Straßen entlang der Route hinzugefügt.`);
    }
  };
  const streets = useMemo(() => ds.streets.filter((s) => filter.hasStreet(s)), [ds, filter]);

  useEffect(() => {
    if (!handle) return;
    handle.setLines('area-streets', [{ coords: streets.flatMap((s) => ds.streetLines(s)), color: '#1f6feb', width: 3, opacity: 0.75 }]);
    handle.setLines('area-polys', [{ coords: polygons, color: '#e8590c', width: 3, dash: [2, 1] }]);
    const chosen = streetIds.map((id) => ds.streets.find((s) => s.id === id)).filter((s): s is NonNullable<typeof s> => !!s);
    handle.setLines('area-chosen', [{ coords: chosen.flatMap((s) => ds.streetLines(s)), color: '#2f9e44', width: 6, casing: true }]);
    handle.setPoints('route-pts', routePts.map((n) => ({ p: ds.nodes[n], color: '#e8590c', radius: 7 })));
  }, [handle, streets, polygons, ds, streetIds, routePts]);

  useEffect(() => {
    if (handle && (districts.length || polygons.length)) handle.fit(filter.bbox, { padding: 30, duration: 0 });
    // nur beim Laden einpassen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, loadedId]);

  const onStroke = (s: LngLat[]) => {
    if (s.length < 8 || lineLength(s) < 200) {
      setMsg('Der Umriss ist zu klein. Ziehe eine geschlossene Linie um das gewünschte Gebiet.');
      return;
    }
    setMsg(null);
    setPolygons((p) => [...p, [...s, s[0]]]);
    setDrawing(false);
  };

  const doSave = async () => {
    if (!districts.length && !polygons.length && !streetIds.length) return setMsg('Wähle mindestens einen Stadtbezirk, zeichne einen Umriss oder wähle Straßen.');
    const a: TrainingArea = { id: existing?.id ?? `g${Date.now().toString(36)}`, name: name.trim() || 'Mein Gebiet', districts, polygons, streets: streetIds, created: existing?.created ?? Date.now() };
    await save(a);
    update({ areaKey: `a:${a.id}` });
    nav('/gebiete');
  };

  if (!areas) return <Loading />;
  return (
    <Page title={existing ? 'Gebiet bearbeiten' : 'Neues Trainingsgebiet'} actions={<Link to="/gebiete">Zurück</Link>}>
      <div className="card form">
        <label className="field">
          <span>Name</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} data-testid="area-name" />
        </label>
        <fieldset className="field">
          <legend>Ganze Stadtbezirke einbeziehen</legend>
          <div className="chips">
            {ds.meta.districts.map((d) => (
              <label key={d} className={`chip ${districts.includes(d) ? 'on' : ''}`}>
                <input type="checkbox" checked={districts.includes(d)} onChange={() => setDistricts((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]))} /> {d}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <div className="area-map">
        <MapView ds={ds} onReady={setHandle} drawMode={drawing} onStroke={onStroke} onClick={onMapClick} className="inline-map tall" />
      </div>
      <Segmented
        ariaLabel="Werkzeug"
        value={tool}
        onChange={(t) => {
          setTool(t);
          setDrawing(false);
          setRoutePts([]);
        }}
        options={[
          { value: 'umriss', label: 'Umriss' },
          { value: 'strassen', label: 'Straßen antippen' },
          { value: 'route', label: 'Route' },
        ]}
      />
      {tool === 'umriss' && (
        <div className="row wrap">
          <button type="button" className={`btn mode-toggle ${drawing ? 'drawing' : ''}`} onClick={() => setDrawing((d) => !d)} aria-pressed={drawing} data-testid="area-draw">
            {drawing ? '✏️ Umriss zeichnen – Finger nicht absetzen' : '✏️ Umriss zeichnen'}
          </button>
          <button type="button" className="btn" disabled={!polygons.length} onClick={() => setPolygons((p) => p.slice(0, -1))}>
            Letzten Umriss entfernen
          </button>
        </div>
      )}
      {tool === 'strassen' && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const hits = ds.byStreetName.get(nameQ.trim()) ?? [];
            if (hits.length) setStreetIds((cur) => [...new Set([...cur, ...hits.map((h) => h.id)])]);
            setNameQ('');
          }}
        >
          <div className="grow">
            <NameInput value={nameQ} onChange={setNameQ} names={allNames} placeholder="Straße per Name hinzufügen" testId="area-street-input" />
          </div>
          <button type="submit" className="btn" disabled={!nameQ.trim()}>
            Hinzufügen
          </button>
        </form>
      )}
      {tool === 'route' && <p className="muted small">Tippe Start und Ziel auf der Karte – alle Straßen entlang der schnellsten Route werden hinzugefügt (z. B. eine regelmäßig gefahrene Strecke).</p>}
      {streetIds.length > 0 && (
        <p className="small">
          {streetIds.length} einzeln gewählte Straße(n) (grün).{' '}
          <button type="button" className="link-btn small" onClick={() => setStreetIds([])}>
            Auswahl leeren
          </button>
        </p>
      )}
      {msg && <p className="notice">{msg}</p>}
      <p className="muted small">
        Umriss: Knopf drücken, dann mit einem Finger einmal um das Gebiet fahren und loslassen – die Linie wird automatisch geschlossen. Mehrere Umrisse sind möglich. Blau = Straßen, die zum Gebiet gehören.
      </p>
      <div className="row">
        <strong data-testid="area-count">{streets.length} Straßen im Gebiet</strong>
      </div>
      <div className="row">
        <button type="button" className="btn primary big" onClick={doSave} data-testid="area-save">
          Speichern und als Standard wählen
        </button>
      </div>
    </Page>
  );
}
