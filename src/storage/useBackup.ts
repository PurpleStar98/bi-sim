import { useEffect, useState } from 'react';
import { backupManager, type BackupState } from './backup';

/** Aktueller Zustand der automatischen Sicherung (aktualisiert sich selbst) */
export function useBackupState(): BackupState {
  const [s, setS] = useState<BackupState>(backupManager.state);
  useEffect(() => backupManager.subscribe(setS), []);
  return s;
}

export type BackupHealth = 'aktuell' | 'ausstehend' | 'freigabe' | 'blockiert' | 'fehler' | 'nur-geraet' | 'leer';

/** Zusammenfassung für Anzeigen: Ist der Lernstand außerhalb des Browsers gesichert? */
export function backupHealth(s: BackupState, hasData: boolean): { health: BackupHealth; text: string } {
  const ago = (t?: number) => (t ? relTime(t) : 'noch nie');
  if (!hasData && !s.blocked) return { health: 'leer', text: 'Noch kein Lernstand zum Sichern.' };
  if (s.blocked) return { health: 'blockiert', text: `Automatische Sicherung angehalten: Der aktuelle Stand enthält deutlich weniger Antworten (${s.blocked.current.attempts}) als die letzte Sicherung (${s.blocked.saved.attempts}).` };
  const pending = (s.lastChange ?? 0) > (s.internal.at ?? 0) + 1;
  if (s.external.name) {
    if (s.external.problem === 'missing') return { health: 'fehler', text: `Die Sicherungsdatei „${s.external.name}“ ist nicht mehr vorhanden oder nicht lesbar – bitte neu verknüpfen.` };
    if (s.external.problem === 'invalid') return { health: 'fehler', text: `„${s.external.name}“ ist keine gültige BI-SIM-Sicherung mehr – sie wird nicht überschrieben. Bitte eine Sicherungsdatei neu verknüpfen.` };
    if (s.external.hold) return { health: 'blockiert', text: `„${s.external.name}“ enthält ${answers(s.external.hold.attempts)}, die hier fehlen – die Datei wird erst nach dem Übernehmen weitergeführt.` };
    if (s.external.permission !== 'granted') return { health: 'freigabe', text: `Externe Sicherung pausiert – der Browser braucht eine erneute Freigabe für „${s.external.name}“.` };
    if (s.external.error) return { health: 'fehler', text: `Externe Sicherung fehlgeschlagen: ${s.external.error}` };
    const extPending = (s.lastChange ?? 0) > (s.external.at ?? 0) + 1;
    return extPending ? { health: 'ausstehend', text: `Sicherung läuft gleich (letzte: ${ago(s.external.at)}).` } : { health: 'aktuell', text: `Gesichert ${ago(s.external.at)} in „${s.external.name}“.` };
  }
  if (s.internal.error) return { health: 'fehler', text: `Gerätesicherung fehlgeschlagen: ${s.internal.error}` };
  if (!s.internal.at && pending) return { health: 'ausstehend', text: 'Die erste Sicherung wird gleich erstellt …' };
  if (s.manualAt && (s.lastChange ?? 0) - s.manualAt < 3 * 86400000) return { health: pending ? 'ausstehend' : 'aktuell', text: `Auf dem Gerät gesichert ${ago(s.internal.at)}, außerhalb zuletzt ${ago(s.manualAt)} (manuell).` };
  return { health: 'nur-geraet', text: `Auf dem Gerät gesichert ${ago(s.internal.at)}${s.manualAt ? ` – außerhalb des Browsers zuletzt ${ago(s.manualAt)}` : ' – noch keine Sicherung außerhalb des Browsers'}.` };
}

/** „1 Antwort“ / „5 Antworten“ */
export const answers = (n: number) => `${n} ${n === 1 ? 'Antwort' : 'Antworten'}`;

export function relTime(t: number): string {
  const d = Date.now() - t;
  if (d < 60000) return 'gerade eben';
  if (d < 3600000) return `vor ${Math.round(d / 60000)} Min.`;
  if (d < 86400000) return `vor ${Math.round(d / 3600000)} Std.`;
  return `am ${new Date(t).toLocaleDateString('de-DE')}`;
}
