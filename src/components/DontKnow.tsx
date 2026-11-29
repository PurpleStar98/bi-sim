import { useState } from 'react';

export type GiveUp = 'unbekannt' | 'abruf';

/**
 * „Weiß nicht“ mit Unterscheidung des Kenntnisstands (beides 0 Punkte, aber unterschiedliche Fehlerart):
 *  - „Nie gehört“: Straße ist unbekannt → Planung übt zuerst Lage und Umfeld
 *  - „Komme nicht drauf“: Straße bekannt, Name nicht abrufbar → Planung übt Namen aktiv
 */
export function DontKnow({ onGiveUp }: { onGiveUp: (kind: GiveUp) => void }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className="btn" onClick={() => setOpen(true)} data-testid="dont-know">
        Weiß nicht
      </button>
    );
  return (
    <span className="dont-know" role="group" aria-label="Weiß nicht – genauer">
      <button type="button" className="btn small-btn" onClick={() => onGiveUp('unbekannt')} data-testid="dk-unbekannt" title="Die Straße kenne ich nicht">
        Nie gehört
      </button>
      <button type="button" className="btn small-btn" onClick={() => onGiveUp('abruf')} data-testid="dk-abruf" title="Ich kenne die Straße, komme aber nicht auf den Namen">
        Komme nicht drauf
      </button>
      <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label="Zurück">
        ✕
      </button>
    </span>
  );
}
