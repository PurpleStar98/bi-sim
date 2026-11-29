import { HashRouter, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { SettingsProvider } from './settings/settings';
import { Dashboard } from './pages/Dashboard';
import { QuizPage } from './pages/QuizPage';
import { RoutePage } from './pages/RoutePage';
import { SimulationPage } from './pages/SimulationPage';
import { KreuzungPage } from './pages/KreuzungPage';
import { DistrictsPage } from './pages/DistrictsPage';
import { ProgressPage } from './pages/ProgressPage';
import { SettingsPage } from './pages/SettingsPage';
import { DailyPage } from './pages/DailyPage';
import { HelpPage } from './pages/HelpPage';
import { AreasPage } from './pages/AreasPage';
import { HeatmapPage } from './pages/HeatmapPage';
import { TrainingHub } from './pages/TrainingHub';
import { FocusPage } from './pages/FocusPage';
import { StartPointsPage } from './pages/StartPointsPage';
import { ImagesPage } from './pages/ImagesPage';

export default function App() {
  return (
    <SettingsProvider>
      {/* HashRouter: funktioniert auf jedem statischen Hosting (z. B. GitHub Pages) und offline */}
      <HashRouter>
        <Layout>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/training" element={<DailyPage />} />
            <Route path="/trainieren" element={<TrainingHub />} />
            <Route path="/uebersicht" element={<HeatmapPage />} />
            <Route path="/fokus" element={<FocusPage />} />
            <Route path="/quiz" element={<QuizPage />} />
            <Route path="/route" element={<RoutePage />} />
            <Route path="/simulation" element={<SimulationPage />} />
            <Route path="/kreuzung" element={<KreuzungPage />} />
            <Route path="/stadtteile" element={<DistrictsPage />} />
            <Route path="/stadtteile/:name" element={<DistrictsPage />} />
            <Route path="/gebiete" element={<AreasPage />} />
            <Route path="/gebiete/:id" element={<AreasPage />} />
            <Route path="/startpunkte" element={<StartPointsPage />} />
            <Route path="/bilder" element={<ImagesPage />} />
            <Route path="/fortschritt" element={<ProgressPage />} />
            <Route path="/einstellungen" element={<SettingsPage />} />
            <Route path="/hilfe" element={<HelpPage />} />
            <Route path="*" element={<Dashboard />} />
          </Routes>
        </Layout>
      </HashRouter>
    </SettingsProvider>
  );
}
