import { Link } from 'react-router-dom';
import type { Dataset } from '../data/dataset';
import { startNodeOf, startStreetOf, useStartPoints, type StartPoint } from '../data/startPoints';
import { useSettings } from '../settings/settings';

/** Auswahl: zufälliger Start oder eigener Startpunkt (Auswahl wird gemerkt) */
export function StartSelect({ note }: { note?: string }) {
  const { settings, update } = useSettings();
  const { points } = useStartPoints();
  return (
    <label className="field">
      <span>
        Start{' '}
        <Link to="/startpunkte" className="small">
          (Startpunkte verwalten)
        </Link>
      </span>
      <select value={points?.some((p) => p.id === settings.startPointId) ? settings.startPointId : ''} onChange={(e) => update({ startPointId: e.target.value })} data-testid="start-select">
        <option value="">Zufällig im Gebiet</option>
        {(points ?? []).map((p) => (
          <option key={p.id} value={p.id}>
            Von Startpunkt: {p.name}
          </option>
        ))}
      </select>
      {note && <span className="muted small">{note}</span>}
      {points && points.length === 0 && (
        <span className="muted small">
          Noch kein eigener Startpunkt. <Link to="/startpunkte">Jetzt festlegen</Link> – dann beginnen Aufgaben dort.
        </span>
      )}
    </label>
  );
}

/** Aktuell gewählter Startpunkt mit aufgelöstem Netzknoten (oder null für zufälligen Start) */
// eslint-disable-next-line react-refresh/only-export-components
export function useChosenStart(ds: Dataset | null): { sp: StartPoint; node: number; street: string | null } | null {
  const { settings } = useSettings();
  const { points } = useStartPoints();
  const sp = points?.find((p) => p.id === settings.startPointId);
  if (!ds || !sp) return null;
  const node = startNodeOf(ds, sp);
  return node === null ? null : { sp, node, street: startStreetOf(ds, sp) };
}
