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
import { RunFrame, useRun } from '../components/RunHost';
import { resolveArea, useAreas } from '../data/areas';
import { logError } from '../storage/errorLog';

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
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const { areas } = useAreas();
  // laufender Durchgang wird gespeichert und nach Neuladen/Rückkehr fortgesetzt
  const R = useRun<{ streets: Street[]; areaKey: string; timeLimit: number }>('quiz', ds);

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !R.loaded || !areas) return <Loading />;

  const start = async () => {
    try {
      const items = await itemMap('street');
      const sel = selectStreets(ds, items, { area, difficulty: settings.quizDifficulty, count: settings.quizCount, mode });
      if (!sel.length) {
        setInfo(mode === 'due' ? 'Aktuell sind keine Wiederholungen fällig.' : mode === 'weak' ? 'Noch keine Schwächen erkannt.' : 'Keine passenden Straßen gefunden.');
        return;
      }
      setInfo(sel.length < settings.quizCount ? `Nur ${sel.length} passende Straßen gefunden.` : null);
      setSummary(null);
      R.begin({ streets: sel, areaKey, timeLimit: settings.quizTimeLimit }, { title: 'Straßenquiz', areaKey, areaName: area?.name ?? 'Ganz Bielefeld', total: sel.length });
    } catch (e) {
      logError('Straßenquiz starten', e);
      setInfo(`Das Quiz konnte nicht gestartet werden (${(e as Error)?.message ?? e}).`);
    }
  };

  if (R.run && !summary)
    return (
      <RunFrame title="Straßenquiz" resumed={R.run.resumed} memory={R.memory} onEnd={R.end}>
        <QuizRunner
          key={R.run.id}
          ds={ds}
          streets={R.run.payload.streets}
          area={resolveArea(ds, R.run.payload.areaKey, areas)}
          timeLimit={R.run.payload.timeLimit}
          embedded
          onDone={(s) => {
            R.end();
            setSummary(s);
          }}
        />
      </RunFrame>
    );

  const pool = candidateStreets(ds, area, settings.quizDifficulty).length;
  return (
    <Page title="Straßenquiz">
      {summary && (
        <Summary s={summary} onAgain={start}>
          <button type="button" className="btn" onClick={() => setSummary(null)}>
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
