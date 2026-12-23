/**
 * Markante Orientierungspunkte (Bahnhöfe, Krankenhäuser, Hochschulen, bekannte Kirchen, Museen, Parks …) aus
 * OpenStreetMap, erzeugt mit scripts/build-landmarks.mjs. Nur Bezugspunkte für Hinweise – keine Lernobjekte.
 */
import type { LngLat } from '../geo/geo';
import { dataUrl } from './dataset';

export interface Landmark {
  n: string;
  k: string;
  p: LngLat;
  /** halbe Ausdehnung in Metern (nur größere Flächen) */
  r?: number;
}

const KIND: Record<string, string> = { bahnhof: 'Bahnhof', krankenhaus: 'Krankenhaus', hochschule: 'Hochschule', rathaus: 'Rathaus', stadion: 'Stadion', einkaufszentrum: 'Einkaufszentrum', theater: 'Theater', museum: 'Museum', burg: 'historisches Gebäude', turm: 'Turm', park: 'Park', see: 'See' };

/** „Kunsthalle (Museum)“ – die Art nur dann, wenn sie nicht schon im Namen steckt */
export function landmarkLabel(l: Landmark): string {
  const kind = KIND[l.k];
  if (l.k === 'bahnhof') return /bahnhof/i.test(l.n) ? l.n : `Bahnhof ${l.n}`;
  if (!kind || new RegExp(`${kind}|klinik|hospital|halle|burg|schloss|see$|teich`, 'i').test(l.n)) return l.n;
  return `${l.n} (${kind})`;
}

let cached: Promise<Landmark[]> | null = null;
/** Lädt die Orientierungspunkte einmal; fehlt die Datei (alte Offline-Version), entfallen nur diese Hinweise */
export function loadLandmarks(): Promise<Landmark[]> {
  cached ??= fetch(dataUrl('landmarks.json'))
    .then((r) => (r.ok ? r.json() : { items: [] }))
    .then((j: { items?: Landmark[] }) => j.items ?? [])
    .catch(() => {
      cached = null; // später erneut versuchen
      return [];
    });
  return cached;
}
