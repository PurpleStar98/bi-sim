import fs from 'node:fs';
import { expect, test as base, type Page } from '@playwright/test';

/** Standard für die Tests: kein automatisches Weiter nach der Rückmeldung (eigener Test prüft es gezielt) */
const test = base.extend<{ autoNext: number }>({
  autoNext: [0, { option: true }],
  page: async ({ page, autoNext }, provide) => {
    await page.addInitScript((n) => {
      (window as unknown as { __BISIM_TEST_DEFAULTS__: unknown }).__BISIM_TEST_DEFAULTS__ = { autoNext: n };
    }, autoNext);
    await provide(page);
  },
});

async function mapBox(page: Page) {
  const box = await page.locator('[data-testid=map]').first().boundingBox();
  if (!box) throw new Error('Karte nicht sichtbar');
  return box;
}
/** Im Kreuzungstraining nur die genannten Aufgabentypen aktiv lassen */
async function onlyTypes(page: Page, keep: string[]) {
  const chips = page.locator('.chips .chip');
  await chips.first().waitFor();
  const n = await chips.count();
  for (let i = 0; i < n; i++) {
    const c = chips.nth(i);
    const label = (await c.textContent())!.trim();
    const box = c.locator('input');
    if (keep.includes(label) !== (await box.isChecked())) await box.click();
  }
}

/** Straßenfotos aus (Tests sollen nicht von externen Bilddiensten abhängen) */
async function noPhotos(page: Page) {
  const cb = page.getByLabel(/Straßenfotos verwenden/);
  if (await cb.isChecked()) await cb.uncheck();
}

/** Sicherung über den Wiederherstellungsdialog einspielen (Zusammenführen) */
async function restoreFile(page: Page, file: string) {
  await page.goto('/#/einstellungen');
  await page.getByTestId('backup-restore').click();
  await page.getByTestId('src-file').waitFor();
  await page.getByTestId('import-file').setInputFiles(file);
  await expect(page.getByTestId('restore-compare')).toBeVisible();
  await Promise.all([page.waitForEvent('load'), page.getByTestId('restore-apply').click()]);
}

async function waitMap(page: Page) {
  await expect(page.locator('.maplibregl-canvas').first()).toBeVisible();
  await page.waitForTimeout(800);
}
type CamMap = { getZoom(): number; getBearing(): number; getCenter(): { lng: number; lat: number }; isMoving(): boolean; setBearing(b: number): void; _loaded?: boolean };
/** Kartenkamera (Zoom, Drehung, Mitte) der ersten Karte */
async function cam(page: Page) {
  return page.evaluate(() => {
    const m = (document.querySelector('[data-testid=map]') as HTMLElement & { __bisimMap: CamMap }).__bisimMap;
    return { z: m.getZoom(), b: m.getBearing(), c: m.getCenter(), moving: m.isMoving(), loaded: !!m._loaded };
  });
}
/** warten, bis die Karte geladen ist und steht (Anfangs-Zoom auf die Aufgabe abgeschlossen) */
async function settle(page: Page) {
  let last = '';
  let same = 0;
  for (let i = 0; i < 60; i++) {
    const c = await cam(page);
    const key = `${c.z.toFixed(3)}|${c.b.toFixed(2)}|${c.c.lng.toFixed(5)}`;
    same = c.loaded && !c.moving && key === last ? same + 1 : 0;
    if (same >= 2) return c;
    last = key;
    await page.waitForTimeout(250);
  }
  return cam(page);
}

test('Start und Navigation', async ({ page, isMobile }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Übersicht' })).toBeVisible();
  await expect(page.getByTestId('stats')).toContainText('Straßen geübt');
  await expect(page.getByTestId('forecast')).toBeVisible();
  // ohne Lernstand: statt Sicherungsstatus der Hinweis auf Wiederherstellung
  await expect(page.getByRole('link', { name: 'Lernstand aus einer Sicherung wiederherstellen' })).toBeVisible();
  const targets: [string, string][] = [
    ['Training', 'Training'],
    ['Karte', 'Ortskenntnis'],
    ['Simulation', 'Orientierungssimulation'],
  ];
  for (const [link, heading] of targets) {
    await page.getByRole('link', { name: link, exact: true }).first().click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }
  for (const [link, heading] of [['Straßenquiz', 'Straßenquiz'], ['Kreuzungen & Netz', 'Kreuzungstraining'], ['Routen', 'Routenplanung'], ['Stadtbezirke', 'Stadtbezirke'], ['Fortschritt', 'Fortschritt'], ['Einstellungen', 'Einstellungen']]) {
    if (isMobile) {
      await page.getByRole('button', { name: 'Mehr', exact: true }).click();
      await page.getByRole('menuitem', { name: link }).click();
    } else await page.getByRole('link', { name: link }).first().click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }
});

test('Straßenquiz: Frage, Antwort per Tippen, Speicherung', async ({ page }) => {
  await page.goto('/#/quiz');
  await page.getByTestId('area-select').selectOption('d:Mitte');
  await page.getByTestId('quiz-start').click();
  const street = await page.getByTestId('quiz-street').textContent();
  expect(street?.length).toBeGreaterThan(2);
  await waitMap(page);
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  const fb = page.getByTestId('quiz-feedback');
  await expect(fb).toBeVisible();
  await expect(fb).toContainText(street!.replace(/ \(.*\)$/, ''));
  await expect(fb).toContainText('Lernstand');
  // Fortschritt zeigt den Versuch
  await page.goto('/#/fortschritt');
  await expect(page.getByText('Straßenkenntnis')).toBeVisible();
  const row = page.locator('tr', { hasText: 'Straßenkenntnis' });
  await expect(row.locator('td').nth(1)).toHaveText('1');
});

test('Route Builder: Freihand-Zeichnung mit Touch-Umschalter und Bewertung', async ({ page }) => {
  await page.goto('/#/route');
  await page.getByTestId('route-start-btn').click();
  await expect(page.getByTestId('route-start')).toBeVisible();
  await waitMap(page);
  const toggle = page.getByTestId('draw-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  // Karte bewegen: im Bewegungsmodus darf nichts gezeichnet werden
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  const b = await mapBox(page);
  await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.55, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('route-submit')).toBeDisabled();
  // Zeichnen
  await toggle.click();
  await page.mouse.move(b.x + b.width * 0.25, b.y + b.height * 0.4);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(b.x + b.width * (0.25 + i * 0.025), b.y + b.height * (0.4 + i * 0.01));
  await page.mouse.up();
  await expect(page.getByTestId('route-submit')).toBeEnabled();
  await page.getByTestId('route-submit').click();
  const fb = page.getByTestId('route-feedback');
  await expect(fb).toBeVisible({ timeout: 20000 });
  await expect(fb).toContainText('Schnellste Route');
});

test('Route Builder: Zwischenpunkte', async ({ page }) => {
  await page.goto('/#/route');
  await page.getByTestId('route-start-btn').click();
  await waitMap(page);
  await page.getByRole('radio', { name: 'Zwischenpunkte' }).click();
  const b = await mapBox(page);
  // so lange auf verschiedene Stellen tippen, bis ein Punkt auf einer Straße liegt
  for (const [fx, fy] of [[0.5, 0.5], [0.4, 0.45], [0.6, 0.4], [0.45, 0.6], [0.55, 0.3], [0.35, 0.35], [0.65, 0.55]]) {
    await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
    // ein einfacher Tipp gilt erst nach der Doppeltipp-Wartezeit (sonst wären zwei schnelle Tipps ein Doppeltipp)
    await page.waitForTimeout(450);
    if (await page.getByText(/Tippe Zwischenpunkte \([1-9]\d*\)/).isVisible()) break;
  }
  await expect(page.getByText(/Tippe Zwischenpunkte \([1-9]\d*\)/)).toBeVisible();
  await page.getByTestId('route-submit').click();
  await expect(page.getByTestId('route-feedback')).toBeVisible({ timeout: 20000 });
});

test('Kreuzungstraining: Multiple Choice und Rückmeldung', async ({ page }) => {
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Welche Straßen treffen sich hier?', 'Welche Straße kreuzt?', 'Lage zueinander', 'Verbindende Straße zwischen zwei Straßen', 'Querstraße zwischen zwei Kreuzungen']);
  await page.getByTestId('net-start').click();
  await expect(page.getByTestId('net-question')).toBeVisible();
  await page.locator('.choices .choice').first().click();
  await expect(page.getByTestId('net-feedback')).toBeVisible();
  await expect(page.getByTestId('net-feedback')).toContainText('Richtig');
});

test('Simulation im Kartenmodus mit Kartenrotation', async ({ page }) => {
  await page.goto('/#/simulation');
  await noPhotos(page);
  await page.getByLabel('mit Routenaufgabe').uncheck();
  await page.getByTestId('sim-start').click();
  await expect(page.getByTestId('sim-question')).toContainText('Auf welcher Straße');
  await waitMap(page);
  // Karte ist in Blickrichtung gedreht: Kompassnadel ist nicht genordet (außer bei Kurs ~0°)
  const bearing = async () => (await settle(page)).b;
  await expect(page.getByTestId('heading-up')).toBeVisible();
  const headingBearing = await bearing();
  // Kompass antippen = Norden oben; „↑ Blickrichtung“ dreht wieder zurück
  await page.locator('.maplibregl-ctrl-compass').click();
  expect(Math.abs(await bearing())).toBeLessThan(0.5);
  await page.getByTestId('heading-up').click();
  expect(Math.abs((await bearing()) - headingBearing)).toBeLessThan(0.5);
  await page.locator('.maplibregl-ctrl-compass').click();
  expect(Math.abs(await bearing())).toBeLessThan(0.5);
  await page.locator('.choices .choice').first().click();
  await expect(page.getByTestId('sim-feedback')).toBeVisible();
  await page.getByTestId('sim-next').click();
  if (await page.getByText('Welche Straße erreichst du').isVisible()) {
    await page.locator('.choices .choice').first().click();
    await page.getByTestId('sim-next').click();
  }
  await expect(page.getByTestId('sim-question')).toContainText('Wo in Bielefeld');
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('sim-feedback')).toContainText('entfernt');
  await page.getByTestId('sim-next').click();
  await page.getByTestId('sim-finish').click();
  await expect(page.getByTestId('sim-summary')).toBeVisible();
});

test('Stadtbezirk-Detail mit Straßenliste', async ({ page }) => {
  await page.goto('/#/stadtteile/Gadderbaum');
  await expect(page.getByRole('heading', { name: 'Stadtbezirk Gadderbaum' })).toBeVisible();
  const rows = page.locator('.street-row');
  expect(await rows.count()).toBeGreaterThan(30);
  await rows.first().click();
  await expect(rows.first()).toHaveClass(/active/);
});

test('Backup herunterladen', async ({ page }) => {
  await page.goto('/#/einstellungen');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(dl.suggestedFilename()).toMatch(/^bi-sim-backup-.*\.json$/);
  const path = await dl.path();
  const json = JSON.parse(fs.readFileSync(path, 'utf8'));
  expect(json.format).toBe('bi-sim-backup');
});

test('PWA: Manifest und Service Worker', async ({ page }) => {
  await page.goto('/');
  const manifest = await page.evaluate(async () => (await fetch(document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href)).json());
  expect(manifest.short_name).toBe('BI-SIM');
  expect(manifest.icons.some((i: { sizes: string }) => i.sizes === '512x512')).toBe(true);
  const sw = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return !!reg.active;
  });
  expect(sw).toBe(true);
});

test('Tagestraining: Ablauf mit mehreren Schritten', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('start-daily').click();
  await expect(page.getByTestId('plan-goal')).toContainText('Ziel heute');
  await expect(page.getByText('Warum:').first()).toBeVisible();
  await page.getByTestId('plan-start').click();
  await expect(page.getByText(/Schritt 1\/\d/)).toBeVisible();
  // ersten Schritt überspringen -> zweiter Schritt startet
  await page.getByRole('button', { name: 'Überspringen' }).click();
  await expect(page.getByText(/Schritt 2\/\d/)).toBeVisible();
  // Begründung: am PC sichtbar, auf dem Handy auf Wunsch
  if (!(await page.locator('.daily-reason').isVisible())) await page.getByTestId('daily-why').click();
  await expect(page.locator('.daily-reason')).toContainText('Warum:');
});

test('Einstellungen: Dunkelmodus und Offline-Karte', async ({ page }) => {
  await page.goto('/#/einstellungen');
  await page.getByRole('radio', { name: 'Dunkel' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('radio', { name: 'Offline-Karte' }).click();
  await page.goto('/#/quiz');
  await page.getByTestId('quiz-start').click();
  await expect(page.getByTestId('map')).toHaveAttribute('data-style', 'offline', { timeout: 15000 });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('Kreuzung im Luftbild benennen (Eingabe mit Vorschlägen)', async ({ page }) => {
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Kreuzung im Luftbild benennen']);
  await page.getByTestId('net-start').click();
  await expect(page.getByTestId('name-input-0')).toBeVisible();
  await expect(page.getByTestId('map')).toHaveAttribute('data-imagery', '1');
  await page.getByTestId('name-input-0').fill('Bah');
  await expect(page.locator('.suggestions button').first()).toBeVisible();
  await page.locator('.suggestions button').first().click();
  await page.getByTestId('name-submit').click();
  await expect(page.getByTestId('net-feedback')).toBeVisible();
  // Luftbild lässt sich auf Karte umschalten
  await page.getByTestId('imagery-toggle').click();
  await expect(page.getByTestId('map')).toHaveAttribute('data-imagery', '0');
});

test('Simulation: FR-Hinweis, Ziel zuerst suchen, dann Route zeichnen', async ({ page }) => {
  await page.goto('/#/simulation');
  await noPhotos(page);
  await page.getByTestId('sim-start').click();
  await expect(page.getByTestId('fr-hint')).toContainText(/FR (Norden|Nordosten|Osten|Südosten|Süden|Südwesten|Westen|Nordwesten)/);
  await expect(page.getByTestId('map')).toHaveAttribute('data-imagery', '1');
  await page.locator('.choices .choice').first().click();
  await page.getByTestId('sim-next').click();
  if (await page.getByText('Welche Straße erreichst du').isVisible()) {
    await page.locator('.choices .choice').first().click();
    await page.getByTestId('sim-next').click();
  }
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.getByTestId('undo-now').click();
  await page.getByTestId('sim-next').click();
  await expect(page.getByTestId('find-hint')).toBeVisible();
  await expect(page.getByTestId('route-target')).toContainText('Kreuzung');
  await expect(page.getByTestId('route-submit')).toHaveCount(0); // erst Ziel suchen
  await waitMap(page);
  const b2 = await mapBox(page);
  await page.mouse.click(b2.x + b2.width * 0.55, b2.y + b2.height * 0.45);
  await expect(page.getByTestId('find-result')).toBeVisible();
  await expect(page.getByTestId('draw-toggle')).toBeVisible();
});

test('Trainingsgebiet: Bezirke kombinieren und Umriss zeichnen', async ({ page }) => {
  await page.goto('/#/gebiete');
  await page.getByTestId('area-new').click();
  await page.getByTestId('area-name').fill('Testbereich');
  await page.getByText('Gadderbaum', { exact: true }).click();
  await expect(page.getByTestId('area-count')).toContainText(/[1-9]\d* Straßen/);
  const before = Number((await page.getByTestId('area-count').textContent())!.match(/\d+/)![0]);
  await waitMap(page);
  await page.getByTestId('area-draw').click();
  const m = await mapBox(page);
  const cx = m.x + m.width * 0.5, cy = m.y + m.height * 0.45, r = m.width * 0.2;
  await page.mouse.move(cx + r, cy);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) await page.mouse.move(cx + r * Math.cos((i / 30) * 2 * Math.PI), cy + r * Math.sin((i / 30) * 2 * Math.PI));
  await page.mouse.up();
  await expect.poll(async () => Number((await page.getByTestId('area-count').textContent())!.match(/\d+/)![0])).toBeGreaterThan(before);
  await page.getByTestId('area-save').click();
  await expect(page.getByText('Testbereich')).toBeVisible();
  // Gebiet ist im Quiz auswählbar und aktiv
  await page.goto('/#/quiz');
  await expect(page.getByTestId('area-select').locator('option:checked')).toHaveText('Testbereich');
  await page.getByTestId('quiz-start').click();
  await expect(page.getByTestId('quiz-street')).toBeVisible();
});

test('Routenplanung: Ziel zuerst finden', async ({ page }) => {
  await page.goto('/#/route');
  await page.getByTestId('locate-target').check();
  await page.getByTestId('route-start-btn').click();
  await expect(page.getByTestId('find-hint')).toBeVisible();
  await waitMap(page);
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width * 0.5, b.y + b.height * 0.5);
  await expect(page.getByTestId('find-result')).toBeVisible();
  await expect(page.getByTestId('route-submit')).toBeVisible();
});

test('Netzverständnis: Mehrfachauswahl wird bewertet', async ({ page }) => {
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Straßen in der Nähe (Mehrfachauswahl)', 'Straßen eines Bezirks (Mehrfachauswahl)']);
  await page.getByTestId('net-start').click();
  await expect(page.getByTestId('net-question')).toContainText(/Welche dieser Straßen/);
  await page.locator('.choices.multi .choice').first().click();
  await expect(page.locator('.choices.multi .choice').first()).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('multi-submit').click();
  await expect(page.getByTestId('net-feedback')).toContainText(/gehört (nicht )?dazu/, { timeout: 15000 });
});

test('Ortskenntnis-Karte: Heatmap mit Demo-Lernstand, Filter, Detail, Fokus-Training', async ({ page }) => {
  await restoreFile(page, 'tests/fixtures/demo-backup.json');
  await page.goto('/#/uebersicht');
  const stats = page.getByTestId('heat-stats');
  await expect(stats).toContainText('Straßen im Gebiet');
  const trained = Number((await stats.locator('div').nth(1).locator('strong').textContent())!);
  expect(trained).toBeGreaterThan(100);
  // Kein Einzeltreffer ist "gefestigt": Ansicht Gesamt -> gefestigt nur mit 2 Kompetenzen
  await page.getByTestId('heat-mode').selectOption('erkennung');
  await expect(stats).toContainText('gefestigt');
  // Bezirk filtern
  await page.getByRole('button', { name: /^Brackwede/ }).click();
  await expect(stats.locator('div').first()).not.toContainText('2566');
  // Fokus-Training für schwache Straßen
  await page.getByTestId('train-weak').click();
  await expect(page.getByTestId('plan-goal')).toContainText('Fokus-Training');
  await page.getByTestId('plan-start').click();
  await expect(page.getByText(/Schritt 1\/\d/)).toBeVisible();
});

test('Simulation Stufe 1 (Auswahl) und Stufe 2 als Einzelaufgaben mit „Nächste Aufgabe“', async ({ page }) => {
  await page.goto('/#/simulation');
  await noPhotos(page);
  await page.getByRole('radio', { name: 'Auswahl', exact: true }).click();
  await page.getByTestId('stage-1').click();
  await expect(page.getByTestId('stage-question')).toContainText('Welche Straße ist das?');
  await page.locator('.choices .choice').first().click();
  await expect(page.getByTestId('stage-feedback')).toBeVisible();
  await page.getByTestId('stage-next').click(); // „Beenden“
  await expect(page.getByTestId('sim-summary')).toBeVisible();
  await page.getByTestId('stage-2').click();
  // Stufe 2: genau eine Orientierungsaufgabe je Ort, ohne Kompass
  for (let unit = 0; unit < 2; unit++) {
    // neue Aufgabe abwarten (die Rückmeldung der vorherigen ist verschwunden)
    await expect(page.getByTestId('stage-feedback')).toHaveCount(0, { timeout: 15000 });
    const q = page.getByTestId('stage-question');
    await expect(q).toContainText(/Himmelsrichtung|Stadtbezirk|Hauptverkehrsstraße|Wo in Bielefeld/, { timeout: 15000 });
    await expect(page.getByTestId('subtask-nav')).toHaveCount(0);
    const text = (await q.textContent()) ?? '';
    if (/Himmelsrichtung/.test(text)) {
      await expect(page.locator('.maplibregl-ctrl-compass')).toHaveCount(0);
      await page.getByRole('button', { name: 'Norden', exact: true }).click();
      await expect(page.getByTestId('stage-feedback')).toContainText(/° = (Norden|Nordosten|Osten|Südosten|Süden|Südwesten|Westen|Nordwesten)/);
    } else if (/Wo in Bielefeld/.test(text)) {
      await page.getByTestId('peek-done').click();
      await waitMap(page);
      const b = await mapBox(page);
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await page.getByTestId('undo-now').click();
      await expect(page.getByTestId('stage-feedback')).toContainText('vom tatsächlichen Standort');
    } else {
      await page.locator('.choices .choice').first().click();
      await expect(page.getByTestId('stage-feedback')).toContainText('Richtig');
    }
    if (unit === 0) await page.getByTestId('stage-next-task').click();
    else await page.getByTestId('stage-next').click();
  }
  await expect(page.getByTestId('sim-units')).toContainText('2 Aufgaben');
});

test('Simulation Stufe 5: Route im Kopf als Straßenfolge', async ({ page }) => {
  await page.goto('/#/simulation');
  await page.getByTestId('stage-5').click();
  await expect(page.getByTestId('mental-route')).toBeVisible();
  await expect(page.getByTestId('map')).toHaveCount(0); // keine Karte während der Planung
  await page.getByTestId('seq-input').fill('Herforder Straße');
  await page.getByTestId('seq-add').click();
  await page.getByTestId('seq-input').fill('Detmolder Straße');
  await page.getByTestId('seq-add').click();
  await expect(page.getByTestId('seq-list').locator('li')).toHaveCount(2);
  await page.getByTestId('seq-check').click();
  await expect(page.getByTestId('mental-feedback')).toContainText('Deine Folge');
});

test('Simulation Stufe 6: Streckenverfolgung ohne Karte', async ({ page }) => {
  await page.goto('/#/simulation');
  await noPhotos(page);
  await page.getByTestId('stage-6').click();
  await expect(page.getByTestId('drive-card')).toContainText('Start:');
  await expect(page.getByTestId('map')).toHaveCount(0);
  for (let i = 0; i < 60; i++) {
    if (await page.getByTestId('drive-next').isVisible()) await page.getByTestId('drive-next').click();
    else if (await page.getByTestId('stage-input').isVisible()) {
      await page.getByTestId('stage-input').fill('Weiß ich nicht');
      await page.getByTestId('stage-submit').click();
    } else if (await page.getByTestId('undo-now').isVisible()) await page.getByTestId('undo-now').click();
    else if (await page.getByRole('button', { name: 'Norden', exact: true }).isVisible()) await page.getByRole('button', { name: 'Norden', exact: true }).click();
    else if (await page.getByTestId('stage-next').isVisible()) await page.getByTestId('stage-next').click();
    else await page.waitForTimeout(200);
    if (await page.getByTestId('map').isVisible()) break;
  }
  await expect(page.getByTestId('stage-question')).toContainText('Wo bist du jetzt?');
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId('stage-feedback')).toContainText('vom Endpunkt');
  // falsch eingegebene Straßen der Zwischenfragen werden ehrlich eingeordnet
  await expect(page.getByTestId('name-compare')).toContainText('Weiß ich nicht');
});

test('Routen: Vergleich, Bezirk → Bezirk und Planung im Kopf', async ({ page }) => {
  await page.goto('/#/route');
  await page.getByRole('radio', { name: 'Routen vergleichen' }).click();
  await page.getByTestId('route-start-btn').click();
  await expect(page.getByTestId('compare-question')).toContainText('kürzesten');
  await page.locator('.choices .choice').first().click();
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('compare-question')).toContainText('schnellsten');
  await page.locator('.choices .choice').first().click();
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('compare-feedback')).toContainText('Kürzeste: Route');
  await page.getByTestId('compare-done').click();
  await page.getByRole('radio', { name: 'Bezirk → Bezirk' }).click();
  await page.getByTestId('from-district').selectOption('Mitte');
  await page.getByTestId('to-district').selectOption('Heepen');
  await page.getByTestId('route-start-btn').click();
  await expect(page.getByTestId('route-start')).toBeVisible();
});

test('Trainingsgebiet aus einzelnen Straßen (per Name)', async ({ page }) => {
  await page.goto('/#/gebiete/neu');
  await page.getByTestId('area-name').fill('Pendelstrecke');
  await page.getByRole('radio', { name: 'Straßen antippen' }).click();
  await page.getByTestId('area-street-input').fill('Herforder Straße');
  await page.getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(page.getByTestId('area-count')).toContainText(/^[1-9]\d* Straßen/);
  await page.getByTestId('area-save').click();
  await expect(page.getByText('Pendelstrecke')).toBeVisible();
});

test('Kompetenzprofil zeigt fehlende Daten ehrlich an', async ({ page }) => {
  await page.goto('/#/fortschritt');
  await expect(page.getByTestId('competence')).toContainText('Langfristige Erinnerung');
  await expect(page.getByTestId('competence')).toContainText('zu wenig Daten');
});

test('Eigener Startpunkt: festlegen und Route von dort', async ({ page }) => {
  await page.goto('/#/startpunkte');
  await page.getByTestId('sp-name').fill('Basis');
  await waitMap(page);
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByText('Aufgaben starten an:')).toBeVisible();
  await page.getByTestId('sp-save').click();
  await expect(page.getByText('„Basis“ gespeichert')).toBeVisible();
  await page.goto('/#/route');
  await expect(page.getByTestId('start-select').locator('option:checked')).toHaveText('Von Startpunkt: Basis');
  await page.getByTestId('route-start-btn').click();
  await expect(page.getByTestId('route-start')).toHaveText('Basis');
});

test('Rückgängig: Antwort zurücknehmen und andere wählen', async ({ page }) => {
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Welche Straße kreuzt?', 'Lage zueinander']);
  await page.getByTestId('net-start').click();
  await page.locator('.choices .choice').first().click();
  await expect(page.getByTestId('undo-bar')).toBeVisible();
  await page.getByTestId('undo').click();
  await expect(page.getByTestId('undo-bar')).toHaveCount(0);
  await expect(page.getByTestId('net-feedback')).toHaveCount(0);
  await page.locator('.choices .choice').nth(1).click();
  await expect(page.locator('.choices .choice').nth(1)).toHaveClass(/pending/);
  await expect(page.getByTestId('net-feedback')).toBeVisible({ timeout: 6000 });
});

test('Quiz: Tipp mit Bedenkzeit, Rückgängig entfernt den Tipp', async ({ page }) => {
  await page.goto('/#/quiz');
  await page.getByTestId('quiz-start').click();
  await waitMap(page);
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId('undo-bar')).toBeVisible();
  await page.getByTestId('undo').click();
  await page.waitForTimeout(3000);
  await expect(page.getByTestId('quiz-feedback')).toHaveCount(0);
  await page.mouse.click(b.x + b.width / 3, b.y + b.height / 3);
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('quiz-feedback')).toBeVisible();
});

test('Zwischenpunkte verraten keine Route; Zeichnung wird live erkannt', async ({ page }) => {
  await page.goto('/#/route');
  await page.getByTestId('route-start-btn').click();
  await waitMap(page);
  const b = await mapBox(page);
  // Zeichnen: Live-Erkennung
  await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.45);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(b.x + b.width * (0.3 + i * 0.02), b.y + b.height * 0.45);
  await page.mouse.up();
  await expect(page.getByTestId('match-info')).toContainText('Erkannt:');
  // Zwischenpunkte: nur Punkte + gerade Verbindung
  await page.getByRole('radio', { name: 'Zwischenpunkte' }).click();
  for (const [fx, fy] of [[0.5, 0.5], [0.4, 0.45], [0.6, 0.4], [0.45, 0.6], [0.55, 0.3], [0.35, 0.35], [0.65, 0.55], [0.3, 0.6], [0.7, 0.3], [0.5, 0.25]]) {
    await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
    // ein einfacher Tipp gilt erst nach der Doppeltipp-Wartezeit (sonst wären zwei schnelle Tipps ein Doppeltipp)
    await page.waitForTimeout(450);
    if (await page.getByText(/Tippe Zwischenpunkte \([1-9]\d*\)/).isVisible()) break;
  }
  await expect(page.getByText(/Tippe Zwischenpunkte \([1-9]\d*\)/)).toBeVisible();
  // Vor dem Einreichen gibt es keine berechnete Route (nur Punkte); Bewertung erst nach „Einreichen“
  await expect(page.getByTestId('route-feedback')).toHaveCount(0);
});

test('Startseite zeigt die Ortskenntnis-Karte', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('heat-preview')).toContainText('Deine Ortskenntnis');
  await expect(page.getByTestId('heat-preview')).toContainText('Untrainiert');
});

// ---------------------------------------------------------------- v0.4

test('Tipps: gestuft, mit Abzug, auf der Karte eingegrenzt', async ({ page }) => {
  await page.goto('/#/quiz');
  await page.getByTestId('quiz-start').click();
  await waitMap(page);
  await page.getByTestId('tip-btn').click();
  await expect(page.getByTestId('tip-list')).toContainText('Stadtbezirk');
  await page.getByTestId('tip-btn').click();
  // der neueste Tipp ausgeschrieben, frühere einklappbar
  await expect(page.getByTestId('tip-list').locator('li.tip')).toHaveCount(1);
  await page.getByTestId('tip-more').click();
  await expect(page.getByTestId('tip-list').locator('li.tip')).toHaveCount(2);
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('quiz-feedback')).toBeVisible();
  await expect(page.getByTestId('tip-btn')).toHaveCount(0); // nach der Auflösung keine Tipps mehr
});

test('Serie mit Auswertung am Ende: zurückblättern, Antwort ändern, einmal werten', async ({ page }) => {
  await page.goto('/#/quiz');
  await page.getByRole('radio', { name: 'Am Ende (änderbar)' }).click();
  await page.getByTestId('quiz-start').click();
  await waitMap(page);
  const b = await mapBox(page);
  const count = Number((await page.locator('.task-meta .pill').first().textContent())!.split('/')[1]);
  for (let i = 0; i < count; i++) {
    await page.mouse.click(b.x + b.width * (0.4 + i * 0.01), b.y + b.height / 2);
    await page.getByTestId('undo-now').click();
    if (i < count - 1) await page.getByTestId('series-next').click();
  }
  // zurück zur ersten Aufgabe: Antwort ist noch da und änderbar
  await page.getByTestId('sub-dot-0').click();
  await expect(page.locator('.task-meta .pill').first()).toHaveText(`1 / ${count}`);
  await expect(page.getByText('Deine Antwort (blau) ist gespeichert')).toBeVisible();
  await page.mouse.click(b.x + b.width * 0.6, b.y + b.height * 0.4);
  await page.getByTestId('undo-now').click();
  await page.getByTestId(`sub-dot-${count - 1}`).click();
  await page.getByTestId('series-evaluate').click();
  await expect(page.getByTestId('quiz-feedback')).toBeVisible();
  await expect(page.locator('.task-meta .pill').first()).toHaveText(`1 / ${count}`);
  // durch die Ergebnisse blättern und abschließen
  for (let i = 0; i < count - 1; i++) await page.getByTestId('quiz-next').click();
  await page.getByTestId('quiz-next').click();
  // jede Straße genau einmal gewertet
  await expect(page.getByTestId('summary')).toContainText(`Durchschnitt aus ${count} Aufgaben`);
  await expect(page.getByTestId('summary').locator('tbody tr')).toHaveCount(count);
});

test('Vollbild: Trainingsbereich füllt den Bildschirm, Kartenausschnitt und Aufgabe bleiben erhalten', async ({ page }) => {
  await page.goto('/#/route');
  await page.getByTestId('route-start-btn').click();
  await waitMap(page);
  const target = await page.getByTestId('route-target').textContent();
  // keine Drehknöpfe mehr – Vollbild sitzt oben links in der Kartenleiste
  await expect(page.getByRole('radio', { name: 'N oben' })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Drehen' })).toHaveCount(0);
  await settle(page);
  await page.evaluate(() => (document.querySelector('[data-testid=map]') as HTMLElement & { __bisimMap: CamMap }).__bisimMap.setBearing(37));
  const camBefore = await cam(page);
  await page.getByTestId('map-maximize').click();
  await expect(page.locator('.trainer.fs-active')).toBeVisible();
  const vp = page.viewportSize()!;
  const box = (await page.locator('.trainer.fs-active').boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(vp.width - 1);
  expect(box.height).toBeGreaterThanOrEqual(vp.height - 1);
  await expect(page.locator('.bottom-nav')).toBeHidden();
  // Aufgabe, Ziel und Antwortbereich bleiben erreichbar
  await expect(page.getByTestId('route-target')).toHaveText(target!);
  await expect(page.getByTestId('route-target')).toBeInViewport();
  const camIn = await settle(page);
  expect(Math.abs(camIn.b - 37)).toBeLessThan(0.5);
  expect(Math.abs(camIn.z - camBefore.z)).toBeLessThan(0.6);
  await page.getByTestId('map-maximize').click();
  await expect(page.locator('.trainer.fs-active')).toHaveCount(0);
  await expect(page.getByTestId('route-target')).toHaveText(target!);
  const bAfter = (await settle(page)).b;
  expect(Math.abs(bAfter - 37)).toBeLessThan(0.5);
  // Escape verlässt das Vollbild ebenfalls
  await page.getByTestId('map-maximize').click();
  await expect(page.locator('.trainer.fs-active')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.trainer.fs-active')).toHaveCount(0);
});

test('Gesten: Doppeltipp zoomt an der Stelle und gibt keine Antwort; einfacher Tipp antwortet', async ({ page }) => {
  await page.goto('/#/quiz');
  await page.getByTestId('quiz-start').click();
  await waitMap(page);
  const b = await mapBox(page);
  const z0 = (await settle(page)).z;
  await page.mouse.dblclick(b.x + b.width * 0.5, b.y + b.height * 0.55);
  const z1 = (await settle(page)).z;
  expect(z1).toBeGreaterThan(z0 + 0.5);
  // keine Antwort ausgelöst
  await expect(page.getByTestId('undo-now')).toHaveCount(0);
  await expect(page.getByTestId('quiz-feedback')).toHaveCount(0);
  // Doppeltipp auch im Vollbild
  await page.getByTestId('map-maximize').click();
  await page.waitForTimeout(400);
  const b2 = await mapBox(page);
  await page.mouse.dblclick(b2.x + b2.width * 0.4, b2.y + b2.height * 0.5);
  await page.waitForTimeout(900);
  await expect(page.getByTestId('undo-now')).toHaveCount(0);
  await expect(page.getByTestId('quiz-feedback')).toHaveCount(0);
  // einfacher Tipp ist eine Antwort
  await page.mouse.click(b2.x + b2.width * 0.5, b2.y + b2.height * 0.5);
  await expect(page.getByTestId('undo-now').or(page.getByTestId('quiz-feedback'))).toBeVisible();
});

test('Gesten (Touch): doppeltippen, halten und nach oben ziehen vergrößert, nach unten verkleinert – ohne Antwort', async ({ page, context, isMobile }) => {
  test.skip(!isMobile, 'Touch-Gesten nur auf dem Smartphone');
  await page.goto('/#/quiz');
  await page.getByTestId('quiz-start').click();
  await waitMap(page);
  const b = await mapBox(page);
  const cdp = await context.newCDPSession(page);
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', yy: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: yy, id: 1 }] });
  // ohne Wartezeiten: der zweite Tipp muss innerhalb von 0,5 s folgen (unter Last sind CDP-Aufrufe langsam)
  const tapDrag = async (dy: number) => {
    await touch('touchStart', y);
    await touch('touchEnd', y);
    await touch('touchStart', y);
    for (let i = 1; i <= 10; i++) await touch('touchMove', y + (dy * i) / 10);
    await touch('touchEnd', y + dy);
  };
  const z0 = (await settle(page)).z;
  await tapDrag(-120);
  const z1 = (await settle(page)).z;
  expect(z1).toBeGreaterThan(z0 + 0.4);
  await tapDrag(120);
  const z2 = (await settle(page)).z;
  expect(z2).toBeLessThan(z1 - 0.4);
  // Doppeltipp per Touch zoomt ebenfalls, ohne Antwort
  await touch('touchStart', y);
  await touch('touchEnd', y);
  await touch('touchStart', y);
  await touch('touchEnd', y);
  const z3 = (await settle(page)).z;
  expect(z3).toBeGreaterThan(z2 + 0.4);
  await expect(page.getByTestId('undo-now')).toHaveCount(0);
  await expect(page.getByTestId('quiz-feedback')).toHaveCount(0);
  // Einstellung umkehren: nach oben ziehen verkleinert
  await page.goto('/#/einstellungen');
  await page.getByTestId('zoom-drag-up').uncheck();
  await page.goto('/#/quiz'); // laufendes Quiz wird fortgesetzt
  await waitMap(page);
  const w0 = (await settle(page)).z;
  await tapDrag(-120);
  expect((await settle(page)).z).toBeLessThan(w0 - 0.4);
  // einfacher Tipp ist eine Antwort
  await touch('touchStart', y);
  await touch('touchEnd', y);
  await expect(page.getByTestId('undo-now').or(page.getByTestId('quiz-feedback'))).toBeVisible();
});

test('Straße des Tages: stabil für den Tag', async ({ page }) => {
  await page.goto('/');
  const card = page.getByTestId('street-of-day');
  await expect(card).toBeVisible();
  const name = await card.locator('.sod-name').textContent();
  await expect(card).toContainText('lang');
  await page.reload();
  await expect(page.getByTestId('street-of-day').locator('.sod-name')).toHaveText(name!);
  await page.getByTestId('sod-show').click();
  await expect(card.locator('.maplibregl-canvas')).toBeVisible();
});

test('Kreuzung benennen: falscher Name wird ehrlich eingeordnet, „Weiß nicht“ differenziert', async ({ page }) => {
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Kreuzung im Luftbild benennen']);
  await page.getByTestId('net-start').click();
  await page.getByTestId('name-input-0').fill('Gibtsnichtweg');
  await page.getByTestId('name-submit').click();
  await expect(page.getByTestId('wrong-input').first()).toContainText('Gibtsnichtweg');
  await page.getByTestId('net-next').click();
  await page.getByTestId('dont-know').click();
  await page.getByTestId('dk-abruf').click();
  await expect(page.getByTestId('net-feedback')).toContainText('Nicht abrufbar');
});

test('Startpunkt mit Startstraße: Route im Kopf ist vorausgefüllt', async ({ page }) => {
  await page.goto('/#/startpunkte');
  await page.getByTestId('sp-name').fill('Ausgangsort');
  await waitMap(page);
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId('sp-street-select')).toBeVisible();
  await page.getByTestId('sp-save').click();
  await expect(page.getByTestId('sp-street').first()).toContainText('(automatisch)');
  const street = (await page.getByTestId('sp-street').first().textContent())!.replace(/^Startstraße \(Route im Kopf\): /, '').replace(' (automatisch)', '').trim();
  await page.goto('/#/route');
  await page.getByRole('radio', { name: 'Im Kopf' }).click();
  await page.getByTestId('route-start-btn').click();
  await expect(page.getByTestId('seq-list').locator('li').first()).toContainText(street);
  await expect(page.getByTestId('start-street-hint')).toBeVisible();
});

test('Straßenfotos prüfen: Seite erreichbar', async ({ page }) => {
  await page.goto('/#/bilder');
  await expect(page.getByRole('heading', { name: 'Straßenfotos prüfen' })).toBeVisible();
  await expect(page.getByText('Noch keine Korrekturen.')).toBeVisible();
});

// ---------------------------------------------------------------- v0.5

async function answerQuiz(page: Page) {
  await page.goto('/#/quiz');
  await page.getByTestId('quiz-start').click();
  await waitMap(page);
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('quiz-feedback')).toBeVisible();
}

test('Automatische Sicherung: Gerät und verknüpfte Datei werden nach Antworten aktualisiert', async ({ page }) => {
  // Dateiauswahl nachbilden: liefert eine echte Datei im privaten Dateisystem
  await page.addInitScript(() => {
    (window as unknown as { showSaveFilePicker: () => Promise<FileSystemFileHandle> }).showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('externe-sicherung.json', { create: true });
  });
  await page.goto('/#/einstellungen');
  await page.getByTestId('backup-choose').click();
  await expect(page.getByTestId('backup-external')).toContainText('externe-sicherung.json');
  await answerQuiz(page);
  await page.goto('/#/einstellungen');
  // Sicherung läuft wenige Sekunden nach der letzten Änderung
  await expect(page.getByTestId('backup-internal')).toContainText('· 1 Antwort', { timeout: 20000 });
  await expect(page.getByTestId('backup-external')).toContainText('gesichert', { timeout: 20000 });
  const ext = await page.evaluate(async () => JSON.parse(await (await (await (await navigator.storage.getDirectory()).getFileHandle('externe-sicherung.json')).getFile()).text()));
  expect(ext.format).toBe('bi-sim-backup');
  expect(ext.counts.attempts).toBe(1);
  expect(ext.checksum).toMatch(/^[0-9a-f]{64}$/);
  // Startseite zeigt den Status
  await page.goto('/');
  await expect(page.getByTestId('backup-status')).toContainText('externe-sicherung.json');
});

test('Vorhandene Sicherungsdatei wird beim Verknüpfen nicht überschrieben, sondern übernommen', async ({ page }) => {
  const demo = fs.readFileSync('tests/fixtures/demo-backup.json', 'utf8');
  await page.addInitScript((content: string) => {
    (window as unknown as { showSaveFilePicker: () => Promise<FileSystemFileHandle> }).showSaveFilePicker = async () => {
      const h = await (await navigator.storage.getDirectory()).getFileHandle('alte-sicherung.json', { create: true });
      if (!(await (await h.getFile()).text())) {
        const w = await h.createWritable();
        await w.write(content);
        await w.close();
      }
      return h;
    };
  }, demo);
  await page.goto('/#/einstellungen');
  await page.getByTestId('backup-choose').click();
  await expect(page.getByTestId('backup-hold')).toContainText('alte-sicherung.json');
  const size = () => page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('alte-sicherung.json')).getFile()).size);
  expect(await size()).toBe(Buffer.byteLength(demo));
  await page.getByTestId('backup-hold-restore').click();
  await page.getByTestId('src-external').click();
  await expect(page.getByTestId('restore-compare')).toBeVisible();
  await Promise.all([page.waitForEvent('load'), page.getByTestId('restore-apply').click()]);
  await page.goto('/#/einstellungen');
  await expect(page.getByTestId('backup-hold')).toHaveCount(0);
  await expect(page.getByTestId('backup-external')).toContainText('gesichert', { timeout: 20000 });
});

test('Wiederherstellung: Rückfallkopie nach „Alles löschen“, Warnung vor Verlust, Zusammenführen', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  await answerQuiz(page);
  await page.goto('/#/einstellungen');
  await expect(page.getByTestId('backup-internal')).toContainText('· 1 Antwort', { timeout: 20000 });
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Alles löschen' }).click()]);
  await answerQuiz(page); // neuer Stand: 1 Antwort, die nicht in der Rückfallkopie ist
  await page.goto('/#/einstellungen');
  await page.getByTestId('backup-restore').click();
  await page.getByTestId('src-before').click();
  await expect(page.getByTestId('restore-compare')).toBeVisible();
  await page.getByTestId('mode-replace').check();
  await expect(page.getByTestId('restore-loss')).toContainText('1 Antwort des aktuellen Stands ist nicht');
  await expect(page.getByTestId('restore-apply')).toBeDisabled();
  await page.getByLabel(/Zusammenführen/).check();
  await Promise.all([page.waitForEvent('load'), page.getByTestId('restore-apply').click()]);
  await page.goto('/#/einstellungen');
  await expect(page.getByTestId('backup-internal')).toContainText('2 Antworten', { timeout: 20000 });
});

test('Layout: Antworten liegen neben bzw. unter der Karte, nie darüber – auch im Vollbild', async ({ page, isMobile }) => {
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Welche Straße kreuzt?']);
  await page.getByTestId('net-start').click();
  await waitMap(page);
  const map = (await page.getByTestId('map').first().boundingBox())!;
  const choices = (await page.locator('.choices').first().boundingBox())!;
  if (isMobile) expect(choices.y).toBeGreaterThanOrEqual(map.y + map.height - 1);
  else expect(choices.x).toBeGreaterThanOrEqual(map.x + map.width - 1);
  expect(map.height).toBeGreaterThan(200);
  // Vollbild: Antworten bleiben im selben Layout erreichbar
  await page.getByTestId('map-maximize').click();
  await expect(page.locator('.choices').first()).toBeInViewport();
  await page.locator('.choices .choice').first().click();
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('net-feedback')).toBeInViewport();
  await page.getByTestId('map-maximize').click();
  const fb = (await page.getByTestId('net-feedback').boundingBox())!;
  const map2 = (await page.getByTestId('map').first().boundingBox())!;
  if (isMobile) expect(fb.y).toBeGreaterThanOrEqual(map2.y + map2.height - 1);
  else expect(fb.x).toBeGreaterThanOrEqual(map2.x + map2.width - 1);
});

test('Startseite: Lernprognose ehrlich ohne Daten; Trainingsgebiet gilt überall', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('forecast')).toContainText('Noch keine Prognose');
  await page.getByTestId('area-select').first().selectOption('d:Gadderbaum');
  await expect(page.getByTestId('forecast')).toContainText('Gadderbaum');
  await page.goto('/#/trainieren');
  await expect(page.getByTestId('hub-area')).toContainText('Gadderbaum');
  await page.goto('/#/quiz');
  await expect(page.getByTestId('area-select')).toHaveValue('d:Gadderbaum');
});

// ---------------------------------------------------------------- v0.6

/** Anzahl gespeicherter Lernereignisse (direkt aus IndexedDB) */
async function attemptCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((res, rej) => {
        const r = indexedDB.open('bi-sim');
        r.onsuccess = () => {
          const q = r.result.transaction('attempts').objectStore('attempts').count();
          q.onsuccess = () => {
            res(q.result);
            r.result.close();
          };
          q.onerror = () => rej(q.error);
        };
        r.onerror = () => rej(r.error);
      }),
  );
}
async function navTo(page: Page, isMobile: boolean, label: string) {
  if (isMobile) await page.locator('.bottom-nav').getByRole('link', { name: label, exact: true }).click();
  else await page.locator('.sidebar').getByRole('link', { name: label, exact: true }).click();
}

test('Tagestraining: versehentliche Navigation und Neuladen verlieren nichts, keine doppelten Antworten', async ({ page, isMobile }) => {
  await page.goto('/#/training');
  await page.getByTestId('plan-start').click();
  await expect(page.getByText(/Schritt 1\/\d/)).toBeVisible();
  const street = await page.getByTestId('quiz-street').textContent();
  await waitMap(page);
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('quiz-feedback')).toBeVisible();
  await expect.poll(() => attemptCount(page)).toBe(1);

  // versehentlich auf „Karte“ getippt → zurück über „Training“: alles unverändert
  await navTo(page, isMobile, 'Karte');
  await expect(page.getByRole('heading', { name: 'Ortskenntnis', exact: true })).toBeVisible();
  await expect(page.getByTestId('nav-daily-badge').first()).toBeAttached();
  await navTo(page, isMobile, 'Training');
  await expect(page.getByTestId('hub-training')).toContainText('fortsetzen');
  await page.getByTestId('hub-training').click();
  await expect(page.getByText(/Schritt 1\/\d/)).toBeVisible();
  await expect(page.getByTestId('quiz-feedback')).toBeVisible();
  await expect(page.getByTestId('quiz-street')).toHaveText(street!);

  // Neuladen (z. B. Tab geschlossen): Wiederaufnahme an derselben Stelle, ohne neue Wertung
  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.getByTestId('daily-notice')).toContainText('Fortgesetzt');
  await expect(page.getByText(/Schritt 1\/\d/)).toBeVisible();
  await expect(page.getByTestId('quiz-street')).toHaveText(street!);
  await expect(page.getByTestId('quiz-feedback')).toBeVisible();
  expect(await attemptCount(page)).toBe(1);
  await page.getByTestId('quiz-next').click();
  await expect(page.getByTestId('quiz-street')).not.toHaveText(street!);
  await page.waitForTimeout(800);
  await page.reload();
  // zweite Frage, noch unbeantwortet
  await expect(page.getByTestId('sub-dot-1')).toHaveAttribute('aria-current', 'step');
  expect(await attemptCount(page)).toBe(1);

  // Startseite bietet „Fortsetzen“ an
  await page.goto('/');
  await expect(page.getByTestId('start-daily')).toHaveText('Fortsetzen');
  await expect(page.getByTestId('daily-state')).toContainText('Schritt 1');
});

test('Tagestraining: abgeschlossen wird nicht erneut gestartet; Beenden möglich', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  await page.goto('/#/training');
  await page.getByTestId('plan-start').click();
  await page.getByTestId('daily-stop').click();
  await expect(page.getByTestId('daily-summary')).toBeVisible();
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.getByTestId('daily-summary')).toBeVisible();
  await expect(page.getByText('bereits abgeschlossen')).toBeVisible();
  await page.getByTestId('daily-again').click();
  await expect(page.getByTestId('plan-goal')).toBeVisible();
  await page.goto('/');
  await expect(page.getByTestId('start-daily')).toHaveText('Starten');
});

test('Tagestraining: noch nicht gewertete Antworten (Auswertung am Ende) überstehen das Neuladen', async ({ page }) => {
  await page.goto('/#/einstellungen');
  await page.getByRole('radio', { name: 'Am Ende (änderbar)' }).click();
  await page.goto('/#/training');
  await page.getByTestId('plan-start').click();
  await waitMap(page);
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.getByTestId('undo-now').click();
  await page.getByTestId('series-next').click();
  await page.waitForTimeout(600); // Karte schwenkt zur nächsten Frage
  await page.mouse.click(b.x + b.width * 0.45, b.y + b.height / 2);
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('sub-dot-1')).toHaveAttribute('aria-label', /beantwortet/);
  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.getByTestId('daily-notice')).toContainText('Fortgesetzt');
  await expect(page.getByTestId('sub-dot-0')).toHaveAttribute('aria-label', /beantwortet/);
  await expect(page.getByTestId('sub-dot-1')).toHaveAttribute('aria-label', /beantwortet/);
  await expect(page.getByTestId('sub-dot-1')).toHaveAttribute('aria-current', 'step');
  expect(await attemptCount(page)).toBe(0); // noch nichts gewertet – und nichts verloren
});

test('Luftbild und Straßennetz gleichzeitig sichtbar (abschaltbar)', async ({ page }) => {
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Welche Straßen treffen sich hier?']);
  await page.getByTestId('net-start').click();
  await waitMap(page);
  await expect(page.getByTestId('map')).toHaveAttribute('data-imagery', '1');
  const state = () =>
    page.evaluate(() => {
      const m = (document.querySelector('[data-testid=map]') as HTMLElement & { __bisimMap?: { getLayoutProperty: (l: string, p: string) => string; getLayer: (l: string) => unknown; queryRenderedFeatures: (o: object) => unknown[] } }).__bisimMap!;
      return { dop: m.getLayoutProperty('nrw-dop', 'visibility'), roads: m.getLayer('bisim-roads-img') ? m.getLayoutProperty('bisim-roads-img', 'visibility') : 'fehlt', rendered: m.queryRenderedFeatures({ layers: ['bisim-roads-img', 'bisim-roads-img-major'] }).length };
    });
  await expect.poll(async () => (await state()).rendered, { timeout: 15000 }).toBeGreaterThan(0);
  expect(await state()).toMatchObject({ dop: 'visible', roads: 'visible' });
  // laufende Runde bewusst beenden (sonst würde sie beim Zurückkehren fortgesetzt)
  page.on('dialog', (d) => d.accept());
  await page.getByTestId('run-end').click();
  // abschaltbar in den Einstellungen
  await page.goto('/#/einstellungen');
  await page.getByTestId('imagery-roads').uncheck();
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Welche Straßen treffen sich hier?']);
  await page.getByTestId('net-start').click();
  await waitMap(page);
  await expect.poll(async () => (await state()).roads).not.toBe('visible'); // ausgeblendet oder gar nicht erst angelegt
  expect((await state()).dop).toBe('visible');
});

test('Nachbarstraßen: Bereich automatisch oder per Karte, Lage unterscheiden, markierte Straße erkennen', async ({ page }) => {
  await page.goto('/#/trainieren');
  await page.getByTestId('hub-nachbarstrassen').click();
  await expect(page.getByTestId('nb-facts')).toContainText('Straßen', { timeout: 20000 });
  const first = await page.getByTestId('nb-facts').textContent();
  await page.getByRole('radio', { name: 'Direkt nebeneinander' }).click();
  await expect(page.getByTestId('nb-facts')).toBeVisible({ timeout: 20000 });
  // Ort auf der Karte wählen
  await page.getByTestId('nb-pick').click();
  const m = (await page.getByTestId('map').first().boundingBox())!;
  await page.mouse.click(m.x + m.width / 2, m.y + m.height / 2);
  // der Tipp gilt nach der kurzen Doppeltipp-Wartezeit – danach ist die Auswahl beendet und der Bereich neu gesucht
  await expect(page.getByTestId('nb-pick')).toHaveText('Auf der Karte wählen');
  await expect(page.getByTestId('nb-facts').or(page.getByTestId('nb-none'))).toBeVisible({ timeout: 20000 });
  await page.getByRole('radio', { name: 'Im selben Viertel' }).click();
  await expect(page.getByTestId('nb-facts')).toBeVisible({ timeout: 20000 });
  expect(first).toBeTruthy();
  await page.getByTestId('nb-start').click();
  await expect(page.getByTestId('quiz-street')).toBeVisible();
  await page.getByRole('button', { name: 'Überspringen' }).click();
  await expect(page.getByText('Welche Straße ist hier markiert?')).toBeVisible();
  await expect(page.locator('.choices .choice')).toHaveCount(4);
  await page.locator('.choices .choice').first().click();
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('net-feedback')).toBeVisible();
});

// ---------------------------------------------------------------- v0.7: Zuverlässigkeit

test('Kreuzungstraining: Start, Neuladen mitten in der Runde, Fortsetzen, Abschluss und erneuter Start', async ({ page }) => {
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Welche Straße kreuzt?']);
  await page.locator('label.field:has-text("Anzahl") select').selectOption('5');
  await page.getByTestId('net-start').click();
  await expect(page.getByTestId('net-question')).toBeVisible();
  // Antwort 1: Bedenkzeit ablaufen lassen (kein „Jetzt werten“) – Rückmeldung muss kommen
  await page.locator('.choices .choice').first().click();
  await expect(page.getByTestId('net-feedback')).toBeVisible({ timeout: 8000 });
  await page.getByTestId('net-next').click();
  // versehentlich neu geladen – sofort danach
  await page.reload();
  await expect(page.getByTestId('run-notice')).toBeVisible();
  await expect(page.getByTestId('sub-dot-0')).toHaveAttribute('aria-label', /richtig|falsch|teilweise/);
  await expect(page.getByTestId('sub-dot-1')).toHaveAttribute('aria-current', 'step');
  await expect.poll(() => attemptCount(page)).toBe(1);
  for (let k = 1; k < 5; k++) {
    await page.locator('.choices .choice').first().click();
    await page.getByTestId('undo-now').click();
    await expect(page.getByTestId('net-feedback')).toBeVisible();
    await page.getByTestId('net-next').click();
  }
  await expect(page.getByTestId('summary')).toBeVisible();
  await expect.poll(() => attemptCount(page)).toBe(5);
  // erneuter Start nach Abschluss
  await page.getByTestId('summary').getByRole('button', { name: 'Neue Runde' }).click();
  await expect(page.getByTestId('net-question')).toBeVisible();
  await expect(page.getByTestId('sub-dot-0')).toHaveAttribute('aria-current', 'step');
});

test('Antwort in der Bedenkzeit geht beim Verlassen nicht verloren', async ({ page }) => {
  await page.goto('/#/kreuzung');
  await onlyTypes(page, ['Welche Straße kreuzt?']);
  await page.getByTestId('net-start').click();
  await page.locator('.choices .choice').first().click();
  await expect(page.getByTestId('undo-bar')).toBeVisible();
  await page.goto('/#/'); // sofort weg – Bedenkzeit läuft noch
  await expect.poll(() => attemptCount(page)).toBe(1);
  await page.goto('/#/kreuzung');
  await expect(page.getByTestId('net-feedback')).toBeVisible();
});

test('Straßenquiz und Startseite: laufende Runde nach Neuladen fortsetzen', async ({ page }) => {
  await answerQuiz(page);
  await page.getByTestId('quiz-next').click();
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.getByTestId('run-notice')).toBeVisible();
  await expect(page.getByTestId('sub-dot-1')).toHaveAttribute('aria-current', 'step');
  await page.goto('/#/');
  await expect(page.getByTestId('running-runs')).toContainText('Straßenquiz');
  await page.getByTestId('run-resume-quiz').click();
  await expect(page.getByTestId('quiz-street')).toBeVisible();
  expect(await attemptCount(page)).toBe(1);
});

test('Nachbarstraßen: viele Aufgaben mit ablaufender Bedenkzeit, Neuladen, Abschluss, neuer Bereich', async ({ page }) => {
  await page.goto('/#/nachbarstrassen');
  await expect(page.getByTestId('nb-facts')).toBeVisible({ timeout: 20000 });
  await page.getByTestId('nb-start').click();
  // Schritt 1: Lage – Antwort per Karte, Bedenkzeit läuft ab
  await expect(page.getByTestId('quiz-street')).toBeVisible();
  await waitMap(page);
  await page.waitForTimeout(1200); // Karte zoomt in den kleinen Bereich
  const m = await mapBox(page);
  await page.mouse.click(m.x + m.width / 2, m.y + m.height / 2);
  await expect(page.getByTestId('quiz-feedback')).toBeVisible({ timeout: 10000 });
  await page.reload(); // sofort – ungünstigster Fall
  await expect(page.getByTestId('daily-notice')).toContainText('Fortgesetzt');
  await expect(page.getByTestId('quiz-feedback')).toBeVisible();
  await page.getByRole('button', { name: 'Überspringen' }).click();
  // Schritt 2: markierte Straße – jede Antwort nach Ablauf der Bedenkzeit gewertet
  let n = 0;
  for (;;) {
    await expect(page.getByTestId('net-question')).toBeVisible();
    await page.locator('.choices .choice').nth(n % 3).click();
    await expect(page.getByTestId('net-feedback')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.choices .choice')).toHaveCount(0);
    n++;
    const next = page.getByTestId('net-next');
    const last = /Auswertung/.test((await next.textContent()) ?? '');
    await next.click();
    if (last) break;
  }
  expect(n).toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId('daily-summary')).toBeVisible();
  await expect.poll(() => attemptCount(page)).toBe(n + 1);
  await page.getByTestId('daily-again').click();
  await expect(page.getByTestId('nb-facts')).toBeVisible({ timeout: 20000 });
  await page.getByTestId('nb-start').click();
  await expect(page.getByTestId('quiz-street')).toBeVisible();
});

test.describe('automatisch weiter', () => {
  test.use({ autoNext: 4 });
  test('Nachbarstraßen: nach der Rückmeldung startet die nächste Aufgabe von selbst; Berühren hält an', async ({ page }) => {
    await page.goto('/#/nachbarstrassen');
    await expect(page.getByTestId('nb-facts')).toBeVisible({ timeout: 20000 });
    await page.getByTestId('nb-start').click();
    await page.getByRole('button', { name: 'Überspringen' }).click();
    // Schritt 2: markierte Straße erkennen
    await expect(page.getByTestId('net-question')).toBeVisible();
    const q1 = await page.getByTestId('daily-step').textContent();
    await page.locator('.choices .choice').first().click();
    await expect(page.getByTestId('net-feedback')).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId('net-next')).toHaveAttribute('data-auto', /^[0-9]$/);
    // ohne Zutun: nächste Aufgabe (genau eine weiter, keine doppelte Wertung)
    await expect(page.getByTestId('net-feedback')).toHaveCount(0, { timeout: 9000 });
    await expect(page.locator('.sub-dot.current')).toHaveText('2');
    await expect(page.getByTestId('daily-step')).toHaveText(q1!);
    await expect.poll(() => attemptCount(page)).toBe(1);
    // zweite Antwort, dann Karte berühren: Countdown hält an
    await page.locator('.choices .choice').nth(1).click();
    await expect(page.getByTestId('net-feedback')).toBeVisible({ timeout: 8000 });
    const m = await mapBox(page);
    await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2);
    await page.mouse.down();
    await page.mouse.move(m.x + m.width / 2 + 40, m.y + m.height / 2 + 20, { steps: 4 });
    await page.mouse.up();
    await expect(page.getByTestId('net-next')).toHaveAttribute('data-auto', 'paused');
    await page.waitForTimeout(5000);
    await expect(page.getByTestId('net-feedback')).toBeVisible();
    await expect(page.locator('.sub-dot.current')).toHaveText('2');
    await page.getByTestId('net-next').click();
    await expect(page.locator('.sub-dot.current')).toHaveText('3');
    await expect.poll(() => attemptCount(page)).toBe(2);
  });
});

test('Alte Sicherungskopie (Format 1) verknüpfen: wird übernommen und danach automatisch aktualisiert', async ({ page }) => {
  const demo = fs.readFileSync('tests/fixtures/demo-backup.json', 'utf8');
  await page.addInitScript((content: string) => {
    (window as unknown as { showOpenFilePicker: () => Promise<FileSystemFileHandle[]> }).showOpenFilePicker = async () => {
      const h = await (await navigator.storage.getDirectory()).getFileHandle('alte-kopie.json', { create: true });
      if (!(await (await h.getFile()).text())) {
        const w = await h.createWritable();
        await w.write(content);
        await w.close();
      }
      return [h];
    };
  }, demo);
  await answerQuiz(page); // eigener, neuerer Stand: 1 Antwort
  await page.goto('/#/einstellungen');
  await page.getByTestId('backup-link-existing').click();
  await expect(page.getByText(/alte-kopie\.json“ ist verknüpft/)).toBeVisible({ timeout: 20000 });
  await expect(page.getByText(/Antworten aus der Datei wurden übernommen/)).toBeVisible();
  await expect(page.getByTestId('backup-external')).toContainText('gesichert', { timeout: 20000 });
  const file = await page.evaluate(async () => JSON.parse(await (await (await (await navigator.storage.getDirectory()).getFileHandle('alte-kopie.json')).getFile()).text()));
  expect(file.version).toBe(2);
  const db = await attemptCount(page);
  expect(file.counts.attempts).toBe(db);
  expect(db).toBeGreaterThan(900); // alte Antworten + die neue
  await page.getByTestId('backup-restore').click();
  await expect(page.getByTestId('src-before-link')).toBeVisible();
});

test('Lernstand auf dem Gerät verloren: Gerätesicherung mit einem Tipp zurückholen', async ({ page }) => {
  await answerQuiz(page);
  await page.goto('/#/einstellungen');
  await expect(page.getByTestId('backup-internal')).toContainText('· 1 Antwort', { timeout: 20000 });
  // Datenbank leeren (z. B. Browserdaten teilweise verloren), Gerätesicherung bleibt
  await page.evaluate(
    () =>
      new Promise<void>((res, rej) => {
        const r = indexedDB.open('bi-sim');
        r.onsuccess = () => {
          const tx = r.result.transaction(['items', 'attempts', 'sessions'], 'readwrite');
          for (const s of ['items', 'attempts', 'sessions']) tx.objectStore(s).clear();
          tx.oncomplete = () => {
            r.result.close();
            res();
          };
          tx.onerror = () => rej(tx.error);
        };
      }),
  );
  await page.goto('/#/');
  await page.reload();
  await expect(page.getByTestId('recovery-hint')).toContainText('automatische Sicherung');
  await Promise.all([page.waitForEvent('load'), page.getByTestId('recovery-device').click()]);
  await expect.poll(() => attemptCount(page)).toBe(1);
});

test('Durchlauf durch alle Bereiche: keine protokollierten Fehler', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await answerQuiz(page);
  await page.goto('/#/kreuzung');
  await page.getByTestId('net-start').click();
  await expect(page.getByTestId('net-question')).toBeVisible();
  await page.goto('/#/training');
  await page.getByTestId('plan-start').click();
  await page.getByRole('button', { name: 'Überspringen' }).click();
  await page.goto('/#/nachbarstrassen');
  await expect(page.getByTestId('nb-facts')).toBeVisible({ timeout: 20000 });
  await page.goto('/#/simulation');
  await noPhotos(page);
  await page.getByTestId('stage-1').click();
  await expect(page.getByTestId('run-end')).toBeVisible();
  await page.goto('/#/route');
  await page.goto('/#/uebersicht');
  await page.goto('/#/fortschritt');
  await page.goto('/#/');
  await expect(page.getByTestId('running-runs')).toBeVisible();
  await page.goto('/#/hilfe');
  await expect(page.getByTestId('error-log-empty')).toBeVisible();
  await expect(page.getByTestId('error-toast')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test('Wieder öffnen: unterbrochenes Training wird direkt fortgesetzt; beschädigter Zwischenstand wird verworfen', async ({ page, context }) => {
  await page.goto('/#/quiz');
  await page.getByTestId('quiz-start').click();
  await waitMap(page);
  const street = await page.getByTestId('quiz-street').textContent();
  const b = await mapBox(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('quiz-feedback')).toBeVisible();
  // App neu öffnen (neuer Tab = neuer Start) auf der Startseite
  const p2 = await context.newPage();
  await p2.goto('/');
  await expect(p2).toHaveURL(/#\/quiz$/, { timeout: 15000 });
  await expect(p2.getByTestId('run-notice')).toBeVisible();
  await expect(p2.getByTestId('quiz-street')).toHaveText(street!);
  await expect(p2.getByTestId('quiz-feedback')).toBeVisible();
  // Neuladen im selben Tab bleibt auf der gewählten Seite (keine erneute Umleitung)
  await p2.goto('/#/einstellungen');
  await p2.reload();
  await expect(p2.getByRole('heading', { name: 'Einstellungen' })).toBeVisible();
  // beschädigter Zwischenstand (z. B. abgebrochenes Schreiben): verworfen, Seite startet sauber, Fehler protokolliert
  await p2.evaluate(() => localStorage.setItem('bisim-run:quiz', JSON.stringify({ v: 1, id: 'kaputt', updatedAt: Date.now() + 60000, status: 'laufend' })));
  await p2.evaluate(
    () =>
      new Promise<void>((res) => {
        const r = indexedDB.open('bi-sim');
        r.onsuccess = () => {
          const tx = r.result.transaction('kv', 'readwrite');
          tx.objectStore('kv').put({ v: 1, id: 'kaputt2', status: 'laufend', steps: 'x' }, 'run:quiz');
          tx.oncomplete = () => {
            r.result.close();
            res();
          };
        };
      }),
  );
  const p3 = await context.newPage();
  await p3.goto('/');
  await p3.waitForTimeout(1500);
  await expect(p3).toHaveURL(/#\/$|\/$/);
  await p3.goto('/#/quiz');
  await expect(p3.getByTestId('quiz-start')).toBeVisible({ timeout: 15000 });
  const log = await p3.evaluate(() => localStorage.getItem('bisim-run:quiz'));
  expect(log).toBeNull();
});

test('Startseite: „Sicherungsdatei verknüpfen“ nur ohne gültige Datei – verschwindet nach dem Verknüpfen, kommt bei gelöschter Datei zurück', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { showSaveFilePicker: () => Promise<FileSystemFileHandle> }).showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('cta-sicherung.json', { create: true });
  });
  await page.goto('/');
  // ohne Lernstand kein Hinweis
  await expect(page.getByTestId('stats')).toBeVisible();
  await expect(page.getByTestId('backup-cta')).toHaveCount(0);
  await answerQuiz(page);
  await page.goto('/');
  await expect(page.getByTestId('backup-cta')).toBeVisible();
  await page.getByTestId('cta-choose').click();
  await expect(page.getByTestId('backup-cta')).toHaveCount(0);
  await expect(page.getByTestId('backup-status')).toContainText('cta-sicherung.json', { timeout: 20000 });
  // Datei extern gelöscht → Hinweis kommt zurück (Startseite prüft beim Anzeigen)
  await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('cta-sicherung.json'));
  await page.goto('/#/einstellungen');
  await page.goto('/');
  await expect(page.getByTestId('backup-cta')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('backup-cta')).toContainText('nicht mehr erreichbar');
  // ungültiger Inhalt: nie überschreiben, Hinweis bleibt
  await page.evaluate(async () => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('cta-sicherung.json', { create: true });
    const w = await h.createWritable();
    await w.write('kein json');
    await w.close();
  });
  await page.goto('/#/einstellungen');
  await page.goto('/');
  await expect(page.getByTestId('backup-cta')).toContainText('keine gültige Sicherung', { timeout: 10000 });
  await page.goto('/#/einstellungen');
  await page.getByTestId('backup-now').click();
  await page.waitForTimeout(1500);
  const content = await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('cta-sicherung.json')).getFile()).text());
  expect(content).toBe('kein json');
  // neu verknüpfen (dieselbe Stelle, neue Datei) → Hinweis verschwindet
  await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('cta-sicherung.json'));
  await page.goto('/');
  await page.getByTestId('cta-choose').click();
  await expect(page.getByTestId('backup-cta')).toHaveCount(0, { timeout: 10000 });
});

test('Tipp lange drücken: Straße als unbekannt markiert, kommt später wieder; kurzer Tipp bleibt Tipp; Statistik trennt', async ({ page }) => {
  await page.goto('/#/quiz');
  await page.getByTestId('quiz-start').click();
  await waitMap(page);
  const first = (await page.getByTestId('quiz-street').textContent())!;
  await expect(page.locator('.task-meta .pill').first()).toHaveText('1 / 10');
  // kurzer Tipp: normaler Tipp, keine Markierung
  await page.getByTestId('tip-btn').click();
  await expect(page.getByTestId('tip-list')).toBeVisible();
  await expect(page.getByTestId('quiz-feedback')).toHaveCount(0);
  // lang drücken (ca. 1 s): als unbekannt markiert, Lösung sichtbar, kein zusätzlicher Tipp
  await page.getByTestId('tip-btn').hover();
  await page.mouse.down();
  await page.waitForTimeout(1300);
  await page.mouse.up();
  await expect(page.getByTestId('quiz-feedback')).toContainText('Als unbekannt markiert');
  await expect(page.getByTestId('marked-unknown')).toContainText('noch einmal');
  await expect(page.locator('.task-meta .pill').first()).toHaveText('1 / 11');
  // drei andere Aufgaben, dann die Wiederholung
  for (let k = 0; k < 4; k++) {
    await page.getByTestId('quiz-next').click();
    await expect(page.getByTestId('quiz-street')).toBeVisible();
    if (k < 3) {
      expect(await page.getByTestId('quiz-street').textContent()).not.toBe(first);
      const b = await mapBox(page);
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await page.getByTestId('undo-now').click();
      await expect(page.getByTestId('quiz-feedback')).toBeVisible();
    }
  }
  await expect(page.getByTestId('quiz-street')).toHaveText(first);
  await expect(page.getByTestId('retry-pill')).toBeVisible();
  // Statistik: unbekannt markiert getrennt von falsch
  await page.goto('/#/fortschritt');
  await expect(page.getByTestId('unknown-quiz')).toContainText('1 markiert', { timeout: 15000 });
});

test('Navigationssimulation: abbiegen, Sonstiges (geradeaus bis, Kreuzungen, Tipps), Rückgängig, Neuladen, Ziel erreichen, Statistik', async ({ page }) => {
  test.setTimeout(150000);
  await page.emulateMedia({ reducedMotion: 'reduce' }); // keine Animation: schneller, gleiche Logik
  await page.goto('/#/simulation');
  await page.getByTestId('nav-card').getByRole('radio', { name: /Nah/ }).click();
  await page.getByTestId('nav-start').click();
  await expect(page.getByTestId('navsim')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[data-testid^=nav-opt-], [data-testid=nav-deadend-turn]').first()).toBeVisible({ timeout: 20000 });
  const target = (await page.getByTestId('nav-target').textContent())!.trim();
  expect(target.length).toBeGreaterThan(2);
  const stats = page.getByTestId('nav-stats');

  // Luftbild auch hier (Standard laut Einstellung „Luftbild bevorzugen“), umschaltbar
  await expect(page.getByTestId('map')).toHaveAttribute('data-imagery', '1');
  await page.getByTestId('navsim').getByTestId('imagery-toggle').click();
  await expect(page.getByTestId('map')).toHaveAttribute('data-imagery', '0');
  await page.getByTestId('navsim').getByTestId('imagery-toggle').click();
  await expect(page.getByTestId('map')).toHaveAttribute('data-imagery', '1');
  // Wenden steht immer direkt zur Wahl (nicht nur in der Sackgasse)
  await expect(page.locator('[data-testid=nav-turn], [data-testid=nav-deadend-turn]').first()).toBeVisible();

  // Unbekannte Straße bei „Geradeaus bis …“: klare Meldung, keine Bewegung, keine Entscheidung
  await page.getByTestId('nav-other').click();
  await page.getByTestId('nav-until').fill('Gibtsnichtstraße');
  await page.getByTestId('nav-until-go').click();
  await expect(page.getByTestId('nav-menu-err')).toContainText('keine bekannte Straße');
  await expect(stats).toContainText('0 Entsch.');

  // Tipp „Richtung zum Ziel“ zählt als Hilfe
  await page.getByTestId('nav-tip-dir').click();
  await expect(page.getByTestId('nav-fb')).toContainText('Luftlinie');
  await expect(stats).toContainText('Hilfen 1');

  // eine Entscheidung treffen und rückgängig machen: Zähler stimmen
  const opt = page.locator('[data-testid^=nav-opt-]').first();
  if (await opt.isVisible()) {
    await opt.click();
    await expect(stats).toContainText('1 Entsch.');
    await page.getByTestId('nav-undo').click();
    await expect(stats).toContainText('0 Entsch.');
    await expect(stats).toContainText('↶ 1');
  }

  // Neuladen: gleiche Aufgabe, gleicher Stand
  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.getByTestId('navsim')).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('nav-target')).toHaveText(target);
  await expect(stats).toContainText('Hilfen 1');
  await expect(stats).toContainText('↶ 1');

  // zum Ziel: mit „beste Abzweigung“ (Hilfe) bzw. einziger erlaubter Möglichkeit / Wenden
  for (let i = 0; i < 80; i++) {
    if (await page.getByTestId('nav-result').isVisible()) break;
    const turn = page.getByTestId('nav-deadend-turn');
    const opts = page.locator('[data-testid^=nav-opt-]');
    const legal = page.locator('[data-testid^=nav-opt-][data-rule=""]');
    await expect(opts.or(turn).first()).toBeEnabled();
    if (await turn.isVisible()) {
      await turn.click();
      continue;
    }
    if ((await legal.count()) === 1) {
      await legal.first().click();
      continue;
    }
    if ((await legal.count()) === 0) {
      await page.getByTestId('nav-turn').click();
      continue;
    }
    if (!(await page.getByTestId('nav-menu').isVisible())) await page.getByTestId('nav-other').click();
    await page.getByTestId('nav-tip-best').click();
    await page.locator('.nav-opt.best').click();
  }
  const res = page.getByTestId('nav-result');
  await expect(res).toBeVisible();
  await expect(res).toContainText(`Ziel erreicht: ${target}`);
  await expect(page.getByTestId('nav-decisions')).toContainText('0 falsch');
  await expect(page.getByTestId('nav-undos')).toContainText('1×');
  await page.getByTestId('nav-finish').click();
  await expect(page.getByTestId('sim-summary')).toContainText('Ziel erreicht');
  await expect(page.getByTestId('nav-totals')).toContainText('1 von 1 Zielen erreicht');
});
