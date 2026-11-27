import type { RunSummary } from '../learning/session';
import { pct } from './ui';

export function Summary({ s, onAgain, againLabel = 'Neue Runde', children }: { s: RunSummary; onAgain: () => void; againLabel?: string; children?: React.ReactNode }) {
  return (
    <div className="card summary" data-testid="summary">
      <h2>Auswertung</h2>
      <p className="big-number">{pct(s.avgScore)}</p>
      <p className="muted">Durchschnitt aus {s.count} Aufgaben</p>
      <table className="table">
        <tbody>
          {s.results.map((r, i) => (
            <tr key={i}>
              <td>{r.label}</td>
              <td className="muted small">{r.detail}</td>
              <td className={`num tone-text-${r.score >= 0.75 ? 'ok' : r.score >= 0.4 ? 'warn' : 'bad'}`}>{pct(r.score)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button type="button" className="btn primary" onClick={onAgain}>
          {againLabel}
        </button>
        {children}
      </div>
    </div>
  );
}
