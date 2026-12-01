import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataset } from '../data/useDataset';
import { buildAreaFilter } from '../data/areas';
import { AreaSelect, useArea } from '../components/AreaSelect';
import { Page } from '../components/Layout';
import { ErrorBox, Loading, Segmented } from '../components/ui';
import { SessionRunner } from '../components/SessionRunner';
import { MapView, type MapHandle } from '../map/MapView';
import { useKnowledge } from '../stats/useKnowledge';
import { streetEstimate } from '../stats/knowledge';
import { useSettings } from '../settings/settings';
import { CLOSENESS, suggestCluster, type Closeness, type Cluster } from '../tasks/neighborhood';
import { TaskFactory } from '../tasks/networkTasks';
import { shuffle } from '../learning/quiz';
import type { Plan } from '../learning/planner';
import type { Street } from '../data/dataset';
import type { LngLat } from '../geo/geo';

/**
 * Nachbarstraßen: ein kleiner Bereich mit eng beieinanderliegenden, leicht verwechselbaren Straßen
 * (Auswahl: src/tasks/neighborhood.ts). Training in zwei Schritten:
 *  1. jede Straße auf der Karte dieses Bereichs finden (Nachbarn direkt daneben, ohne Beschriftung)
 *  2. markierte Straße unter ihren engsten Nachbarn erkennen
 */
export function NeighborhoodPage() {
  const { ds, error } = useDataset();
  const { key: areaKey, area, setKey, ready } = useArea(ds);
  const { model } = useKnowledge(ds);
  const { settings } = useSettings();
  const [closeness, setCloseness] = useState<Closeness>('mittel');
  const [cluster, setCluster] = useState<Cluster | null | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [run, setRun] = useState(0);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const used = useRef(new Set<number>());

  // Lernbedarf: unsichere/schwache Straßen bevorzugt als Ausgangspunkt
  const need = useMemo(() => {
    if (!model) return null;
    return (s: Street) => {
      const lv = streetEstimate(model.streets.get(s.idx), 'erkennung').level;
      return lv === 'rot' ? 3 : lv === 'orange' ? 2.5 : lv === 'gelb' ? 2 : lv === 'gruen' ? 0.6 : 1.2;
    };
  }, [model]);

  const compute = useCallback(
    (near?: LngLat) => {
      if (!ds || !ready || !need) return;
      setCluster(undefined);
      // kurz verzögert, damit „Suche …“ sichtbar wird
      setTimeout(() => {
        const c = suggestCluster(ds, area, closeness, { near, need, avoid: used.current });
        if (c) used.current.add(c.seed.idx);
        setCluster(c);
      }, 15);
    },
    [ds, ready, area, closeness, need],
  );
  useEffect(() => {
    compute();
  }, [compute]);

  useEffect(() => {
    if (!handle || !ds) return;
    handle.clear();
    if (!cluster) return;
    handle.setLines('nb', [{ coords: cluster.streets.flatMap((s) => ds.streetLines(s)), color: '#e8590c', width: 5, casing: true }]);
    handle.fit(cluster.bbox, { padding: 30, maxZoom: 17, duration: 300 });
  }, [handle, cluster, ds]);

  const start = () => {
    if (!ds || !cluster) return;
    const c = cluster;
    const r = CLOSENESS[c.closeness].radius;
    const ids = c.streets.map((s) => s.idx);
    const carea = buildAreaFilter(ds, { name: `Nachbarstraßen um ${c.seed.name}`, districts: [], polygons: [], streets: c.streets.map((s) => s.id) }, `n:${c.seed.id}`);
    const f = new TaskFactory(ds).setScope(area);
    // Antwortoptionen bevorzugt aus der Gruppe, sonst die nächsten Nachbarn im Trainingsgebiet
    const tasks = shuffle(c.streets).map((s) => f.nachbar(s, { within: c.streets, radius: r * 2 }) ?? f.nachbar(s, { radius: r })).filter((t): t is NonNullable<typeof t> => !!t);
    setPlan({
      goal: `Nachbarstraßen um ${c.seed.name}`,
      steps: [
        { kind: 'quiz', title: `Lage unterscheiden (${c.streets.length})`, reason: 'Finde jede Straße auf der Karte dieses kleinen Bereichs – die verwechselbaren Nachbarn liegen direkt daneben.', streets: shuffle(c.streets), area: carea, hideLabels: ids },
        ...(tasks.length ? [{ kind: 'net' as const, title: `Markierte Straße erkennen (${tasks.length})`, reason: 'Eine Straße ist markiert – zur Auswahl stehen ihre engsten Nachbarn.', tasks, area: carea, hideLabels: ids }] : []),
      ],
    });
    setRun((x) => x + 1);
  };

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !ready) return <Loading />;
  if (plan)
    return (
      <SessionRunner
        key={run}
        ds={ds}
        plan={plan}
        title="Nachbarstraßen"
        autoStart
        againLabel="Weiterer Bereich"
        onAgain={() => {
          setPlan(null);
          compute();
        }}
      />
    );
  const districts = cluster ? [...new Set(cluster.streets.map((s) => s.d[0]?.n).filter(Boolean))] : [];
  return (
    <Page title="Nachbarstraßen">
      <p className="muted small">Trainiert eng beieinanderliegende, leicht verwechselbare Straßen eines kleinen Bereichs: erst jede Straße auf der Karte finden, dann eine markierte Straße unter ihren Nachbarn erkennen.</p>
      <div className="card compact-form">
        <AreaSelect ds={ds} value={areaKey} onChange={setKey} />
        <div className="field">
          <span>Wie nah beieinander?</span>
          <Segmented ariaLabel="Nähe" small value={closeness} onChange={(v) => setCloseness(v as Closeness)} options={(Object.keys(CLOSENESS) as Closeness[]).map((k) => ({ value: k, label: CLOSENESS[k].label }))} />
          <p className="muted small">{CLOSENESS[closeness].text} zwischen den Straßenverläufen (nicht nur den Mittelpunkten).</p>
        </div>
      </div>
      <section className="card nb-preview" data-testid="nb-preview">
        <header className="card-head">
          <h2>Bereich</h2>
          <span className="muted small">{picking ? 'Tippe auf die Karte' : districts.join(', ')}</span>
        </header>
        <MapView
          ds={ds}
          onReady={setHandle}
          className="nb-map"
          maximizable={false}
          imagery={settings.imagery}
          onClick={(p) => {
            if (!picking) return;
            setPicking(false);
            compute(p);
          }}
          label="Vorschau des Bereichs"
        />
        {cluster === undefined ? (
          <p className="muted small">Suche verwechselbare Nachbarstraßen …</p>
        ) : cluster === null ? (
          <p className="notice small" data-testid="nb-none">
            Hier ließ sich keine passende Gruppe bilden (zu wenige benannte Straßen in dieser Nähe). Wähle eine größere Nähe, einen anderen Bereich oder ein anderes Trainingsgebiet.
          </p>
        ) : (
          <p className="small" data-testid="nb-facts">
            <strong>{cluster.streets.length} Straßen</strong> · jede höchstens {Math.max(5, cluster.maxGap)} m von der nächsten entfernt
            {cluster.parallelPairs > 0 && <> · {cluster.parallelPairs} parallel verlaufende {cluster.parallelPairs === 1 ? 'Paar' : 'Paare'}</>} · Ausdehnung ca. {Math.round(cluster.span / 50) * 50} m
          </p>
        )}
        <div className="row wrap">
          <button type="button" className="btn primary big" disabled={!cluster} onClick={start} data-testid="nb-start">
            Training starten
          </button>
          <button type="button" className="btn" onClick={() => compute()} data-testid="nb-other">
            Anderer Bereich
          </button>
          <button type="button" className={`btn ${picking ? 'selected' : ''}`} aria-pressed={picking} onClick={() => setPicking((v) => !v)} data-testid="nb-pick">
            {picking ? 'Abbrechen' : 'Auf der Karte wählen'}
          </button>
        </div>
      </section>
    </Page>
  );
}
