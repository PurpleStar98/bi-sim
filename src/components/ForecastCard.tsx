import { useState } from 'react';
import { formatDuration, formatTarget, type ForecastResult } from '../stats/forecast';

/** Kompakte Lernprognose für das gewählte Trainingsgebiet */
export function ForecastCard({ f, areaName }: { f: ForecastResult; areaName: string }) {
  const [info, setInfo] = useState(false);
  const pctLearned = f.total ? f.learned / f.total : 0;
  const pctProgress = f.total ? f.inProgress / f.total : 0;
  const r14 = f.rate.d14 ?? f.rate.d7;
  return (
    <section className="card forecast" data-testid="forecast">
      <header className="card-head">
        <h2>Lernprognose</h2>
        <span className="muted small">{areaName}</span>
      </header>
      <div className="forecast-main">
        {f.status === 'prognose' && f.days !== undefined ? (
          <>
            <div className="forecast-big" data-testid="forecast-days">
              alle gelernt in ca. <strong>{formatDuration(f.days)}</strong>
            </div>
            <div className="muted small">
              {formatTarget(f.days) && <>voraussichtlich {formatTarget(f.days)} · </>}
              Spanne {f.daysMin === f.daysMax ? formatDuration(f.daysMin!) : `${formatDuration(f.daysMin!).replace(/ (Tagen|Wochen|Monaten)$/, '')}–${formatDuration(f.daysMax!)}`}
            </div>
          </>
        ) : f.status === 'fertig' ? (
          <div className="forecast-big">Alle Straßen des Gebiets sind gefestigt.</div>
        ) : (
          <div className="forecast-none" data-testid="forecast-none">
            <strong>Noch keine Prognose</strong> – {f.reason}
          </div>
        )}
      </div>
      <div className="stackbar" role="img" aria-label={`${f.learned} von ${f.total} Straßen gelernt, ${f.inProgress} begonnen`}>
        <span className="sb-learned" style={{ width: `${pctLearned * 100}%` }} />
        <span className="sb-progress" style={{ width: `${pctProgress * 100}%` }} />
      </div>
      <div className="forecast-facts small">
        <span>
          <strong>{f.learned}</strong> von {f.total} gelernt
        </span>
        <span>
          <strong>{f.remaining}</strong> offen{f.inProgress ? ` (${f.inProgress} begonnen)` : ''}
        </span>
        {r14 !== null && (
          <span>
            Tempo <strong>{r14.toFixed(1).replace('.', ',')}</strong> Straßen/Tag
          </span>
        )}
      </div>
      <button type="button" className="link-btn small" onClick={() => setInfo((v) => !v)} aria-expanded={info}>
        {info ? 'Erklärung ausblenden' : 'Wie wird das berechnet?'}
      </button>
      {info && (
        <p className="muted small" data-testid="forecast-info">
          „Gelernt“ heißt: Straßenerkennung gefestigt – wie „grün“ auf der Ortskenntnis-Karte (mehrere richtige Antworten, davon an mind. 2 verschiedenen Tagen, stabil, letzte Antwort richtig und ohne Tipp; in der Regel ab 4 richtigen Antworten). Das Tempo ist der Netto-Zuwachs gefestigter Straßen pro Kalendertag ({f.basis ?? 'letzte 14 Tage'}) – Pausen und wieder verlernte Straßen sind eingerechnet. Die Spanne ergibt sich aus den Werten über 7, 14 und 28 Tage. Eine Prognose gibt es erst ab 7 Tagen Daten und mind. 3 Trainingstagen in den letzten 14 Tagen.
          {f.rate.d7 !== null && ` Tempo 7 Tage: ${f.rate.d7.toFixed(1).replace('.', ',')}`}
          {f.rate.d28 !== null && ` · 28 Tage: ${f.rate.d28.toFixed(1).replace('.', ',')}`}
        </p>
      )}
    </section>
  );
}
