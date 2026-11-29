/**
 * Modulare Schnittstelle für Straßenansichten. Der Anbieter kann später gewechselt werden.
 *
 * Umgesetzt: Mapillary (kostenlos, benötigt einen eigenen Client-Token, Bilder CC-BY-SA).
 * Nicht umgesetzt: Google Street View – erfordert ein Google-Cloud-Konto mit Abrechnung (API-Schlüssel)
 * und hat strengere Nutzungsbedingungen. Kann über dieselbe Schnittstelle ergänzt werden.
 */
import type { LngLat } from '../geo/geo';
import { angleDelta, normDeg } from '../geo/heading';

export interface StreetImage {
  id: string;
  /** Anbieter, z. B. "mapillary" – zusammen mit id eindeutig */
  provider?: 'mapillary' | 'panoramax';
  url: string; // Bild-URL (Vorschaubild)
  point: LngLat;
  /** Blickrichtung der Kamera (0 = Nord, im Uhrzeigersinn), nur wenn sie verlässlich ist – sonst null */
  heading: number | null;
  headingReliable: boolean;
  /** Herkunft der Blickrichtung: aus der Bildverarbeitung berechnet, nur Gerätekompass oder unbekannt */
  headingSource?: 'berechnet' | 'kompass' | 'keine';
  /** Warum eine Blickrichtung verworfen wurde (für Transparenz/Fehlersuche) */
  headingNote?: string;
  isPano?: boolean;
  capturedAt?: string;
  attribution: string;
  link: string; // Link zum Bild beim Anbieter
}

/**
 * Blickrichtung aus Bildmetadaten bewerten.
 *
 * Mapillary liefert zwei Werte:
 *  - computed_compass_angle: aus der Bildverarbeitung (Structure from Motion) berechnet – verlässlich
 *  - compass_angle: Rohwert des Gerätekompasses – häufig falsch; viele Kameras ohne Kompass schreiben schlicht 0
 * Nur der berechnete Wert wird als Blickrichtung verwendet. Panoramen (360°) haben keine eindeutige Blickrichtung
 * im Vorschaubild und werden für Richtungsaufgaben nie verwendet.
 */
export function evaluateHeading(m: { computed?: unknown; raw?: unknown; isPano?: boolean; cameraType?: string }): { heading: number | null; reliable: boolean; source: 'berechnet' | 'kompass' | 'keine'; note?: string } {
  const pano = m.isPano === true || m.cameraType === 'spherical' || m.cameraType === 'equirectangular';
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? normDeg(v) : null);
  const computed = num(m.computed);
  const raw = num(m.raw);
  if (pano) return { heading: null, reliable: false, source: computed !== null ? 'berechnet' : raw !== null ? 'kompass' : 'keine', note: 'Panoramabild (360°) – keine eindeutige Blickrichtung' };
  if (computed !== null) return { heading: computed, reliable: true, source: 'berechnet' };
  if (raw !== null) return { heading: null, reliable: false, source: 'kompass', note: raw === 0 ? 'nur Gerätekompass mit Wert 0° (meist „kein Kompass“)' : 'nur ungeprüfter Gerätekompass' };
  return { heading: null, reliable: false, source: 'keine', note: 'keine Blickrichtung in den Bilddaten' };
}

export interface StreetViewProvider {
  readonly id: string;
  readonly name: string;
  isConfigured(): boolean;
  findNear(point: LngLat, radiusM: number, preferredHeading?: number): Promise<StreetImage | null>;
}

/** Zeitlimit für Bildanfragen: bei schlechtem Netz nicht endlos warten (danach Luftbild) */
export const PHOTO_TIMEOUT_MS = 8000;
function timed(fetchFn: typeof fetch, ms = PHOTO_TIMEOUT_MS): typeof fetch {
  return (input, init) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    return fetchFn(input, { ...init, signal: ctl.signal })
      .catch((e) => {
        if (ctl.signal.aborted) throw new Error('Die Bildsuche hat zu lange gedauert (keine Antwort).');
        throw e;
      })
      .finally(() => clearTimeout(t));
  };
}

export class MapillaryProvider implements StreetViewProvider {
  readonly id = 'mapillary';
  readonly name = 'Mapillary';
  private fetchFn: typeof fetch;
  constructor(private token: string, fetchFn: typeof fetch = (...a) => fetch(...a)) {
    this.fetchFn = timed(fetchFn);
  }

  isConfigured() {
    return /^MLY\|/.test(this.token.trim());
  }

  /** Alle Bilder im Umkreis (ohne Auswahl), mit bewerteter Blickrichtung */
  async search(point: LngLat, radiusM: number): Promise<StreetImage[]> {
    if (!this.isConfigured()) return [];
    const dLon = radiusM / (111320 * Math.cos((point[1] * Math.PI) / 180));
    const dLat = radiusM / 110540;
    const bbox = [point[0] - dLon, point[1] - dLat, point[0] + dLon, point[1] + dLat].map((v) => v.toFixed(6)).join(',');
    // Token als Parameter (vermeidet CORS-Vorabprüfungen mancher Browser)
    const url = `https://graph.mapillary.com/images?access_token=${encodeURIComponent(this.token.trim())}&fields=${MLY_FIELDS}&bbox=${bbox}&limit=80`;
    const r = await this.fetchFn(url);
    if (r.status === 401 || r.status === 403) throw new Error('Der Mapillary-Token wurde abgelehnt. Bitte in den Einstellungen prüfen.');
    if (!r.ok) throw new Error(`Mapillary antwortet mit Fehler ${r.status}.`);
    const j = (await r.json()) as { data?: MapillaryImage[] };
    return (j.data ?? []).map(toStreetImage).filter((x): x is StreetImage => x !== null);
  }

  /** Ein einzelnes Bild (z. B. für die nachträgliche Prüfung) */
  async getById(id: string): Promise<StreetImage | null> {
    if (!this.isConfigured() || !/^\d+$/.test(id)) return null;
    const r = await this.fetchFn(`https://graph.mapillary.com/${id}?access_token=${encodeURIComponent(this.token.trim())}&fields=${MLY_FIELDS}`);
    if (!r.ok) return null;
    return toStreetImage((await r.json()) as MapillaryImage);
  }

  /**
   * Bestes Bild nahe einem Punkt. Bilder ohne verlässliche Blickrichtung und Panoramen werden übergangen –
   * sonst könnten Fahrtrichtung und Himmelsrichtung nicht zum Bild passen.
   */
  async findNear(point: LngLat, radiusM: number, preferredHeading?: number): Promise<StreetImage | null> {
    const imgs = (await this.search(point, radiusM)).filter((i) => i.headingReliable && i.heading !== null);
    return pickNearest(imgs, point, preferredHeading);
  }
}

const MLY_FIELDS = 'id,thumb_1024_url,computed_compass_angle,compass_angle,computed_geometry,geometry,captured_at,is_pano,camera_type';

function toStreetImage(d: MapillaryImage): StreetImage | null {
  const g = (d.computed_geometry ?? d.geometry)?.coordinates;
  if (!d.thumb_1024_url || !g || g.length < 2 || !Number.isFinite(g[0]) || !Number.isFinite(g[1])) return null;
  const h = evaluateHeading({ computed: d.computed_compass_angle, raw: d.compass_angle, isPano: d.is_pano, cameraType: d.camera_type });
  return {
    id: String(d.id),
    provider: 'mapillary',
    url: d.thumb_1024_url,
    point: [g[0], g[1]],
    heading: h.heading,
    headingReliable: h.reliable,
    headingSource: h.source,
    headingNote: h.note,
    isPano: d.is_pano === true,
    capturedAt: d.captured_at ? new Date(d.captured_at).toLocaleDateString('de-DE') : undefined,
    attribution: 'Bild: Mapillary-Mitwirkende, CC BY-SA 4.0',
    link: `https://www.mapillary.com/app/?pKey=${d.id}`,
  };
}

/** Bilder nach Eignung sortieren: Entfernung plus Abweichung von der bevorzugten Fahrtrichtung (beide Richtungen zulässig) */
export function rankImages(imgs: StreetImage[], point: LngLat, preferredHeading?: number): StreetImage[] {
  const score = (i: StreetImage) => {
    const dist = Math.hypot((i.point[0] - point[0]) * 68600, (i.point[1] - point[1]) * 111200);
    let h = 0;
    if (preferredHeading !== undefined && i.heading !== null) {
      const x = angleDelta(i.heading, preferredHeading);
      h = Math.min(x, 180 - x);
    }
    return dist + h * 1.5;
  };
  return imgs.slice().sort((a, b) => score(a) - score(b));
}
export function pickNearest(imgs: StreetImage[], point: LngLat, preferredHeading?: number): StreetImage | null {
  return rankImages(imgs, point, preferredHeading)[0] ?? null;
}

interface MapillaryImage {
  id: string;
  thumb_1024_url?: string;
  computed_compass_angle?: number | null;
  compass_angle?: number | null;
  computed_geometry?: { coordinates: number[] };
  geometry?: { coordinates: number[] };
  captured_at?: number;
  is_pano?: boolean;
  camera_type?: string;
}

/**
 * Panoramax (freie, offene Straßenfotos, CC BY-SA, ohne Schlüssel). In Bielefeld bisher nur wenige Bilder.
 * Durchsucht wird der Föderationskatalog api.panoramax.xyz; die Bilder liegen bei den jeweiligen Instanzen.
 */
export class PanoramaxProvider implements StreetViewProvider {
  readonly id = 'panoramax';
  readonly name = 'Panoramax';
  private fetchFn: typeof fetch;
  constructor(fetchFn: typeof fetch = (...a) => fetch(...a)) {
    this.fetchFn = timed(fetchFn);
  }
  isConfigured() {
    return true;
  }
  async search(bbox: [number, number, number, number], limit = 100): Promise<StreetImage[]> {
    const url = `https://api.panoramax.xyz/api/search?bbox=${bbox.map((v) => v.toFixed(6)).join(',')}&limit=${limit}`;
    const r = await this.fetchFn(url);
    if (!r.ok) throw new Error(`Panoramax antwortet mit Fehler ${r.status}.`);
    const j = (await r.json()) as { features?: PanoramaxItem[] };
    return (j.features ?? [])
      .filter((f) => f.geometry?.coordinates && (f.assets?.sd?.href || f.assets?.thumb?.href))
      .map((f) => {
        // 360°-Bilder: field_of_view 360 (STAC-Erweiterung „pers“)
        const fov = f.properties?.['pers:interior_orientation']?.field_of_view;
        const h = evaluateHeading({ computed: f.properties?.['view:azimuth'], isPano: typeof fov === 'number' && fov >= 300 });
        return {
          id: f.id,
          provider: 'panoramax' as const,
          url: (f.assets.sd?.href ?? f.assets.thumb!.href)!,
          point: [f.geometry.coordinates[0], f.geometry.coordinates[1]] as LngLat,
          heading: h.heading,
          headingReliable: h.reliable,
          headingSource: h.source,
          headingNote: h.note,
          isPano: typeof fov === 'number' && fov >= 300,
          capturedAt: f.properties?.datetime ? new Date(f.properties.datetime).toLocaleDateString('de-DE') : undefined,
          attribution: 'Bild: Panoramax-Mitwirkende, CC BY-SA 4.0',
          link: `https://api.panoramax.xyz/#focus=pic&pic=${f.id}`,
        };
      });
  }
  async findNear(point: LngLat, radiusM: number, preferredHeading?: number): Promise<StreetImage | null> {
    const dLon = radiusM / (111320 * Math.cos((point[1] * Math.PI) / 180));
    const dLat = radiusM / 110540;
    const imgs = (await this.search([point[0] - dLon, point[1] - dLat, point[0] + dLon, point[1] + dLat], 30)).filter((i) => i.headingReliable && i.heading !== null);
    return pickNearest(imgs, point, preferredHeading);
  }
}

interface PanoramaxItem {
  id: string;
  geometry: { coordinates: number[] };
  properties?: { 'view:azimuth'?: number; datetime?: string; 'pers:interior_orientation'?: { field_of_view?: number } };
  assets: { sd?: { href: string }; thumb?: { href: string } };
}

/** Auswahl der Bildquelle: Mapillary (mit Token) hat in Bielefeld viel mehr Bilder als Panoramax. */
export function createProvider(settings: { mapillaryToken?: string; photoSource?: 'auto' | 'mapillary' | 'panoramax' | 'none' }): StreetViewProvider | null {
  const src = settings.photoSource ?? 'auto';
  if (src === 'none') return null;
  const hasToken = !!settings.mapillaryToken && /^MLY\|/.test(settings.mapillaryToken.trim());
  if ((src === 'auto' || src === 'mapillary') && hasToken) return new MapillaryProvider(settings.mapillaryToken!);
  if (src === 'auto' || src === 'panoramax') return new PanoramaxProvider();
  return null;
}
