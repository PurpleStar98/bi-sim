import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dataset } from '../data/dataset';
import { loadLandmarks, type Landmark } from '../data/landmarks';
import { formatDistance, haversine, type LngLat } from '../geo/geo';
import { CLUE_COST, placeText, streetClues } from '../learning/streetClues';
import { knownStreets } from '../map/useKnownLabels';
import type { Place } from '../tasks/routeTasks';
import { InfoPanel } from './InfoPanel';
import { useStepState } from './StepMemory';

export interface ClueStreet {
  /** Index in ds.streets */
  street: number;
  /** Rolle in der Aufgabe („Ziel“, „Start“, „Abzweig“) */
  role: string;
}

/** Straßen eines Ortes (Kreuzung oder Straße) für die Orientierungshilfe */
// eslint-disable-next-line react-refresh/only-export-components
export function placeStreets(ds: Dataset, p: Place, role: string): ClueStreet[] {
  if (p.street !== undefined && p.street >= 0) return [{ street: p.street, role }];
  const it = ds.intersections.find((i) => (p.intersectionId ? i.id === p.intersectionId : i.n === p.node));
  const ids = it ? it.s : [...new Set(ds.adj[p.node].map((e) => ds.edges[e].street).filter((s) => s >= 0))];
  return ids.slice(0, 3).map((street) => ({ street, role }));
}

/** ab dieser Entfernung (m) wird erklärt, dass die Aufgabe nicht genau am gespeicherten Punkt beginnt */
// eslint-disable-next-line react-refresh/only-export-components
export const OWN_GAP = 40;

/** Eigener Startpunkt: Straße, an der die Aufgabe tatsächlich beginnt, und Abstand zum gespeicherten Punkt */
export function StartNote({ ds, start }: { ds: Dataset; start: Place }) {
  if (!start.own) return null;
  const gap = haversine(start.own, start.point);
  return (
    <div className="muted small" data-testid="own-start-note">
      Start {placeText(ds, start.node, '')}
      {gap > OWN_GAP ? ` – nächste befahrbare Stelle, ca. ${formatDistance(gap)} vom gespeicherten Punkt` : ''}
    </div>
  );
}

/** ein aufgedeckter Hinweis (Straße, Hinweisart) */
interface Shown {
  s: string;
  id: string;
}

/** Aufgedeckte Hinweise je Straße (bleiben beim Fortsetzen erhalten) */
// eslint-disable-next-line react-refresh/only-export-components
export function useStreetClues(ds: Dataset, streets: ClueStreet[], opts: { from?: LngLat | null; onReveal?: () => void } = {}) {
  const [shown, setShown] = useStepState<Shown[]>('clues.shown', []);
  const [ctx, setCtx] = useState<{ known: Set<number>; landmarks: Landmark[] } | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([knownStreets(ds).catch(() => new Set<number>()), loadLandmarks()]).then(([known, landmarks]) => alive && setCtx({ known, landmarks }));
    return () => {
      alive = false;
    };
  }, [ds]);
  const key = streets.map((s) => `${s.role}:${s.street}`).join('|');
  const from = opts.from ? opts.from.join(',') : '';
  const items = useMemo(() => {
    if (!ctx) return [];
    const seen = new Set<number>();
    return streets
      .filter((s) => s.street >= 0 && !seen.has(s.street) && seen.add(s.street))
      .map((s) => {
        const st = ds.streets[s.street];
        const clues = streetClues(ds, st, { ...ctx, from: opts.from ?? undefined });
        const ids = new Set(shown.filter((x) => x.s === st.id).map((x) => x.id));
        return { ...s, id: st.id, name: ds.streetLabel(st), clues, open: clues.filter((c) => ids.has(c.id)), next: clues.find((c) => !ids.has(c.id)) ?? null };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, ctx, key, from, shown]);
  const reveal = (street: number) => {
    const it = items.find((x) => x.street === street);
    if (!it?.next) return;
    const add = { s: it.id, id: it.next.id };
    setShown((l) => (l.some((x) => x.s === add.s && x.id === add.id) ? l : [...l, add]));
    opts.onReveal?.();
  };
  /** genutzte Hinweise für die Bewertung (wie Tipps; unabhängig davon, ob die Texte schon geladen sind) */
  const used = shown.map((x) => ({ id: x.id, cost: CLUE_COST }));
  return { ready: !!ctx, items, used, reveal };
}
export type StreetCluesCtl = ReturnType<typeof useStreetClues>;

/**
 * „Straße unbekannt?“ – räumliche Hinweise auf Abruf, einer nach dem anderen. Bei mehreren Straßen (Kreuzung,
 * Abzweige) wählt man zuerst, zu welcher Straße man etwas wissen möchte.
 */
export function StreetCluesPanel({ ctl, disabled, note }: { ctl: StreetCluesCtl; disabled?: boolean; note?: string }) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  // neuester Hinweis und „Nächster Hinweis“ bleiben im sichtbaren Teil der Aufgabenleiste
  const end = useRef<HTMLDivElement>(null);
  const opened = ctl.items.reduce((a, i) => a + i.open.length, 0);
  const before = useRef(opened);
  useEffect(() => {
    if (opened > before.current) end.current?.scrollIntoView({ block: 'nearest' });
    before.current = opened;
  }, [opened]);
  if (!ctl.ready || !ctl.items.length) return null;
  const withUsed = ctl.items.find((i) => i.open.length > 0);
  const cur = ctl.items.find((i) => i.street === sel) ?? withUsed ?? ctl.items[0];
  const n = cur.open.length;
  const next = cur.next;
  if (!open && !withUsed)
    return disabled ? null : (
      <button
        type="button"
        className="btn clue-open"
        onClick={() => {
          setOpen(true);
          if (ctl.items.length === 1) ctl.reveal(cur.street);
        }}
        data-testid="clues-open"
      >
        <span aria-hidden="true">🧭</span> Straße unbekannt? Hinweise zur Lage
      </button>
    );
  return (
    <InfoPanel id="orientierung" title="Lagehinweise" summary={`${cur.name} · ${n} von ${cur.clues.length}`} head={<strong className="ip-title">Lagehinweise: {cur.name}</strong>} className="clue-panel" testId="street-clues">
      {ctl.items.length > 1 && (
        <div className="clue-streets" role="radiogroup" aria-label="Straße wählen">
          {ctl.items.map((i) => (
            <button key={i.street} type="button" role="radio" aria-checked={i.street === cur.street} className={`clue-street ${i.street === cur.street ? 'active' : ''}`} onClick={() => setSel(i.street)}>
              <span className="muted">{i.role}</span> {i.name}
            </button>
          ))}
        </div>
      )}
      {n > 0 && (
        <ul className="clue-list" aria-live="polite" data-testid="clue-list">
          {cur.open.map((c) => (
            <li key={c.id}>
              <strong>{c.title}:</strong> {c.text}
            </li>
          ))}
        </ul>
      )}
      {!disabled &&
        (next ? (
          <button type="button" className="btn clue-next" onClick={() => ctl.reveal(cur.street)} data-testid="clue-next">
            {n ? 'Nächster Hinweis' : 'Ersten Hinweis zeigen'}: {next.title} ({n + 1}/{cur.clues.length})
          </button>
        ) : (
          <p className="muted small">Keine weiteren Hinweise zu dieser Straße.</p>
        ))}
      {!disabled && note && n === 0 && <p className="muted small">{note}</p>}
      <div ref={end} className="clue-end" />
    </InfoPanel>
  );
}
