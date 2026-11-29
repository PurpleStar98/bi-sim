import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import type { Difficulty } from '../learning/quiz';
import type { RunSummary } from '../learning/session';
import { isDue } from '../learning/srs';
import { NetworkRunner } from '../modules/NetworkRunner';
import { allItems } from '../storage/db';
import { TASK_LABEL, TaskFactory, type NetworkTask, type TaskType } from '../tasks/networkTasks';
import { ErrorBox, Loading } from '../components/ui';
import { Page } from '../components/Layout';
import { SeriesModeField } from '../components/SeriesModeField';
import { Summary } from '../components/Summary';
import { DifficultySelect } from './QuizPage';
import { AreaSelect, useArea } from '../components/AreaSelect';

export function KreuzungPage() {
  const { ds, error } = useDataset();
  const [params] = useSearchParams();
  const urlArea = params.get('area') ?? (params.get('district') ? `d:${params.get('district')}` : null);
  const { key: areaKey, area, setKey: setAreaKey } = useArea(ds, urlArea);
  const [difficulty, setDifficulty] = useState<Difficulty>(2);
  const [types, setTypes] = useState<TaskType[]>(Object.keys(TASK_LABEL) as TaskType[]);
  const [count, setCount] = useState(10);
  const [tasks, setTasks] = useState<NetworkTask[] | null>(null);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds) return <Loading />;
  const start = async () => {
    const items = [...(await allItems('intersection')), ...(await allItems('relation'))].filter((i) => isDue(i)).sort((a, b) => a.due - b.due);
    const t = new TaskFactory(ds).generate({ count, area, types, difficulty, dueKeys: items.map((i) => i.id) });
    if (!t.length) return setInfo('Für diese Auswahl ließen sich keine eindeutigen Aufgaben erzeugen. Wähle mehr Aufgabentypen oder eine höhere Schwierigkeit.');
    setInfo(null);
    setSummary(null);
    setTasks(t);
    setRun((r) => r + 1);
  };
  if (tasks && !summary) return <NetworkRunner key={run} ds={ds} tasks={tasks} area={area} onDone={setSummary} />;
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
        {info && <p className="notice">{info}</p>}
        <button type="button" className="btn primary big" onClick={start} disabled={!types.length} data-testid="net-start">
          Training starten
        </button>
      </div>
    </Page>
  );
}
