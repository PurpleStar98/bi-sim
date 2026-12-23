import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { kvGet, kvSet } from '../storage/db';

export type Orientation = 'north' | 'heading' | 'manual';
export interface Settings {
  theme: 'system' | 'light' | 'dark';
  basemap: 'auto' | 'online' | 'offline';
  orientation: Orientation;
  quizCount: number;
  quizDifficulty: 1 | 2 | 3;
  quizTimeLimit: number; // Sekunden, 0 = aus
  dailyMinutes: number;
  mapillaryToken: string;
  favoriteDistricts: string[];
  showDistrictBorders: boolean;
  streak: boolean; // Trainingsserie anzeigen
  areaKey: string; // zuletzt gewähltes Trainingsgebiet
  imagery: boolean; // Luftbild in Simulation/Kreuzungsaufgaben bevorzugen
  imageryRoads: boolean; // Straßennetz als Linien über dem Luftbild
  photoSource: 'auto' | 'mapillary' | 'panoramax' | 'none';
  startPointId: string; // '' = zufälliger Start
  dailyFromStart: boolean; // Routen im Tagestraining ab eigenem Startpunkt
  undoDelay: number; // Bedenkzeit vor der Auswertung in ms (0 = aus)
  labelKnown: boolean; // gefestigte Straßen auf Trainingskarten beschriften
  /** Aufgabenserien: Lösung sofort nach jeder Antwort oder erst am Ende (Antworten bis dahin änderbar) */
  seriesFeedback: 'sofort' | 'ende';
  /** Tipps während der Aufgaben anbieten */
  tipsEnabled: boolean;
  /** Bedienhinweise in den Aufgaben anzeigen (z. B. „Tippe auf die Karte …“) */
  showHints: boolean;
  /** Ein-Finger-Zoom (doppeltippen, halten, ziehen): nach oben ziehen vergrößert */
  zoomDragUp: boolean;
  /** nach der Rückmeldung automatisch zur nächsten Aufgabe (Sekunden, 0 = aus) */
  autoNext: number;
  /** beim Öffnen der App den zuletzt unterbrochenen Durchgang direkt fortsetzen */
  resumeOnStart: boolean;
  /** eingeklappte Informationsbereiche (gilt für alle Übungen; Schlüssel = Art des Bereichs) */
  collapsed: Record<string, boolean>;
  /** Navigationssimulation: Karte in Fahrtrichtung drehen (sonst Norden oben, passend zum festen Richtungsfeld) */
  navHeadingUp: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  basemap: 'auto',
  orientation: 'north',
  quizCount: 10,
  quizDifficulty: 1,
  quizTimeLimit: 0,
  dailyMinutes: 12,
  mapillaryToken: '',
  favoriteDistricts: [],
  showDistrictBorders: true,
  streak: true,
  areaKey: '',
  imagery: true,
  imageryRoads: true,
  photoSource: 'auto',
  startPointId: '',
  dailyFromStart: false,
  undoDelay: 2500,
  labelKnown: true,
  seriesFeedback: 'sofort',
  tipsEnabled: true,
  showHints: true,
  zoomDragUp: true,
  autoNext: 6,
  resumeOnStart: true,
  collapsed: {},
  navHeadingUp: false,
};

interface Ctx {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  loaded: boolean;
}
const SettingsContext = createContext<Ctx>({ settings: DEFAULT_SETTINGS, update: () => {}, loaded: false });

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  // Änderungen, die vor dem Laden der gespeicherten Einstellungen passieren, werden gemerkt und danach in die
  // gespeicherten Einstellungen eingemischt – sie überschreiben sie nicht mehr mit Standardwerten.
  const loadedRef = useRef(false);
  const early = useRef<Partial<Settings>>({});
  useEffect(() => {
    kvGet<Partial<Settings>>('settings', {})
      .then((s) => {
        // automatische Tests können Standardwerte vorgeben (z. B. ohne automatisches Weiter)
        const testDefaults = (globalThis as { __BISIM_TEST_DEFAULTS__?: Partial<Settings> }).__BISIM_TEST_DEFAULTS__ ?? {};
        const merged = { ...DEFAULT_SETTINGS, ...testDefaults, ...s, ...early.current };
        setSettings(merged);
        if (Object.keys(early.current).length) kvSet('settings', merged).catch(() => {});
      })
      .catch(() => {})
      .finally(() => {
        loadedRef.current = true;
        setLoaded(true);
      });
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);
  const update = useCallback((patch: Partial<Settings>) => {
    if (!loadedRef.current) early.current = { ...early.current, ...patch };
    setSettings((cur) => {
      const next = { ...cur, ...patch };
      if (loadedRef.current) kvSet('settings', next).catch(() => {});
      return next;
    });
  }, []);
  return <SettingsContext.Provider value={{ settings, update, loaded }}>{children}</SettingsContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useSettings = () => useContext(SettingsContext);

/** Liefert, ob aktuell ein dunkles Farbschema aktiv ist. */
// eslint-disable-next-line react-refresh/only-export-components
export function useIsDark() {
  const { settings } = useSettings();
  const [sysDark, setSysDark] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const m = matchMedia('(prefers-color-scheme: dark)');
    const fn = () => setSysDark(m.matches);
    m.addEventListener('change', fn);
    return () => m.removeEventListener('change', fn);
  }, []);
  return settings.theme === 'dark' || (settings.theme === 'system' && sysDark);
}
