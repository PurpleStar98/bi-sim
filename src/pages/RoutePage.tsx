import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import type { Difficulty } from '../learning/quiz';
import { allItems } from '../storage/db';
import { isDue } from '../learning/srs';
import { RouteRunner } from '../modules/RouteRunner';
import { MentalRouteRunner } from '../modules/MentalRouteRunner';
import { RouteCompareRunner } from '../modules/RouteCompareRunner';
import { generateRouteTask, placeForNode, ROUTE_DISTANCES, withOwnStart, type RouteTask } from '../tasks/routeTasks';
import { ErrorBox, Loading, Segmented } from '../components/ui';
import { Page } from '../components/Layout';
import { AreaSelect, useArea } from '../components/AreaSelect';
import { StartSelect, useChosenStart } from '../components/StartSelect';
import { buildAreaFilter } from '../data/areas';
import { AreaScope } from '../data/scope';
import { formatDistance, haversine } from '../geo/geo';
import { RunFrame, useRun } from '../components/RunHost';

export function RoutePage() {
  const { ds, error } = useDataset();
  const [params] = useSearchParams();
  const urlArea = params.get('area') ?? (params.get('district') ? `d:${params.get('district')}` : null);
  const { key: areaKey, area, setKey: setAreaKey } = useArea(ds, urlArea);
  const [difficulty, setDifficulty] = useState<Difficulty>(1);
  const [info, setInfo] = useState<string | null>(null);
  // laufende Routenaufgabe wird gespeichert (Zeichnung, Eingaben) und nach Neuladen/Rückkehr fortgesetzt
  const R = useRun<{ task: RouteTask; mode: string; locateTarget: boolean }>('route', ds);
  const [locateTarget, setLocateTarget] = useState(false);
  type RMode = 'zeichnen' | 'kopf' | 'bezirke' | 'vergleich';
  const [mode, setMode] = useState<RMode>('zeichnen');
  const [fromD, setFromD] = useState('Mitte');
  const [toD, setToD] = useState('Brackwede');
  const [compare, setCompare] = useState(0);
  const chosen = useChosenStart(ds);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !R.loaded) return <Loading />;
  const setTask = (t: RouteTask | null) => {
    if (t) R.begin({ task: t, mode, locateTarget }, { title: 'Routenplanung', areaKey, areaName: area?.name ?? 'Ganz Bielefeld', total: 1 });
    else R.end();
  };

  const newTask = () => {
    if (mode === 'vergleich') {
      setCompare((c) => c + 1);
      return;
    }
    let t: RouteTask | null;
    if (chosen) {
      // Start am eigenen Startpunkt; Ziel im Gebiet bzw. im Zielbezirk
      const from = { node: chosen.node };
      t =
        mode === 'bezirke'
          ? generateRouteTask(ds, { difficulty, from, area: buildAreaFilter(ds, { name: toD, districts: [toD], polygons: [] }, `d:${toD}`), intersectionsOnly: true, range: [300, 20000] })
          : // Ziel immer im Trainingsgebiet – kein Ausweichen auf ganz Bielefeld; ggf. größere Entfernung zulassen
            (generateRouteTask(ds, { difficulty, area, from, intersectionsOnly: mode === 'kopf' }) ?? generateRouteTask(ds, { difficulty, area, from, intersectionsOnly: mode === 'kopf', range: [300, 20000] }));
      if (t) t = withOwnStart(t, { label: chosen.sp.name, point: chosen.sp.point });
    } else t = mode === 'bezirke' ? generateRouteTask(ds, { difficulty, districts: [fromD, toD] }) : generateRouteTask(ds, { difficulty, area, intersectionsOnly: mode === 'kopf' });
    if (!t) setInfo('Für diese Auswahl wurde keine passende Aufgabe gefunden. Wähle eine geringere Entfernung oder einen anderen Bezirk.');
    setTask(t);
  };
  const repeatDue = async () => {
    const sc = new AreaScope(ds, area);
    const due = (await allItems('route')).filter((i) => isDue(i) && sc.learnItem(i)).sort((a, b) => a.due - b.due)[0];
    if (!due) return setInfo(area ? `Keine Routen in „${area.name}“ zur Wiederholung fällig.` : 'Keine Routen zur Wiederholung fällig.');
    const [a, b] = due.ref.split('-').map(Number);
    if (!ds.nodes[a] || !ds.nodes[b]) return setInfo('Die gespeicherte Route passt nicht mehr zum aktuellen Datensatz.');
    const start = placeForNode(ds, a);
    const target = placeForNode(ds, b);
    setTask({ id: due.ref, start, target, straight: haversine(start.point, target.point), district: due.district });
  };

  if (compare) return <RouteCompareRunner key={compare} ds={ds} area={area} from={chosen ? { node: chosen.node, label: chosen.sp.name, point: chosen.sp.point } : undefined} onDone={() => setCompare(0)} />;
  if (R.run) {
    const { task, mode: m, locateTarget: lt } = R.run.payload;
    return (
      <RunFrame title={m === 'kopf' ? 'Route im Kopf' : 'Routenplanung'} resumed={R.run.resumed} memory={R.memory} onEnd={R.end}>
        {m === 'kopf' ? (
          <MentalRouteRunner key={R.run.id} ds={ds} task={task} embedded startStreet={chosen && task.start.node === chosen.node ? chosen.street : null} onDone={() => R.end()} />
        ) : (
          <RouteRunner key={R.run.id} ds={ds} task={task} locateTarget={lt} embedded onNewTask={newTask} onDone={() => R.end()} />
        )}
      </RunFrame>
    );
  }
  return (
    <Page title="Routenplanung">
      <div className="card form">
        <p className="muted">
          Du bekommst Start und Ziel. Plane die Route selbst – per Fingerzeichnung, durch Antippen von Straßenabschnitten oder über Zwischenpunkte. Bewertet wird gegen das echte Straßennetz (Einbahnstraßen inklusive), mehrere sinnvolle Routen gelten als richtig.
        </p>
        <div className="field">
          <span>Übungsform</span>
          <Segmented<RMode>
            ariaLabel="Übungsform"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'zeichnen', label: 'Auf der Karte planen' },
              { value: 'kopf', label: 'Im Kopf (Straßenfolge)' },
              { value: 'bezirke', label: 'Bezirk → Bezirk' },
              { value: 'vergleich', label: 'Routen vergleichen' },
            ]}
          />
          <p className="muted small">
            {mode === 'kopf' && 'Ohne Karte: Straßen in Fahrreihenfolge eingeben. Danach wird daraus eine echte Route rekonstruiert und geprüft.'}
            {mode === 'bezirke' && 'Verbindungen zwischen zwei Stadtbezirken trainieren (Start in A, Ziel in B).'}
            {mode === 'vergleich' && 'Drei plausible Routen: Welche ist die kürzeste, welche die schnellste?'}
            {mode === 'zeichnen' && 'Route zeichnen, Abschnitte antippen oder Zwischenpunkte setzen.'}
          </p>
        </div>
        <StartSelect />
        {mode === 'bezirke' ? (
          <div className="field-row">
            {!chosen && <label className="field">
              <span>Von</span>
              <select value={fromD} onChange={(e) => setFromD(e.target.value)} data-testid="from-district">
                {ds.meta.districts.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>}
            <label className="field">
              <span>Nach</span>
              <select value={toD} onChange={(e) => setToD(e.target.value)} data-testid="to-district">
                {ds.meta.districts.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <AreaSelect ds={ds} value={areaKey} onChange={setAreaKey} />
        )}
        <div className="field">
          <span>Entfernung</span>
          <Segmented<Difficulty>
            ariaLabel="Entfernung"
            value={difficulty}
            onChange={setDifficulty}
            options={([1, 2, 3] as Difficulty[]).map((d) => ({ value: d, label: `${formatDistance(ROUTE_DISTANCES[d][0])}–${formatDistance(ROUTE_DISTANCES[d][1])}` }))}
          />
        </div>
        {(mode === 'zeichnen' || mode === 'bezirke') && <label className="check">
          <input type="checkbox" checked={locateTarget} onChange={(e) => setLocateTarget(e.target.checked)} data-testid="locate-target" /> Ziel zuerst selbst auf der Karte finden (Ziel wird nur genannt)
        </label>}
        {info && <p className="notice">{info}</p>}
        <div className="row">
          <button type="button" className="btn primary big" onClick={newTask} data-testid="route-start-btn">
            Aufgabe starten
          </button>
          <button type="button" className="btn" onClick={repeatDue}>
            Fällige Route wiederholen
          </button>
        </div>
        <details>
          <summary>So funktioniert die Bewertung</summary>
          <ul className="muted small">
            <li>Zeichnungen werden per Map-Matching (Hidden-Markov-Modell) auf reale Straßenabschnitte übertragen – nicht als Luftlinie.</li>
            <li>Verglichen wird mit der schnellsten, der kürzesten und bis zu einer weiteren plausiblen Route.</li>
            <li>Bewertet werden: Ziel erreicht, zusammenhängend, Umwegfaktor, Fahrten gegen Einbahnstraßen und für Kfz gesperrte Wege.</li>
            <li>Liegt zu viel der Zeichnung neben den Straßen, gibt es bewusst keine Bewertung.</li>
            <li>Fahrzeiten sind grobe Schätzungen aus Tempolimits (ohne Ampeln und Verkehr).</li>
          </ul>
        </details>
      </div>
    </Page>
  );
}
