import { useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';

const MAIN = [
  { to: '/', label: 'Start', icon: '⌂' },
  { to: '/trainieren', label: 'Training', icon: '⌖' },
  { to: '/uebersicht', label: 'Karte', icon: '▣' },
  { to: '/simulation', label: 'Simulation', icon: '◎' },
];
const MORE = [
  { to: '/quiz', label: 'Straßenquiz', icon: '⌖' },
  { to: '/kreuzung', label: 'Kreuzungen & Netz', icon: '✚' },
  { to: '/route', label: 'Routen', icon: '↝' },
  { to: '/gebiete', label: 'Trainingsgebiete', icon: '⬡' },
  { to: '/startpunkte', label: 'Startpunkte', icon: '⚑' },
  { to: '/stadtteile', label: 'Stadtbezirke', icon: '▦' },
  { to: '/fortschritt', label: 'Fortschritt', icon: '▤' },
  { to: '/einstellungen', label: 'Einstellungen', icon: '⚙' },
  { to: '/hilfe', label: 'Hilfe & Daten', icon: '?' },
];

export function Layout({ children }: { children: ReactNode }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const loc = useLocation();
  const moreActive = MORE.some((m) => loc.pathname.startsWith(m.to));
  return (
    <div className="app">
      <aside className="sidebar" aria-label="Hauptnavigation">
        <div className="brand">
          <span className="brand-mark">BI</span>-SIM
        </div>
        <nav>
          {[...MAIN, ...MORE].map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} className="side-link">
              <span className="nav-icon" aria-hidden="true">
                {n.icon}
              </span>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot muted small">Kartendaten © OpenStreetMap-Mitwirkende</div>
      </aside>
      <main className="content">{children}</main>
      <nav className="bottom-nav" aria-label="Hauptnavigation">
        {MAIN.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'} className="bottom-link" onClick={() => setMoreOpen(false)}>
            <span className="nav-icon" aria-hidden="true">
              {n.icon}
            </span>
            <span>{n.label}</span>
          </NavLink>
        ))}
        <button type="button" className={`bottom-link ${moreActive ? 'active' : ''}`} onClick={() => setMoreOpen((o) => !o)} aria-expanded={moreOpen} aria-haspopup="menu">
          <span className="nav-icon" aria-hidden="true">
            ☰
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
                <span className="nav-icon" aria-hidden="true">
                  {n.icon}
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
