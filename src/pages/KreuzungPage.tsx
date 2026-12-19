import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import { resolveArea, useAreas } from '../data/areas';
import type { Difficulty } from '../learning/quiz';
import type { RunSummary } from '../learning/session';
import { isDue } from '../learning/srs';
import { NetworkRunner } from '../modules/NetworkRunner';
import { allItems } from '../storage/db';
import { logError } from '../storage/errorLog';
import { TASK_LABEL, TaskFactory, type NetworkTask, type TaskType } from '../tasks/networkTasks';
import { ErrorBox, Loading } from '../components/ui';
import { Page } from '../components/Layout';
import { SeriesModeField } from '../components/SeriesModeField';
import { Summary } from '../components/Summary';
import { DifficultySelect } from './QuizPage';
import { AreaSelect, useArea } from '../components/AreaSelect';
import { RunFrame, useRun } from '../components/RunHost';

type KreuzungRun = { tasks: NetworkTask[]; areaKey: string };

/**
 * Kreuzungstraining. Start robust: Aufgaben werden nach dem Antippen sichtbar „zusammengestellt“, ein Fehler bei
 * einzelnen Aufgaben verhindert den Start nicht mehr (TaskFactory.generate überspringt sie), und schlägt doch
 * etwas fehl, erscheint eine Meldung statt eines wirkungslosen Knopfes. Laufende Durchgänge werden gespeichert
 * und nach Neuladen oder Rückkehr fortgesetzt.
 */
export function KreuzungPage() {
  const { ds, error } = useDataset();
  const { areas } = useAreas();
  const [params] = useSearchParams();
  const urlArea = params.get('area') ?? (params.get('district') ? `d:${params.get('district')}` : null);
  const { key: areaKey, area, setKey: setAreaKey } = useArea(ds, urlArea);
  const [difficulty, setDifficulty] = useState<Difficulty>(2);
  const [types, setTypes] = useState<TaskType[]>(Object.keys(TASK_LABEL) as TaskType[]);
  const [count, setCount] = useState(10);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const R = useRun<KreuzungRun>('kreuzung', ds);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !R.loaded || !areas) return <Loading />;

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setInfo(null);
    try {
      // erst die Anzeige „Aufgaben werden zusammengestellt …“ zeichnen lassen
      await new Promise((r) => setTimeout(r, 30));
      const items = [...(await allItems('intersection')), ...(await allItems('relation'))].filter((i) => isDue(i)).sort((a, b) => a.due - b.due);
      const t = new TaskFactory(ds).generate({ count, area, types, difficulty, dueKeys: items.map((i) => i.id), onError: (w, e) => logError(`Aufgabe übersprungen (${w})`, e, { silent: true }) });
      if (!t.length) {
        setInfo('Für diese Auswahl ließen sich keine eindeutigen Aufgaben erzeugen. Wähle mehr Aufgabentypen, eine höhere Schwierigkeit oder ein größeres Trainingsgebiet.');
        return;
      }
      setSummary(null);
      R.begin({ tasks: t, areaKey }, { title: 'Kreuzungen & Netz', areaKey, areaName: area?.name ?? 'Ganz Bielefeld', total: t.length });
    } catch (e) {
      logError('Kreuzungstraining starten', e);
      setInfo(`Das Training konnte nicht gestartet werden (${(e as Error)?.message ?? e}). Bitte erneut versuchen – der Fehler wurde unter „Hilfe & Daten“ protokolliert.`);
    } finally {
      setBusy(false);
    }
  };

  if (R.run) {
    const runArea = resolveArea(ds, R.run.payload.areaKey, areas);
    return (
      <RunFrame title="Kreuzungen & Netz" resumed={R.run.resumed} memory={R.memory} onEnd={R.end}>
        <NetworkRunner
          key={R.run.id}
          ds={ds}
          tasks={R.run.payload.tasks}
          area={runArea}
          embedded
          onDone={(s) => {
            R.end();
            setSummary(s);
          }}
        />
      </RunFrame>
    );
  }
  const toggle = (t: TaskType) => setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  return (
    <Page title="Kreuzungstraining">
      {summary && <Summary s={summary} onAgain={start} />}
      <div className="card form">
        <p className="muted">Aufgaben zu Kreuzungen und Zusammenhängen im Straßennetz. Alle Aufgaben werden aus OSM-Daten erzeugt und nur gestellt, wenn die Antwort eindeutig ist.</p>
        <AreaSelect ds={ds} value={areaKey} onChange={setAreaKey} />
        <DifficultySelect value={difficulty} onChange={setDifficulty} />
        <SeriesModeField />
        <fieldset className="field">
          <legend>Aufgabentypen</legend>
          <div className="chips">
            {(Object.keys(TASK_LABEL) as TaskType[]).map((t) => (
              <label key={t} className={`chip ${types.includes(t) ? 'on' : ''}`}>
                <input type="checkbox" checked={types.includes(t)} onChange={() => toggle(t)} /> {TASK_LABEL[t]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="field">
          <span>Anzahl</span>
          <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {[5, 10, 15, 20].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        {info && (
          <p className="notice" data-testid="net-info">
            {info}
          </p>
        )}
        <button type="button" className="btn primary big" onClick={start} disabled={!types.length || busy} data-testid="net-start" aria-busy={busy}>
          {busy ? 'Aufgaben werden zusammengestellt …' : 'Training starten'}
        </button>
      </div>
    </Page>
  );
}
