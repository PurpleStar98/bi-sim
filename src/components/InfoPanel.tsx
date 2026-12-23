import { useId, type ReactNode } from 'react';
import { useSettings } from '../settings/settings';

/** Arten von Informationsbereichen – eingeklappt/ausgeklappt gilt je Art für alle Übungen */
export type PanelId = 'aufgabe' | 'loesung' | 'strecke' | 'hinweis' | 'orientierung';

/** Bezeichnung des Bereichs für Vorlesehilfen (die sichtbare Überschrift ist teils nur „3/10“) */
const NAME: Record<PanelId, string> = { aufgabe: 'Aufgabe', loesung: 'Lösung', strecke: 'Streckenangaben', hinweis: 'Hinweis', orientierung: 'Lagehinweise' };

export interface InfoPanelProps {
  id: PanelId;
  /** Überschrift – eingeklappt steht nur sie (und die Kurzfassung) in einer schmalen Leiste */
  title: string;
  /** Kopfzeile im ausgeklappten Zustand (Standard: Überschrift) */
  head?: ReactNode;
  /** Kurzfassung für die schmale Leiste (einzeilig), z. B. die Frage selbst */
  summary?: ReactNode;
  /** bleibt in beiden Zuständen in der Kopfzeile sichtbar (z. B. Countdown) */
  always?: ReactNode;
  /** bleibt unter dem Bereich sichtbar (z. B. „Weiter“) */
  footer?: ReactNode;
  className?: string;
  testId?: string;
  role?: string;
  children?: ReactNode;
}

/**
 * Einklappbarer Informationsbereich – ein Baustein für alle Übungen (Aufgabe, Hinweise, Strecke, Lösung).
 *
 *  - Eingeklappt bleibt eine schmale Leiste mit Überschrift und Kurzfassung; der Platz geht an die Karte.
 *  - Der Inhalt bleibt eingebunden (nur ausgeblendet): Eingaben, Zeitmessung und Aufgabenstand laufen unverändert weiter.
 *  - Die ganze Leiste ist antippbar; Knöpfe zum Weitermachen stehen in `footer` und sind immer erreichbar.
 */
export function InfoPanel({ id, title, head, summary, always, footer, className = '', testId, role, children }: InfoPanelProps) {
  const { settings, update } = useSettings();
  const bodyId = useId();
  const collapsed = !!settings.collapsed?.[id];
  const toggle = () => update({ collapsed: { ...settings.collapsed, [id]: !collapsed } });
  return (
    <section className={`info-panel ${className} ${collapsed ? 'is-collapsed' : ''}`} data-testid={testId} data-panel={id} data-collapsed={collapsed ? '1' : '0'} role={role}>
      <div className="ip-head">
        {collapsed ? (
          <button type="button" className="ip-bar" onClick={toggle} aria-expanded="false" aria-controls={bodyId}>
            <strong>{title}</strong>
            {summary && <span className="ip-sum">{summary}</span>}
          </button>
        ) : null}
        <div className="ip-full" hidden={collapsed}>
          {head ?? <strong className="ip-title">{title}</strong>}
        </div>
        {always}
        <button type="button" className="icon-btn ip-toggle" onClick={toggle} aria-expanded={!collapsed} aria-controls={bodyId} aria-label={`${NAME[id]} ${collapsed ? 'ausklappen' : 'einklappen'}`} title={collapsed ? 'Ausklappen' : 'Einklappen (mehr Karte)'} data-testid={`toggle-${id}`}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <path d={collapsed ? 'M4 7.5 10 13.5 16 7.5' : 'M4 12.5 10 6.5 16 12.5'} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <div className="ip-body" id={bodyId} hidden={collapsed}>
        {children}
      </div>
      {footer}
    </section>
  );
}
