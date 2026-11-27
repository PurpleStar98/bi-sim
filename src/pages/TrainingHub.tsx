import { Link } from 'react-router-dom';
import { Page } from '../components/Layout';

const ENTRIES = [
  { to: '/training', title: 'Tagestraining', text: 'Adaptiver Mix aus Wiederholungen, Schwächen, neuen Straßen, Zusammenhängen, Simulation und Route – mit Begründung für jede Aufgabe.' },
  { to: '/quiz', title: 'Straßenquiz', text: 'Straßenname → auf der unbeschrifteten Karte finden. Bewertet an der echten Straßengeometrie.' },
  { to: '/kreuzung', title: 'Kreuzungen & Netzverständnis', text: 'Kreuzungen im Luftbild benennen, Querstraßen, Parallelen, Nähe, Verbindungen zwischen Straßen und Bezirken.' },
  { to: '/route', title: 'Routen', text: 'Route zeichnen, im Kopf als Straßenfolge planen, Verbindungen zwischen Bezirken, Routen vergleichen.' },
  { to: '/simulation', title: 'Simulation', text: '7 Stufen: von Straßenidentifikation bis Streckenverfolgung ohne Karte.' },
  { to: '/uebersicht', title: 'Ortskenntnis-Karte', text: 'Heatmap deines Wissens – Lücken erkennen und gezielt schließen.' },
  { to: '/gebiete', title: 'Trainingsgebiete', text: 'Eigene Gebiete: Bezirke kombinieren, Umrisse zeichnen, Straßen auswählen.' },
  { to: '/startpunkte', title: 'Startpunkte', text: 'Eigenen Ausgangsort festlegen (Karte oder GPS) – Routen und Strecken beginnen dann dort.' },
  { to: '/stadtteile', title: 'Stadtbezirke', text: 'Straßenlisten je Bezirk mit Lernstand.' },
];

export function TrainingHub() {
  return (
    <Page title="Training">
      <div className="hub-grid">
        {ENTRIES.map((e) => (
          <Link key={e.to} to={e.to} className="card hub-card">
            <h2>{e.title}</h2>
            <span className="muted small">{e.text}</span>
          </Link>
        ))}
      </div>
    </Page>
  );
}
