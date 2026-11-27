import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { Dataset, Street } from '../data/dataset';
import { FLAG_CAR } from '../data/dataset';
import { useDataset } from '../data/useDataset';
import { resolveArea, useAreas, type TrainingArea } from '../data/areas';
import { formatDistance, type LngLat } from '../geo/geo';
import { ERROR_LABEL } from '../learning/quiz';
import { MapView, type LineOverlay, type MapHandle } from '../map/MapView';
import { useSettings } from '../settings/settings';
import { DIMENSIONS, LEVEL_COLOR, LEVEL_LABEL, MODE_LABEL, streetEstimate, topErrors, type Estimate, type Level, type Mode, type StreetKnowledge } from '../stats/knowledge';
import { useKnowledge } from '../stats/useKnowledge';
import { AreaSelect } from '../components/AreaSelect';
import { ErrorBox, Loading, pct } from '../components/ui';

const LEVELS: Level[] = ['none', 'rot', 'orange', 'gelb', 'gruen'];
const MODULE_LABEL: Record<string, string> = { quiz: 'Straßenquiz', kreuzung: 'Kreuzungen/Netz', route: 'Routen', simulation: 'Simulation', stadtteil: 'Stadtbezirk' };
const QUALITY_LABEL = { keine: 'keine Daten', gering: 'wenige Daten (1–2)', ausreichend: 'ausreichend (3–5)', gut: 'gut (≥ 6, mehrere Tage)' };

interface Row {
  s: Street;
  k: StreetKnowledge | undefined;
  est: Estimate;
}

export function HeatmapPage() {
  const { ds, error } = useDataset();
  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (!ds) return <Loading />;
  return <Heatmap ds={ds} />;
}

function Heatmap({ ds }: { ds: Dataset }) {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { settings, update } = useSettings();
  const { areas, save } = useAreas();
  const { model } = useKnowledge(ds);
  const [areaKeyLocal, setAreaKeyLocal] = useState<string | null>(params.get('area'));
  const areaKey = areaKeyLocal ?? settings.areaKey;
  const area = areas ? resolveArea(ds, areaKey, areas) : null;
  const [mode, setMode] = useState<Mode>((params.get('mode') as Mode) || 'gesamt');
  const [levels, setLevels] = useState<Set<Level>>(new Set(LEVELS));
  const [onlyDue, setOnlyDue] = useState(false);
  const [onlyLowData, setOnlyLowData] = useState(false);
  const [selected, setSelected] = useState<Street | null>(null);
  const [handle, setHandle] = useState<MapHandle | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const rows: Row[] | null = useMemo(() => {
    if (!model) return null;
    const now = Date.now();
    return ds.streets.map((s) => {
      const k = model.streets.get(s.idx);
      return { s, k, est: streetEstimate(k, mode, now) };
    });
  }, [ds, model, mode]);

  const base = useMemo(() => (rows ? rows.filter((r) => !area || area.hasStreet(r.s)) : []), [rows, area]);
  const visible = useMemo(
    () => base.filter((r) => levels.has(r.est.level) && (!onlyDue || (r.k?.due ?? 0) > 0) && (!onlyLowData || r.est.quality === 'gering')),
    [base, levels, onlyDue, onlyLowData],
  );

  const stats = useMemo(() => {
    const c = { total: base.length, trained: 0, gruen: 0, due: 0, weak: 0, untrained: 0, low: 0 };
    for (const r of base) {
      if (r.est.level === 'none') c.untrained++;
      else c.trained++;
      if (r.est.level === 'gruen') c.gruen++;
      if (r.est.level === 'rot' || r.est.level === 'orange') c.weak++;
      if (r.est.quality === 'gering') c.low++;
      if ((r.k?.due ?? 0) > 0) c.due++;
    }
    return c;
  }, [base]);

  const districts = useMemo(() => {
    if (!rows) return [];
    return ds.meta.districts.map((d) => {
      const list = rows.filter((r) => r.s.d[0]?.n === d);
      const counts: Record<Level, number> = { none: 0, rot: 0, orange: 0, gelb: 0, gruen: 0 };
      let due = 0;
      let sum = 0;
      let n = 0;
      for (const r of list) {
        counts[r.est.level]++;
        if ((r.k?.due ?? 0) > 0) due++;
        if (r.est.value !== null) {
          sum += r.est.value;
          n++;
        }
      }
      return { name: d, total: list.length, counts, due, avg: n ? sum / n : NaN };
    });
  }, [rows, ds]);

  // Karte einfärben: je Stufe eine Ebene; wenige Daten = gestrichelt/blasser
  useEffect(() => {
    if (!handle || !rows) return;
    const groups = new Map<string, LngLat[][]>();
    for (const r of visible) {
      const low = r.est.quality === 'gering';
      const key = `${r.est.level}|${low ? 1 : 0}`;
      const g = groups.get(key) ?? [];
      for (const i of r.s.e) g.push(ds.edges[i].coords);
      groups.set(key, g);
    }
    for (const lv of LEVELS)
      for (const low of [0, 1]) {
        const coords = groups.get(`${lv}|${low}`) ?? [];
        const ov: LineOverlay[] = coords.length ? [{ coords, color: LEVEL_COLOR[lv], width: lv === 'none' ? 2 : 3.5, opacity: lv === 'none' ? 0.55 : low ? 0.6 : 0.95, dash: low ? [1.5, 1] : undefined }] : [];
        handle.setLines(`heat-${lv}-${low}`, ov);
      }
  }, [handle, visible, rows, ds]);

  useEffect(() => {
    if (!handle) return;
    if (selected) handle.setLines('sel', [{ coords: ds.streetLines(selected), color: '#1f6feb', width: 8, opacity: 0.9, casing: true }]);
    else handle.clear('sel');
  }, [handle, selected, ds]);

  useEffect(() => {
    if (handle) handle.fit(area?.bbox ?? ds.meta.bbox, { padding: 15, duration: 300 });
  }, [handle, area, ds]);

  if (!rows || !areas) return <Loading text="Berechne Kenntnisstand …" />;

  const onClick = (p: LngLat, mpp: number) => {
    const near = ds.edgesNear(p, Math.max(20, mpp * 14), (e) => e.street >= 0)[0];
    setSelected(near ? ds.streets[near.edge.street] : null);
  };
  const toggleLevel = (l: Level) =>
    setLevels((cur) => {
      const n = new Set(cur);
      if (n.has(l)) n.delete(l);
      else n.add(l);
      return n.size ? n : new Set(LEVELS);
    });
  const q = (extra: string) => `/fokus?area=${encodeURIComponent(areaKey)}&mode=${mode}&${extra}`;
  const saveAsArea = async () => {
    if (!visible.length || visible.length > 1500) return setMsg('Bitte zuerst so filtern, dass höchstens 1.500 Straßen angezeigt werden.');
    const name = prompt('Name des neuen Trainingsgebiets:', `${MODE_LABEL[mode]}: Auswahl ${new Date().toLocaleDateString('de-DE')}`);
    if (!name) return;
    const a: TrainingArea = { id: `g${Date.now().toString(36)}`, name, districts: [], polygons: [], streets: visible.map((r) => r.s.id), created: Date.now() };
    await save(a);
    setMsg(`Trainingsgebiet „${name}“ mit ${visible.length} Straßen gespeichert.`);
  };
  // Vorschlag: Bezirk mit dem größten Handlungsbedarf – nur aus Straßen des gewählten Gebiets
  const need = new Map<string, { name: string; weak: number; due: number }>();
  for (const r of base) {
    const d = r.s.d[0]?.n;
    if (!d) continue;
    const e = need.get(d) ?? { name: d, weak: 0, due: 0 };
    if (r.est.level === 'rot' || r.est.level === 'orange') e.weak++;
    if ((r.k?.due ?? 0) > 0) e.due++;
    need.set(d, e);
  }
  const focusDistrict = [...need.values()].sort((a, b) => b.weak + b.due - (a.weak + a.due))[0];
  const selRow = selected ? rows[selected.idx] : null;

  return (
    <div className="heat-layout">
      <div className="heat-map">
        <MapView ds={ds} onReady={setHandle} onClick={onClick} className="heat-mapview" showDistricts>
          <div className="heat-legend" data-testid="heat-legend">
            {LEVELS.map((l) => (
              <button key={l} type="button" className={`legend-chip ${levels.has(l) ? 'on' : ''}`} onClick={() => toggleLevel(l)} aria-pressed={levels.has(l)} title="Stufe ein-/ausblenden">
                <span className="swatch" style={{ background: LEVEL_COLOR[l] }} />
                {LEVEL_LABEL[l]}
              </button>
            ))}
          </div>
        </MapView>
        {selRow && <StreetDetail ds={ds} row={selRow} onClose={() => setSelected(null)} onTrain={() => nav(`/fokus?streets=${encodeURIComponent(selRow.s.id)}&mode=${mode}`)} />}
      </div>
      <div className="heat-panel">
        <h1>Ortskenntnis</h1>
        <div className="field">
          <span>Ansicht</span>
          <select value={mode} onChange={(e) => setMode(e.target.value as Mode)} data-testid="heat-mode">
            {(['gesamt', ...DIMENSIONS] as Mode[]).map((m) => (
              <option key={m} value={m}>
                {MODE_LABEL[m]}
              </option>
            ))}
          </select>
        </div>
        <AreaSelect ds={ds} value={areaKey} onChange={(k) => setAreaKeyLocal(k)} />
        {areaKey !== settings.areaKey && (
          <button type="button" className="link-btn small" onClick={() => update({ areaKey })}>
            Dieses Gebiet als Standard für alle Trainings übernehmen
          </button>
        )}
        <div className="chips">
          <label className={`chip ${onlyDue ? 'on' : ''}`}>
            <input type="checkbox" checked={onlyDue} onChange={(e) => setOnlyDue(e.target.checked)} /> nur fällige
          </label>
          <label className={`chip ${onlyLowData ? 'on' : ''}`}>
            <input type="checkbox" checked={onlyLowData} onChange={(e) => setOnlyLowData(e.target.checked)} /> nur wenige Daten
          </label>
        </div>
        <div className="heat-stats" data-testid="heat-stats">
          <div><strong>{stats.total}</strong><span>Straßen im Gebiet</span></div>
          <div><strong>{stats.trained}</strong><span>trainiert ({pct(stats.total ? stats.trained / stats.total : NaN)})</span></div>
          <div><strong>{stats.gruen}</strong><span>gefestigt ({pct(stats.total ? stats.gruen / stats.total : NaN)})</span></div>
          <div><strong>{stats.weak}</strong><span>schwach/unsicher</span></div>
          <div><strong>{stats.due}</strong><span>mit fälliger Wiederholung</span></div>
          <div><strong>{stats.untrained}</strong><span>untrainiert</span></div>
          <div><strong>{stats.low}</strong><span>wenige Daten (1–2)</span></div>
          <div><strong>{visible.length}</strong><span>angezeigt (Filter)</span></div>
        </div>
        {msg && <p className="notice">{msg}</p>}
        <div className="heat-actions">
          <Link className="btn primary" to={q('set=weak')} data-testid="train-weak">
            Schwache trainieren ({stats.weak})
          </Link>
          <Link className="btn" to={q('set=due')}>
            Fällige wiederholen ({stats.due})
          </Link>
          <Link className="btn" to={q('set=untrained')}>
            Neue Straßen ({stats.untrained})
          </Link>
          <Link className="btn" to={q('set=weak&kind=sim')}>
            Simulation in schwachen Bereichen
          </Link>
          <button type="button" className="btn" onClick={saveAsArea}>
            Angezeigte als Trainingsgebiet speichern
          </button>
          <Link className="btn" to="/gebiete/neu">
            Gebiet zeichnen
          </Link>
        </div>
        {focusDistrict && focusDistrict.weak + focusDistrict.due > 0 && (
          <p className="suggestion">
            <strong>Vorschlag:</strong> In {focusDistrict.name} gibt es {focusDistrict.weak} schwache/unsichere Straßen und {focusDistrict.due} mit fälliger Wiederholung.{' '}
            <Link to={`/fokus?area=${encodeURIComponent(`d:${focusDistrict.name}`)}&mode=${mode}&set=weak`}>Gezielt trainieren</Link>
          </p>
        )}
        <h2>Stadtbezirke</h2>
        <ul className="heat-districts">
          {districts.map((d) => (
            <li key={d.name} className={areaKey === `d:${d.name}` ? 'active' : ''}>
              <button type="button" className="district-btn" onClick={() => setAreaKeyLocal(`d:${d.name}`)} title="Heatmap auf diesen Bezirk filtern">
                <span className="grow">{d.name}</span>
                <span className="muted small">
                  {d.total - d.counts.none}/{d.total} trainiert · {d.counts.gruen} gefestigt · {d.counts.rot + d.counts.orange} schwach · {d.due} fällig
                </span>
              </button>
              <div className="stack">
                {(['gruen', 'gelb', 'orange', 'rot'] as Level[]).map((l) => (d.counts[l] ? <div key={l} className="stack-seg" style={{ width: `${(d.counts[l] / Math.max(1, d.total)) * 100}%`, background: LEVEL_COLOR[l] }} title={`${LEVEL_LABEL[l]}: ${d.counts[l]}`} /> : null))}
              </div>
              <Link className="small" to={`/fokus?area=${encodeURIComponent(`d:${d.name}`)}&mode=${mode}&set=auto`}>
                Bezirk trainieren
              </Link>
            </li>
          ))}
        </ul>
        <details className="small">
          <summary>Wie wird die Kenntnis bewertet?</summary>
          <ul>
            <li>Grundlage sind alle deine Antworten, die eine Straße betreffen (Quiz, Kreuzungen, Zusammenhänge, Routen, Simulation). Jede Ansicht nutzt nur die passenden Aufgaben.</li>
            <li>Schätzwert = gewichteter Mittelwert deiner Ergebnisse mit einer vorsichtigen Annahme von 35 % (Gewicht 1,5). Ältere Antworten zählen weniger (Halbwertszeit 60 Tage). Ein einzelner Treffer ergibt deshalb höchstens „Mittel“.</li>
            <li>Stufen: Schwach &lt; 45 % ≤ Unsicher &lt; 60 % ≤ Mittel &lt; 80 % ≤ Gefestigt.</li>
            <li>„Gefestigt“ zusätzlich nur bei mind. 3 Antworten, richtigen Antworten an mind. 2 Tagen, stabilen Ergebnissen, richtiger letzter Antwort und Übung in den letzten 90 Tagen.</li>
            <li>Gesamtkenntnis: „Gefestigt“ erst mit Belegen aus mind. zwei Kompetenzen – ein gutes Straßenquiz allein ist keine umfassende Ortskenntnis.</li>
            <li>Grau = noch keine Daten (nicht „schlecht“). Gestrichelt = nur 1–2 Antworten, Einstufung unsicher.</li>
            <li>Die Färbung gilt je Straße (alle Abschnitte einer Straße gleich).</li>
          </ul>
        </details>
      </div>
    </div>
  );
}

function StreetDetail({ ds, row, onClose, onTrain }: { ds: Dataset; row: Row; onClose: () => void; onTrain: () => void }) {
  const { s, k } = row;
  const now = Date.now();
  const modes: Mode[] = ['gesamt', ...DIMENSIONS];
  const errs = topErrors(k).slice(0, 3);
  const modules = new Set<string>();
  for (const e of Object.values(k?.dims ?? {})) for (const m of e!.modules) modules.add(m);
  const hints: string[] = [];
  if (s.dup) hints.push(`Name kommt ${s.dup}× in Bielefeld vor – hier: ${s.d[0]?.n ?? 'Bezirk unbekannt'}`);
  if (s.len < 80) hints.push('sehr kurze Straße – Lage schwer eindeutig zu bewerten');
  if (!s.e.some((i) => ds.edges[i].flags & FLAG_CAR)) hints.push('für Kfz nicht freigegeben (laut OSM)');
  if (s.cul) hints.push('Sackgasse/Stichstraße laut Daten');
  if (s.d.length > 1) hints.push(`verläuft durch ${s.d.length} Bezirke`);
  return (
    <div className="sheet street-detail" data-testid="street-detail">
      <div className="sheet-head">
        <strong>{ds.streetLabel(s)}</strong>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen">
          ✕
        </button>
      </div>
      <p className="muted small">
        {s.d.map((d) => `${d.n}${s.d.length > 1 ? ` (${Math.round(d.s * 100)} %)` : ''}`).join(', ') || 'Bezirk unbekannt'} · {formatDistance(s.len)}
        {k?.due ? ` · ${k.due} fällige Wiederholung(en)` : ''}
      </p>
      <table className="table compact">
        <tbody>
          {modes.map((m) => {
            const e = streetEstimate(k, m, now);
            return (
              <tr key={m}>
                <td>{MODE_LABEL[m]}</td>
                <td>
                  <span className="level-chip" style={{ background: LEVEL_COLOR[e.level] }}>
                    {LEVEL_LABEL[e.level]}
                  </span>
                </td>
                <td className="num">{e.n ? `${e.n}×` : '–'}</td>
                <td className="num">{e.accuracy !== null ? pct(e.accuracy) : '–'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="small">
        Datenlage: {QUALITY_LABEL[row.est.quality]}
        {row.est.last ? ` · zuletzt ${new Date(row.est.last).toLocaleDateString('de-DE')}` : ''}
        {modules.size ? ` · geübt in: ${[...modules].map((m) => MODULE_LABEL[m] ?? m).join(', ')}` : ''}
      </p>
      {row.est.notes.length > 0 && <p className="muted small">Hinweis: {row.est.notes.join('; ')}</p>}
      {errs.length > 0 && <p className="small">Wissenslücken: {errs.map(([e, n]) => `${ERROR_LABEL[e] ?? e} (${n}×)`).join(', ')}</p>}
      {hints.length > 0 && <p className="muted small">Datenhinweise: {hints.join(' · ')}</p>}
      <button type="button" className="btn primary block" onClick={onTrain} data-testid="train-street">
        Diese Straße gezielt trainieren
      </button>
    </div>
  );
}
