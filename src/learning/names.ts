/** Vergleich frei eingegebener Straßennamen (tolerant gegenüber Schreibweisen und kleinen Tippfehlern). */

export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/str\.(?=\s|$|-)/g, 'strasse')
    .replace(/\bstr$/g, 'strasse')
    .replace(/[^a-z0-9]/g, '');
}

/** Editierdistanz inkl. Buchstabendreher (Damerau-Levenshtein, eingeschränkte Variante) */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** true, wenn die Eingabe den Namen meint (z. B. "Herforder Str", "herforderstrasse", ein Tippfehler je 10 Zeichen) */
export function namesMatch(input: string, name: string): boolean {
  const a = normalizeName(input);
  const b = normalizeName(name);
  if (!a || a.length < 3) return false;
  if (a === b) return true;
  return levenshtein(a, b) <= Math.max(1, Math.floor(b.length / 10));
}

/** Vorschläge für die Eingabe: Namensanfang zuerst, dann enthaltene Treffer */
export function suggestNames(input: string, all: string[], max = 6): string[] {
  const q = normalizeName(input);
  if (q.length < 2) return [];
  const starts: string[] = [];
  const contains: string[] = [];
  for (const n of all) {
    const k = normalizeName(n);
    if (k.startsWith(q)) starts.push(n);
    else if (k.includes(q)) contains.push(n);
    if (starts.length >= max) break;
  }
  return [...starts, ...contains].slice(0, max);
}

/** Bewertet mehrere Eingaben gegen mehrere gesuchte Namen (jede Eingabe zählt höchstens einmal). */
export function scoreNames(inputs: string[], names: string[]): { score: number; correct: boolean[] } {
  const used = new Set<number>();
  const correct = names.map((n) => {
    const idx = inputs.findIndex((x, i) => !used.has(i) && namesMatch(x, n));
    if (idx >= 0) used.add(idx);
    return idx >= 0;
  });
  return { score: names.length ? correct.filter(Boolean).length / names.length : 0, correct };
}
