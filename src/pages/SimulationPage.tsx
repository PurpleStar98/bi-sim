import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDataset } from '../data/useDataset';
import { SimulationRunner } from '../modules/SimulationRunner';
import { SimStageRunner, STAGES, type Help } from '../modules/SimStageRunner';
import { useSettings } from '../settings/settings';
import { useKnowledge } from '../stats/useKnowledge';
import { streetEstimate } from '../stats/knowledge';
import { simStageFor } from '../learning/planner';
import { ErrorBox, Loading, pct, Segmented } from '../components/ui';
import { Page } from '../components/Layout';
import { SeriesModeField } from '../components/SeriesModeField';
import { AreaSelect, useArea } from '../components/AreaSelect';
import { StartSelect, useChosenStart } from '../components/StartSelect';

const LABEL: Record<string, string> = { strasse: 'Straße erkannt', naechste: 'Nächste Querstraße', abbiegen: 'Abbiegen', richtung: 'Himmelsrichtung', bezirk: 'Stadtbezirk', hauptstrasse: 'Nächste Hauptstraße', position: 'Position auf der Karte', ziel: 'Ziel auf der Karte gefunden', route: 'Route zum Ziel' };

export function SimulationPage() {
  const { ds, error } = useDataset();
  const { settings } = useSettings();
  const { key: areaKey, area, setKey: setAreaKey } = useArea(ds);
  const { model } = useKnowledge(ds);
  const chosen = useChosenStart(ds);
  const fixedStart = useMemo(() => (chosen ? { node: chosen.node, label: chosen.sp.name, street: chosen.street } : null), [chosen?.node, chosen?.sp.name, chosen?.street]);
  const [withRoute, setWithRoute] = useState(true);
  const hasToken = /^MLY\|/.test(settings.mapillaryToken.trim());
  const [useSV, setUseSV] = useState(settings.photoSource !== 'none');
  const [running, setRunning] = useState<{ n: number; stage: number } | null>(null);
  const [result, setResult] = useState<Record<string, number> | null>(null);
  /** Einzelaufgaben-Folge (Stufe 1–3): Ergebnisse der bisherigen Aufgaben dieser Runde */
  const [units, setUnits] = useState<{ stage: number; avg: number; scores: Record<string, number> }[]>([]);
  const [helpSel, setHelpSel] = useState<'auto' | Help>('auto');

  const info = useMemo(() => {
    if (!model) return null;
    const ks = [...model.streets.values()];
    const trained = ks.filter((k) => streetEstimate(k, 'gesamt').level !== 'none').length;
    const sims = ks.map((k) => streetEstimate(k, 'simulation')).filter((e) => e.value !== null);
    const simAvg = sims.length ? sims.reduce((a, e) => a + (e.value ?? 0), 0) / sims.length : NaN;
    const autoHelp: Help = simAvg >= 0.8 ? 'frei' : simAvg >= 0.6 ? 'eingabe' : 'auswahl';
    const locked7 = trained < 150 || !(simAvg >= 0.6);
    return { trained, simAvg, autoHelp, locked7, recommended: simStageFor(model) };
  }, [model]);

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds || !info) return <Loading />;
  const help = helpSel === 'auto' ? info.autoHelp : helpSel;
  if (running && !result) {
    if (running.stage === 0) return <SimulationRunner key={running.n} ds={ds} area={area} withRoute={withRoute} useStreetView={useSV} onDone={(s) => setResult(s)} />;
    const single = running.stage <= 3;
    return (
      <SimStageRunner
        key={running.n}
        ds={ds}
        stage={running.stage}
        area={area}
        help={help}
        useStreetView={useSV}
        fixedStart={running.stage >= 4 ? fixedStart : null}
        onDone={(v, s) => {
          if (single && v !== null) setUnits((u) => [...u, { stage: running.stage, avg: v, scores: s ?? {} }]);
          setResult(s ?? {});
        }}
        onNext={
          single
            ? (v, s) => {
                // Einzelaufgabe abgeschlossen: direkt die nächste Aufgabe derselben Stufe
                if (v !== null) setUnits((u) => [...u, { stage: running.stage, avg: v, scores: s ?? {} }]);
                setRunning((r) => ({ n: (r?.n ?? 0) + 1, stage: running.stage }));
              }
            : undefined
        }
      />
    );
  }
  const start = (stage: number) => {
    setResult(null);
    setUnits([]);
    setRunning((r) => ({ n: (r?.n ?? 0) + 1, stage }));
  };
  return (
    <Page title="Orientierungssimulation">
      {result && (
        <div className="card summary" data-testid="sim-summary">
          <h2>Ergebnis</h2>
          {units.length > 1 && (
            <p data-testid="sim-units">
              {units.length} Aufgaben · Ø {pct(units.reduce((a, u) => a + u.avg, 0) / units.length)} – zuletzt:
            </p>
          )}
          <table className="table">
            <tbody>
              {Object.entries(result).map(([k, v]) => (
                <tr key={k}>
                  <td>{LABEL[k] ?? (k.startsWith('strasse') ? 'Straße während der Fahrt' : k)}</td>
                  <td className="num">{pct(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {running && (
            <button type="button" className="btn primary" onClick={() => start(running.stage)} data-testid="sim-again">
              {running.stage <= 3 && running.stage > 0 ? 'Weitere Aufgaben dieser Stufe' : 'Gleiche Stufe nochmal'}
            </button>
          )}
        </div>
      )}
      <div className="card form">
        <AreaSelect ds={ds} value={areaKey} onChange={setAreaKey} />
        <StartSelect note="Gilt für Stufe 4–7 (Strecken und Route im Kopf). Stufe 1–3 brauchen einen unbekannten Ort." />
        <SeriesModeField />
        <div className="field">
          <span>Hilfestellung bei Straßennamen</span>
          <Segmented<'auto' | Help>
            ariaLabel="Hilfestellung"
            value={helpSel}
            onChange={setHelpSel}
            options={[
              { value: 'auto', label: `Automatisch (${info.autoHelp === 'auswahl' ? 'Auswahl' : info.autoHelp === 'eingabe' ? 'Eingabe' : 'frei'})` },
              { value: 'auswahl', label: 'Auswahl' },
              { value: 'eingabe', label: 'Eingabe mit Vorschlägen' },
              { value: 'frei', label: 'Freie Eingabe' },
            ]}
          />
          <p className="muted small">Automatisch: Die Hilfen werden reduziert, sobald deine Simulationsergebnisse gut sind (ab 60 % Eingabe mit Vorschlägen, ab 80 % freie Eingabe).</p>
        </div>
        <label className="check">
          <input type="checkbox" checked={useSV} onChange={(e) => setUseSV(e.target.checked)} /> Straßenfotos verwenden, wo vorhanden ({hasToken ? 'Mapillary' : <Link to="/einstellungen#streetview">Panoramax – mehr mit Mapillary-Token</Link>})
        </label>
      </div>
      <div className="stage-list">
        {STAGES.map((s) => {
          const locked = s.n === 7 && info.locked7;
          return (
            <button key={s.n} type="button" className={`stage-card ${locked ? 'locked' : ''}`} onClick={() => (!locked || confirm('Stufe 7 ist für eine gute Grundlage gedacht (mind. 150 trainierte Straßen und ≥ 60 % in Simulationen). Trotzdem starten?')) && start(s.n)} data-testid={`stage-${s.n}`}>
              <span className="stage-num">{s.n}</span>
              <span>
                <strong>{s.title}</strong>
                {s.n === info.recommended && <span className="pill"> empfohlen</span>}
                {locked && <span className="pill"> noch gesperrt</span>}
                <br />
                <span className="muted small">{s.text}</span>
              </span>
            </button>
          );
        })}
        <button type="button" className="stage-card" onClick={() => start(0)} data-testid="sim-start">
          <span className="stage-num">★</span>
          <span>
            <strong>Komplett-Simulation</strong>
            <br />
            <span className="muted small">Straße erkennen → Querstraße → Position → Ziel suchen → Route zeichnen (in Fahrtrichtung).</span>
            <label className="check small" onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={withRoute} onChange={(e) => setWithRoute(e.target.checked)} /> mit Routenaufgabe
            </label>
          </span>
        </button>
      </div>
      <p className="muted small">
        Deine Grundlage: {info.trained} trainierte Straßen · Simulation Ø {Number.isFinite(info.simAvg) ? pct(info.simAvg) : 'noch keine Daten'}. Empfohlene Stufe: {info.recommended}.
      </p>
    </Page>
  );
}
