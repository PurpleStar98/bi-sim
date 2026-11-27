import { useMemo, useState } from 'react';
import { suggestNames } from '../learning/names';

/**
 * Eingabefeld für Straßennamen mit Vorschlägen aus allen Bielefelder Straßennamen.
 * Vorschläge erscheinen erst ab zwei Buchstaben und verraten daher nicht die Lösung.
 */
export function NameInput(props: { value: string; onChange: (v: string) => void; names: string[]; placeholder?: string; autoFocus?: boolean; testId?: string }) {
  const [focus, setFocus] = useState(false);
  const sugg = useMemo(() => (focus ? suggestNames(props.value, props.names, 5) : []), [focus, props.value, props.names]);
  const exact = sugg.length === 1 && sugg[0] === props.value;
  return (
    <div className="name-input">
      <input
        type="text"
        value={props.value}
        placeholder={props.placeholder}
        autoFocus={props.autoFocus}
        autoComplete="off"
        autoCapitalize="words"
        spellCheck={false}
        enterKeyHint="done"
        onFocus={() => setFocus(true)}
        onBlur={() => setTimeout(() => setFocus(false), 150)}
        onChange={(e) => props.onChange(e.target.value)}
        data-testid={props.testId}
      />
      {sugg.length > 0 && !exact && (
        <div className="suggestions" role="listbox">
          {sugg.map((s) => (
            <button
              key={s}
              type="button"
              role="option"
              aria-selected={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                props.onChange(s);
                setFocus(false);
              }}
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
