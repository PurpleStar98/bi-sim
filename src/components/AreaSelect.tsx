import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Dataset } from '../data/dataset';
import { resolveArea, useAreas, type AreaFilter } from '../data/areas';
import { useSettings } from '../settings/settings';

/** Auswahl des Trainingsgebiets (ganz Bielefeld, eigene Gebiete, einzelne Bezirke). Merkt sich die letzte Wahl. */
export function AreaSelect({ ds, value, onChange }: { ds: Dataset; value: string; onChange: (key: string) => void }) {
  const { areas } = useAreas();
  return (
    <label className="field">
      <span>
        Trainingsgebiet{' '}
        <Link to="/gebiete" className="small">
          (Gebiete verwalten)
        </Link>
      </span>
      <select value={value} onChange={(e) => onChange(e.target.value)} data-testid="area-select">
        <option value="">Ganz Bielefeld</option>
        {!!areas?.length && (
          <optgroup label="Meine Gebiete">
            {areas.map((a) => (
              <option key={a.id} value={`a:${a.id}`}>
                {a.name}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label="Stadtbezirke">
          {ds.meta.districts.map((d) => (
            <option key={d} value={`d:${d}`}>
              {d}
            </option>
          ))}
        </optgroup>
      </select>
    </label>
  );
}

/** Aktuelles Trainingsgebiet: per URL vorgegeben oder zuletzt gewählt (wird in den Einstellungen gemerkt) */
// eslint-disable-next-line react-refresh/only-export-components
export function useArea(ds: Dataset | null, initial?: string | null): { key: string; area: AreaFilter | null; setKey: (k: string) => void; ready: boolean } {
  const { settings, update, loaded } = useSettings();
  const { areas } = useAreas();
  const [local, setLocal] = useState<string | null>(initial ?? null);
  const key = local ?? settings.areaKey;
  const area = ds && areas ? resolveArea(ds, key, areas) : null;
  return {
    key,
    area,
    setKey: (k) => {
      setLocal(k);
      update({ areaKey: k });
    },
    ready: !!ds && !!areas && loaded,
  };
}
