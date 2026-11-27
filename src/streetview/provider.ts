/**
 * Modulare Schnittstelle für Straßenansichten. Der Anbieter kann später gewechselt werden.
 *
 * Umgesetzt: Mapillary (kostenlos, benötigt einen eigenen Client-Token, Bilder CC-BY-SA).
 * Nicht umgesetzt: Google Street View – erfordert ein Google-Cloud-Konto mit Abrechnung (API-Schlüssel)
 * und hat strengere Nutzungsbedingungen. Kann über dieselbe Schnittstelle ergänzt werden.
 */
import type { LngLat } from '../geo/geo';

export interface StreetImage {
  id: string;
  url: string; // Bild-URL (Vorschaubild)
  point: LngLat;
  heading: number | null; // Blickrichtung laut Bildmetadaten
  headingReliable: boolean;
  capturedAt?: string;
  attribution: string;
  link: string; // Link zum Bild beim Anbieter
}

export interface StreetViewProvider {
  readonly id: string;
  readonly name: string;
  isConfigured(): boolean;
  findNear(point: LngLat, radiusM: number, preferredHeading?: number): Promise<StreetImage | null>;
}

export class MapillaryProvider implements StreetViewProvider {
  readonly id = 'mapillary';
  readonly name = 'Mapillary';
  constructor(private token: string, private fetchFn: typeof fetch = (...a) => fetch(...a)) {}

  isConfigured() {
    return /^MLY\|/.test(this.token.trim());
  }

  async findNear(point: LngLat, radiusM: number, preferredHeading?: number): Promise<StreetImage | null> {
    if (!this.isConfigured()) return null;
    const dLon = radiusM / (111320 * Math.cos((point[1] * Math.PI) / 180));
    const dLat = radiusM / 110540;
    const bbox = [point[0] - dLon, point[1] - dLat, point[0] + dLon, point[1] + dLat].map((v) => v.toFixed(6)).join(',');
    // Token als Parameter (vermeidet CORS-Vorabprüfungen mancher Browser)
    const url = `https://graph.mapillary.com/images?access_token=${encodeURIComponent(this.token.trim())}&fields=id,thumb_1024_url,computed_compass_angle,compass_angle,computed_geometry,geometry,captured_at,is_pano&bbox=${bbox}&limit=80`;
    const r = await this.fetchFn(url);
    if (r.status === 401 || r.status === 403) throw new Error('Der Mapillary-Token wurde abgelehnt. Bitte in den Einstellungen prüfen.');
    if (!r.ok) throw new Error(`Mapillary antwortet mit Fehler ${r.status}.`);
    const j = (await r.json()) as { data?: MapillaryImage[] };
    const imgs = (j.data ?? []).filter((d) => d.thumb_1024_url && (d.computed_geometry || d.geometry));
    if (!imgs.length) return null;
    const score = (d: MapillaryImage) => {
      const g = (d.computed_geometry ?? d.geometry)!.coordinates;
      const dist = Math.hypot((g[0] - point[0]) * 68600, (g[1] - point[1]) * 111200);
      const h = d.computed_compass_angle ?? d.compass_angle;
      let hdiff = 0;
      if (preferredHeading !== undefined && h !== undefined) {
        const x = Math.abs(((h - preferredHeading + 540) % 360) - 180);
        hdiff = Math.min(x, 180 - x); // beide Fahrtrichtungen akzeptabel
      }
      return dist + hdiff * 1.5;
    };
    const best = imgs.sort((a, b) => score(a) - score(b))[0];
    const g = (best.computed_geometry ?? best.geometry)!.coordinates as LngLat;
    const heading = best.computed_compass_angle ?? best.compass_angle ?? null;
    return {
      id: best.id,
      url: best.thumb_1024_url!,
      point: [g[0], g[1]],
      heading,
      headingReliable: best.computed_compass_angle !== undefined,
      capturedAt: best.captured_at ? new Date(best.captured_at).toLocaleDateString('de-DE') : undefined,
      attribution: 'Bild: Mapillary-Mitwirkende, CC BY-SA 4.0',
      link: `https://www.mapillary.com/app/?pKey=${best.id}`,
    };
  }
}

interface MapillaryImage {
  id: string;
  thumb_1024_url?: string;
  computed_compass_angle?: number;
  compass_angle?: number;
  computed_geometry?: { coordinates: number[] };
  geometry?: { coordinates: number[] };
  captured_at?: number;
}

/**
 * Panoramax (freie, offene Straßenfotos, CC BY-SA, ohne Schlüssel). In Bielefeld bisher nur wenige Bilder.
 * Durchsucht wird der Föderationskatalog api.panoramax.xyz; die Bilder liegen bei den jeweiligen Instanzen.
 */
export class PanoramaxProvider implements StreetViewProvider {
  readonly id = 'panoramax';
  readonly name = 'Panoramax';
  constructor(private fetchFn: typeof fetch = (...a) => fetch(...a)) {}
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
        const az = f.properties?.['view:azimuth'];
        return {
          id: f.id,
          url: (f.assets.sd?.href ?? f.assets.thumb!.href)!,
          point: [f.geometry.coordinates[0], f.geometry.coordinates[1]] as LngLat,
          heading: typeof az === 'number' ? az : null,
          headingReliable: typeof az === 'number',
          capturedAt: f.properties?.datetime ? new Date(f.properties.datetime).toLocaleDateString('de-DE') : undefined,
          attribution: 'Bild: Panoramax-Mitwirkende, CC BY-SA 4.0',
          link: `https://api.panoramax.xyz/#focus=pic&pic=${f.id}`,
        };
      });
  }
  async findNear(point: LngLat, radiusM: number, preferredHeading?: number): Promise<StreetImage | null> {
    const dLon = radiusM / (111320 * Math.cos((point[1] * Math.PI) / 180));
    const dLat = radiusM / 110540;
    const imgs = await this.search([point[0] - dLon, point[1] - dLat, point[0] + dLon, point[1] + dLat], 30);
    if (!imgs.length) return null;
    const score = (i: StreetImage) => {
      const dist = Math.hypot((i.point[0] - point[0]) * 68600, (i.point[1] - point[1]) * 111200);
      let h = 0;
      if (preferredHeading !== undefined && i.heading !== null) {
        const x = Math.abs(((i.heading - preferredHeading + 540) % 360) - 180);
        h = Math.min(x, 180 - x);
      }
      return dist + h * 1.5;
    };
    return imgs.sort((a, b) => score(a) - score(b))[0];
  }
}

interface PanoramaxItem {
  id: string;
  geometry: { coordinates: number[] };
  properties?: { 'view:azimuth'?: number; datetime?: string };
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
