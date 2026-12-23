/**
 * Artikel für Straßennamen in Fahranweisungen („in die Gütersloher Straße“, „in den Ehlentruper Weg“).
 * Das Geschlecht wird aus der Endung abgeleitet; bei Namen ohne eindeutige Endung (z. B. „Am Preßwerk“,
 * „Hohe Luft“) wird neutral „die Straße „…““ verwendet statt zu raten.
 */
const FEM = /(straße|strasse|allee|gasse|chaussee|promenade|brücke|höhe|heide|twete|stiege|aue|wiese|senke|zeile|furt|bahn|mühle|kuhle|egge|siedlung|brede|breede|breite|schanze|halde|insel|lehne|riege|wende|mark|helle|weide|bleiche|freiheit)$/i;
const MASC = /(weg|ring|damm|platz|pfad|steig|graben|markt|wall|kamp|hof|berg|winkel|busch|bach|grund|garten|park|stieg|teich|anger|brink|esch|kopf|knapp|rain|hagen|siek|stern|sand|krug|baum|blick|bogen|hang|bühl|deich|kanal|forst|wald|turm|see|bült|kolk|horst|acker|boulevard|hammer|patt)$/i;
const NEUT = /(feld|tal|holz|dorf|haus|land|moor|ufer|heim|eck|gut|werk|venn|loh|bruch|fenn|ried|viertel|quartier|tor|kreuz|stück)$/i;
const PREFIX = /^(Am|An|Auf|Im|In|Zum|Zur|Hinter|Hinterm|Unter|Unterm|Vor|Vorm|Über|Bei|Beim|Zu|Vom|Von|Ums|Ins|Alte|Alter|Altes|Alten|Neue|Neuer|Neues|Kleine|Kleiner|Kleines|Große|Großer|Großes|Hohe|Hoher|Hohes|Lange|Langer|Langes|Rote|Roter|Schöne|Sieben|Obere|Oberer|Oberes|Oberen|Untere|Unterer|Unteres|Unteren|Mittlere|Mittlerer)\b/;

export type Genus = 'f' | 'm' | 'n';

export function streetGenus(name: string): Genus | null {
  const n = name.trim();
  if (!n || PREFIX.test(n) || /\s(der|dem|den|des)\s/.test(n)) return null;
  if (FEM.test(n)) return 'f';
  if (MASC.test(n)) return 'm';
  if (NEUT.test(n)) return 'n';
  return null;
}

/** „in die Gütersloher Straße“ / „in den Ehlentruper Weg“ / „in das Wöhrmannsfeld“ / „in die Straße „Am Preßwerk““ */
export function inStreet(name: string): string {
  const g = streetGenus(name);
  return g === 'f' ? `in die ${name}` : g === 'm' ? `in den ${name}` : g === 'n' ? `in das ${name}` : `in die Straße „${name}“`;
}

/** „auf der Gütersloher Straße“ / „auf dem Ehlentruper Weg“ / „auf der Straße „Am Preßwerk““ */
export function onStreet(name: string): string {
  const g = streetGenus(name);
  return g === 'f' ? `auf der ${name}` : g === 'm' || g === 'n' ? `auf dem ${name}` : `auf der Straße „${name}“`;
}

/** „von der Gütersloher Straße“ / „vom Ehlentruper Weg“ */
export function fromStreet(name: string): string {
  const g = streetGenus(name);
  return g === 'f' ? `von der ${name}` : g === 'm' || g === 'n' ? `vom ${name}` : `von der Straße „${name}“`;
}

/** „zur Gütersloher Straße“ / „zum Ehlentruper Weg“ */
export function toStreet(name: string): string {
  const g = streetGenus(name);
  return g === 'f' ? `zur ${name}` : g === 'm' || g === 'n' ? `zum ${name}` : `zur Straße „${name}“`;
}

/** Nominativ: „die Gütersloher Straße“ / „der Ehlentruper Weg“ / „das Wöhrmannsfeld“ */
export function theStreet(name: string): string {
  const g = streetGenus(name);
  return g === 'f' ? `die ${name}` : g === 'm' ? `der ${name}` : g === 'n' ? `das ${name}` : `die Straße „${name}“`;
}

/** Dativ ohne Präposition: „(zwischen) der Gütersloher Straße“ / „dem Ehlentruper Weg“ */
export function datStreet(name: string): string {
  const g = streetGenus(name);
  return g === 'f' ? `der ${name}` : g === 'm' || g === 'n' ? `dem ${name}` : `der Straße „${name}“`;
}

/** „an der Gütersloher Straße“ / „am Ehlentruper Weg“ */
export function atStreet(name: string): string {
  const g = streetGenus(name);
  return g === 'f' ? `an der ${name}` : g === 'm' || g === 'n' ? `am ${name}` : `an der Straße „${name}“`;
}

/** Akkusativ ohne Präposition: „(kreuzt) die Gütersloher Straße“ / „den Ehlentruper Weg“ / „das Wöhrmannsfeld“ */
export function accStreet(name: string): string {
  const g = streetGenus(name);
  return g === 'f' ? `die ${name}` : g === 'm' ? `den ${name}` : g === 'n' ? `das ${name}` : `die Straße „${name}“`;
}
