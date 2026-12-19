import { useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Icon } from './Icon';
import { ErrorBoundary, SafetyBanners } from '../app/Safety';
import { useActiveRuns } from '../learning/sessionStore';

const MAIN = [
  { to: '/', label: 'Start', icon: 'home' },
  { to: '/trainieren', label: 'Training', icon: 'train' },
  { to: '/uebersicht', label: 'Karte', icon: 'map' },
  { to: '/simulation', label: 'Simulation', icon: 'sim' },
];
const MORE = [
  { to: '/quiz', label: 'Straßenquiz', icon: 'quiz' },
  { to: '/kreuzung', label: 'Kreuzungen & Netz', icon: 'cross' },
  { to: '/nachbarstrassen', label: 'Nachbarstraßen', icon: 'neighbors' },
  { to: '/route', label: 'Routen', icon: 'route' },
  { to: '/gebiete', label: 'Trainingsgebiete', icon: 'area' },
  { to: '/startpunkte', label: 'Startpunkte', icon: 'flag' },
  { to: '/stadtteile', label: 'Stadtbezirke', icon: 'districts' },
  { to: '/fortschritt', label: 'Fortschritt', icon: 'stats' },
  { to: '/einstellungen', label: 'Einstellungen', icon: 'settings' },
  { to: '/hilfe', label: 'Hilfe & Daten', icon: 'help' },
];

export function Layout({ children }: { children: ReactNode }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const loc = useLocation();
  const moreActive = MORE.some((m) => loc.pathname.startsWith(m.to));
  // laufendes Training (gespeichert): Punkt am Menüpunkt „Training“ (dort: „… fortsetzen“)
  const daily = useActiveRuns().length > 0;
  return (
    <div className="app">
      <aside className="sidebar" aria-label="Hauptnavigation">
        <div className="brand">
          <span className="brand-mark">BI</span>-SIM
        </div>
        <nav>
          {[...MAIN, ...MORE].map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} className="side-link">
              <span className="nav-icon">
                <Icon name={n.icon} size={20} />
                {n.to === '/trainieren' && daily && <span className="nav-badge" aria-hidden="true" />}
              </span>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot muted small">Kartendaten © OpenStreetMap-Mitwirkende</div>
      </aside>
      <main className="content">
        <SafetyBanners />
        <ErrorBoundary resetKey={loc.pathname}>{children}</ErrorBoundary>
      </main>
      <nav className="bottom-nav" aria-label="Hauptnavigation">
        {MAIN.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => `bottom-link ${isActive || (n.to === '/trainieren' && loc.pathname === '/training') ? 'active' : ''}`} onClick={() => setMoreOpen(false)}>
            <span className="nav-icon">
              <Icon name={n.icon} />
              {n.to === '/trainieren' && daily && <span className="nav-badge" aria-hidden="true" data-testid="nav-daily-badge" />}
            </span>
            <span>{n.label}</span>
          </NavLink>
        ))}
        <button type="button" className={`bottom-link ${moreActive ? 'active' : ''}`} onClick={() => setMoreOpen((o) => !o)} aria-expanded={moreOpen} aria-haspopup="menu">
          <span className="nav-icon">
            <Icon name="more" />
          </span>
          <span>Mehr</span>
        </button>
      </nav>
      {moreOpen && (
        <>
          <div className="more-backdrop" onClick={() => setMoreOpen(false)} />
          <div className="more-menu" role="menu">
            {MORE.map((n) => (
              <NavLink key={n.to} to={n.to} className="more-link" role="menuitem" onClick={() => setMoreOpen(false)}>
                <span className="nav-icon">
                  <Icon name={n.icon} size={20} />
                </span>
                {n.label}
              </NavLink>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function Page({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page">
      <header className="page-head">
        <h1>{title}</h1>
        {actions}
      </header>
      {children}
    </div>
  );
}
