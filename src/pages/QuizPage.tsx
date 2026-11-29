import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Street } from '../data/dataset';
import { useDataset } from '../data/useDataset';
import { candidateStreets, selectStreets, type Difficulty, type SelectionMode } from '../learning/quiz';
import { itemMap } from '../learning/service';
import type { RunSummary } from '../learning/session';
import { QuizRunner } from '../modules/QuizRunner';
import { useSettings } from '../settings/settings';
import { ErrorBox, Loading, Segmented } from '../components/ui';
import { Page } from '../components/Layout';
import { SeriesModeField } from '../components/SeriesModeField';
import { Summary } from '../components/Summary';
import { AreaSelect, useArea } from '../components/AreaSelect';

export const MODE_LABEL: Record<SelectionMode, string> = { smart: 'Empfohlen', due: 'Wiederholung', weak: 'Schwächen', new: 'Neue Straßen', random: 'Zufall' };

export function DifficultySelect({ value, onChange }: { value: Difficulty; onChange: (v: Difficulty) => void }) {
  return (
    <div className="field">
      <span>Schwierigkeit</span>
      <Segmented<Difficulty>
        ariaLabel="Schwierigkeit"
        value={value}
        onChange={onChange}
        options={[
          { value: 1, label: 'Leicht', title: 'Hauptstraßen und lange Straßen' },
          { value: 2, label: 'Mittel', title: 'zusätzlich mittellange Straßen' },
          { value: 3, label: 'Schwer', title: 'alle Straßen' },
        ]}
      />
    </div>
  );
}

export function QuizPage() {
  const { ds, error } = useDataset();
  const { settings, update } = useSettings();
  const [params] = useSearchParams();
  const urlArea = params.get('area') ?? (params.get('district') ? `d:${params.get('district')}` : null);
  const { key: areaKey, area, setKey: setAreaKey } = useArea(ds, urlArea);
  const [mode, setMode] = useState<SelectionMode>((params.get('mode') as SelectionMode) || 'smart');
  const [streets, setStreets] = useState<Street[] | null>(null);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [run, setRun] = useState(0);

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds) return <Loading />;

  const start = async () => {
    const items = await itemMap('street');
    const sel = selectStreets(ds, items, { area, difficulty: settings.quizDifficulty, count: settings.quizCount, mode });
    if (!sel.length) {
      setInfo(mode === 'due' ? 'Aktuell sind keine Wiederholungen fällig.' : mode === 'weak' ? 'Noch keine Schwächen erkannt.' : 'Keine passenden Straßen gefunden.');
      return;
    }
    setInfo(sel.length < settings.quizCount ? `Nur ${sel.length} passende Straßen gefunden.` : null);
    setSummary(null);
    setStreets(sel);
    setRun((r) => r + 1);
  };

  if (streets && !summary)
    return <QuizRunner key={run} ds={ds} streets={streets} area={area} timeLimit={settings.quizTimeLimit} onDone={setSummary} />;

  const pool = candidateStreets(ds, area, settings.quizDifficulty).length;
  return (
    <Page title="Straßenquiz">
      {summary && (
        <Summary s={summary} onAgain={start}>
          <button type="button" className="btn" onClick={() => { setStreets(null); setSummary(null); }}>
            Einstellungen
          </button>
        </Summary>
      )}
      {!summary && (
        <div className="card form">
          <p className="muted">Dir wird ein Straßenname genannt. Tippe auf der beschriftungsfreien Karte auf die Stelle, an der du die Straße vermutest.</p>
          <AreaSelect ds={ds} value={areaKey} onChange={setAreaKey} />
          <DifficultySelect value={settings.quizDifficulty} onChange={(v) => update({ quizDifficulty: v })} />
          <SeriesModeField />
          <div className="field">
            <span>Auswahl</span>
            <Segmented<SelectionMode> ariaLabel="Auswahlmodus" value={mode} onChange={setMode} options={(Object.keys(MODE_LABEL) as SelectionMode[]).map((m) => ({ value: m, label: MODE_LABEL[m] }))} />
          </div>
          <div className="field-row">
            <label className="field">
              <span>Fragen</span>
              <select value={settings.quizCount} onChange={(e) => update({ quizCount: Number(e.target.value) })}>
                {[5, 10, 15, 20, 30].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Zeitlimit</span>
              <select value={settings.quizTimeLimit} onChange={(e) => update({ quizTimeLimit: Number(e.target.value) })}>
                <option value={0}>aus</option>
                {[15, 30, 60].map((n) => (
                  <option key={n} value={n}>
                    {n} s
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="muted small">{pool} Straßen in dieser Auswahl.</p>
          {info && <p className="notice">{info}</p>}
          <button type="button" className="btn primary big" onClick={start} data-testid="quiz-start">
            Quiz starten
          </button>
          <p className="muted small">
            Tipp: Gezielt einen Stadtbezirk lernen? <Link to="/stadtteile">Zum Stadtbezirkstraining</Link>
          </p>
        </div>
      )}
    </Page>
  );
}
