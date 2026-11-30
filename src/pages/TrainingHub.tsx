import { Link } from 'react-router-dom';
import { Page } from '../components/Layout';
import { Icon } from '../components/Icon';
import { useDataset } from '../data/useDataset';
import { useArea } from '../components/AreaSelect';

interface Entry {
  to: string;
  title: string;
  text: string;
  icon: string;
  primary?: boolean;
}
const GROUPS: { title: string; entries: Entry[] }[] = [
  {
    title: 'Lernen',
    entries: [
      { to: '/training', title: 'Tagestraining', text: 'Empfohlen: Wiederholungen, Schwächen und Neues im passenden Mix – mit Begründung je Schritt.', icon: 'train', primary: true },
      { to: '/quiz', title: 'Straßenquiz', text: 'Straßenname → auf der unbeschrifteten Karte finden.', icon: 'quiz' },
      { to: '/kreuzung', title: 'Kreuzungen & Netz', text: 'Kreuzungen benennen, Querstraßen, Nähe, Verbindungen.', icon: 'cross' },
    ],
  },
  {
    title: 'Anwenden',
    entries: [
      { to: '/route', title: 'Routen', text: 'Route zeichnen, im Kopf planen, Routen vergleichen.', icon: 'route' },
      { to: '/simulation', title: 'Orientierungssimulation', text: 'Unbekannter Ort: Straße, Lage, Richtung, Strecke.', icon: 'sim' },
    ],
  },
  {
    title: 'Überblick & Planung',
    entries: [
      { to: '/uebersicht', title: 'Ortskenntnis-Karte', text: 'Wissen je Straße – Lücken erkennen und gezielt üben.', icon: 'map' },
      { to: '/gebiete', title: 'Trainingsgebiete', text: 'Eigenes Gebiet aus Bezirken, Umriss oder Straßen.', icon: 'area' },
      { to: '/startpunkte', title: 'Startpunkte', text: 'Fester Ausgangsort für Routen und Strecken.', icon: 'flag' },
      { to: '/stadtteile', title: 'Stadtbezirke', text: 'Straßenlisten je Bezirk mit Lernstand.', icon: 'districts' },
    ],
  },
];

export function TrainingHub() {
  const { ds } = useDataset();
  const { area } = useArea(ds);
  return (
    <Page title="Training">
      <p className="area-line small" data-testid="hub-area">
        Trainingsgebiet: <strong>{area ? area.name : 'Ganz Bielefeld'}</strong> · gilt für alle Trainingsarten ·{' '}
        <Link to="/gebiete">ändern</Link>
      </p>
      {GROUPS.map((g) => (
        <section key={g.title} className="hub-group">
          <h2 className="hub-title">{g.title}</h2>
          <div className="hub-grid">
            {g.entries.map((e) => (
              <Link key={e.to} to={e.to} className={`card hub-card ${e.primary ? 'primary' : ''}`}>
                <span className="hub-icon" aria-hidden="true">
                  <Icon name={e.icon} size={22} />
                </span>
                <span>
                  <strong>{e.title}</strong>
                  <span className="muted small hub-text">{e.text}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </Page>
  );
}
