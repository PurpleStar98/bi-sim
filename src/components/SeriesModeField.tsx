import { useSettings } from '../settings/settings';
import { Segmented } from './ui';

/** Auswahl, wann eine Aufgabenserie ausgewertet wird (gilt für Quiz, Kreuzungen und mehrteilige Simulationen) */
export function SeriesModeField() {
  const { settings, update } = useSettings();
  return (
    <div className="field">
      <span>Auswertung</span>
      <Segmented ariaLabel="Auswertung" small value={settings.seriesFeedback} onChange={(v) => update({ seriesFeedback: v })} options={[{ value: 'sofort', label: 'Nach jeder Aufgabe' }, { value: 'ende', label: 'Am Ende (änderbar)' }]} />
      <span className="muted small">{settings.seriesFeedback === 'ende' ? 'Antworten bleiben bis zur Auswertung änderbar; mit ‹ › zwischen den Aufgaben blättern.' : 'Lösung direkt nach jeder Antwort; mit ‹ › lassen sich bearbeitete Aufgaben erneut ansehen.'}</span>
    </div>
  );
}
