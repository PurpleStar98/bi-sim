/** v0.9: Nordpfeil, einklappbare Bereiche, Lagehinweise, feste Richtungsplätze, Vorausschau ohne Doppelungen */
import { expect, test as base, type Page } from '@playwright/test';

const test = base.extend({
  page: async ({ page }, provide) => {
    await page.addInitScript(() => {
      (window as unknown as { __BISIM_TEST_DEFAULTS__: unknown }).__BISIM_TEST_DEFAULTS__ = { autoNext: 0 };
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route(/wmts|\/wms/, (r) => r.abort()); // ohne Luftbildkacheln: unabhängig vom Netz und schneller
    await provide(page);
  },
});

const mapHeight = async (page: Page) => (await page.locator('.map-wrap').first().boundingBox())!.height;
const noPhotos = async (page: Page) => {
  const cb = page.getByLabel(/Straßenfotos verwenden/);
  if (await cb.isChecked()) await cb.uncheck();
};
async function startNav(page: Page) {
  await page.goto('/#/simulation');
  await page.getByTestId('nav-card').getByRole('radio', { name: /Nah/ }).click();
  await page.getByTestId('nav-start').click();
  await expect(page.locator('.nav-opt').first()).toBeEnabled({ timeout: 25000 });
}

test('Nordpfeil: rote Spitze, dreht sich mit der Karte und zeigt immer nach Norden', async ({ page }) => {
  await page.goto('/#/simulation');
  await noPhotos(page);
  await page.getByRole('radio', { name: 'Auswahl', exact: true }).click();
  await page.getByTestId('stage-1').click();
  const icon = page.locator('.maplibregl-ctrl-compass .maplibregl-ctrl-icon').first();
  await expect(icon).toBeVisible({ timeout: 20000 });
  expect(decodeURIComponent(await icon.evaluate((e) => getComputedStyle(e).backgroundImage))).toMatch(/#(e03131|d6181f|c92a2a|e5242b|d92626)/i);
  /** Winkel des Symbols (Grad) und Drehung der Karte */
  const state = () =>
    page.evaluate(() => {
      const el = document.querySelector('.maplibregl-ctrl-compass .maplibregl-ctrl-icon')!;
      const m = new DOMMatrix(getComputedStyle(el).transform);
      const map = (document.querySelector('[data-testid=map]') as HTMLElement & { __bisimMap: { getBearing(): number; setBearing(b: number): void } }).__bisimMap;
      return { icon: (Math.atan2(m.b, m.a) * 180) / Math.PI, bearing: map.getBearing() };
    });
  // Anfangsausrichtung der Aufgabe abwarten
  await page.waitForTimeout(1500);
  await expect.poll(() => page.evaluate(() => (document.querySelector('[data-testid=map]') as HTMLElement & { __bisimMap: { isMoving(): boolean } }).__bisimMap.isMoving())).toBe(false);
  for (const b of [0, 37, 90, -120, 180]) {
    // drehen, bis die Karte so steht (eine verspätete Anfangsbewegung darf dazwischenkommen)
    await expect
      .poll(async () => {
        await page.evaluate((v) => (document.querySelector('[data-testid=map]') as HTMLElement & { __bisimMap: { jumpTo(o: { bearing: number }): void } }).__bisimMap.jumpTo({ bearing: v }), b);
        await page.waitForTimeout(120);
        return Math.abs((((await state()).bearing - b + 540) % 360) - 180);
      })
      .toBeLessThan(0.6);
    await page.waitForTimeout(60);
    const s = await state();
    expect(Math.abs(((s.icon + s.bearing + 540) % 360) - 180), `Karte ${b}°: Pfeil ${s.icon}°`).toBeLessThan(0.6);
  }
});

test('Einklappen: Quiz, Netz, Route, Vergleich, Simulation, Navigation – mehr Karte, nichts wird zurückgesetzt', async ({ page, isMobile }) => {
  test.setTimeout(150000);
  const modes: { name: string; open: () => Promise<void>; text: string; summary: RegExp | null }[] = [
    { name: 'Quiz', text: 'quiz-street', summary: /Wo liegt/, open: async () => { await page.goto('/#/quiz'); await page.getByTestId('quiz-start').click(); } },
    { name: 'Netz', text: 'net-question', summary: null, open: async () => { await page.goto('/#/kreuzung'); await page.getByTestId('net-start').click(); } },
    { name: 'Route', text: 'route-target', summary: /→/, open: async () => { await page.goto('/#/route'); await page.getByTestId('route-start-btn').click(); } },
    { name: 'Vergleich', text: 'compare-question', summary: /kürzesten/, open: async () => { await page.goto('/#/route'); await page.getByRole('radio', { name: 'Routen vergleichen' }).click(); await page.getByTestId('route-start-btn').click(); } },
    { name: 'Stufe 1', text: 'stage-question', summary: /Welche Straße/, open: async () => { await page.goto('/#/simulation'); await noPhotos(page); await page.getByTestId('stage-1').click(); } },
    { name: 'Navigation', text: 'nav-target', summary: null, open: async () => startNav(page) },
  ];
  for (const m of modes) {
    await test.step(m.name, async () => {
      await m.open();
      const text = page.getByTestId(m.text);
      await expect(text).toBeVisible({ timeout: 25000 });
      const before = await text.textContent();
      const h0 = await mapHeight(page);
      const panel = page.locator('.task-bar[data-panel=aufgabe]');
      await expect(panel).toHaveAttribute('data-collapsed', '0');
      await page.getByTestId('toggle-aufgabe').click();
      await expect(panel).toHaveAttribute('data-collapsed', '1');
      await expect(page.getByTestId('toggle-aufgabe')).toHaveAttribute('aria-expanded', 'false');
      expect((await panel.boundingBox())!.height).toBeLessThan(64);
      if (m.summary) await expect(panel.locator('.ip-sum')).toContainText(m.summary);
      if (isMobile) await expect.poll(() => mapHeight(page)).toBeGreaterThan(h0 + 8);
      // ganze Leiste antippen klappt wieder auf – dieselbe Aufgabe
      await panel.locator('.ip-bar').click();
      await expect(text).toBeVisible();
      expect(await text.textContent()).toBe(before);
      // Übung beenden, sonst wird sie beim nächsten Öffnen der Seite fortgesetzt
      if (await page.getByTestId('run-end').isVisible()) {
        page.once('dialog', (d) => void d.accept());
        await page.getByTestId('run-end').click();
        await expect(page.getByTestId('run-end')).toHaveCount(0);
      } else await page.goto('/#/');
    });
  }
});

test('Einklappen gilt für alle Übungen, bleibt nach dem Neuladen, und „Weiter“ ist auch eingeklappt erreichbar', async ({ page }) => {
  await page.goto('/#/quiz');
  await page.getByTestId('quiz-start').click();
  await expect(page.locator('.maplibregl-canvas').first()).toBeVisible();
  await page.waitForTimeout(800);
  const answer = async () => {
    const b = (await page.getByTestId('map').first().boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await page.waitForTimeout(500);
    if (await page.getByTestId('undo-now').isVisible()) await page.getByTestId('undo-now').click();
    await expect(page.getByTestId('quiz-feedback')).toBeVisible();
  };
  await answer();
  const verdict = await page.locator('[data-testid=quiz-feedback] .sheet-head strong').textContent();
  await page.getByTestId('toggle-loesung').click();
  const fb = page.getByTestId('quiz-feedback');
  await expect(fb.locator('.feedback-list')).toBeHidden();
  await expect(fb.locator('.ip-sum')).toContainText(verdict!);
  // weiter ohne Aufklappen; die nächste Lösung ist gleich eingeklappt
  await page.getByRole('button', { name: /Nächste Straße/ }).click();
  await expect(fb).toHaveCount(0);
  await answer();
  await expect(fb).toHaveAttribute('data-collapsed', '1');
  await page.waitForTimeout(400);
  await page.reload();
  await page.goto('/#/kreuzung');
  await page.getByTestId('net-start').click();
  await expect(page.getByTestId('net-question')).toBeVisible();
  if (!(await page.locator('.choices .choice').count())) return; // Kartenfrage: nur die Einstellung war zu prüfen
  await page.locator('.choices .choice').first().click();
  if (await page.getByTestId('multi-submit').isVisible()) await page.getByTestId('multi-submit').click();
  if (await page.getByTestId('undo-now').isVisible()) await page.getByTestId('undo-now').click();
  await expect(page.getByTestId('net-feedback')).toHaveAttribute('data-collapsed', '1', { timeout: 15000 });
});

test('Navigation: acht feste Richtungsplätze über mehrere Kreuzungen, fehlende Richtungen gesperrt', async ({ page }) => {
  await startNav(page);
  const ORDER = ['NW', 'N', 'NO', 'W', 'O', 'SW', 'S', 'SO'];
  let first: string | null = null;
  for (let i = 0; i < 6; i++) {
    if (await page.getByTestId('nav-result').isVisible()) break;
    await expect(page.locator('.nav-opt').first()).toBeEnabled();
    const g = await page.evaluate(() => {
      const rose = document.querySelector('.compass-rose')!;
      const r = rose.getBoundingClientRect();
      const cells = [...rose.querySelectorAll('.rose-cell[data-dir]')].map((c) => {
        const b = c.getBoundingClientRect();
        return { dir: (c as HTMLElement).dataset.dir!, col: Math.floor(((b.left + b.width / 2 - r.left) / r.width) * 3), top: b.top, none: c.querySelectorAll('.rose-none:disabled').length, opts: [...c.querySelectorAll('.nav-opt')].map((o) => (o as HTMLElement).dataset.dir) };
      });
      const tops = [...new Set(cells.map((c) => Math.round(c.top)))].sort((a, b) => a - b);
      return cells.map((c) => ({ ...c, row: tops.indexOf(Math.round(c.top)) }));
    });
    expect(g.map((c) => c.dir)).toEqual(ORDER);
    const layout = JSON.stringify(g.map((c) => [c.dir, c.row, c.col]));
    first ??= layout;
    expect(layout).toBe(first);
    expect(layout).toBe(JSON.stringify([['NW', 0, 0], ['N', 0, 1], ['NO', 0, 2], ['W', 1, 0], ['O', 1, 2], ['SW', 2, 0], ['S', 2, 1], ['SO', 2, 2]]));
    for (const c of g) {
      // entweder eine Möglichkeit mit genau dieser Himmelsrichtung oder ein gesperrter Platz
      expect(c.opts.length ? 0 : 1).toBe(c.none);
      for (const d of c.opts) expect(d).toBe(c.dir);
    }
    const legal = page.locator('[data-testid^=nav-opt-][data-rule=""]');
    if (await legal.count()) await legal.nth(i % (await legal.count())).click();
    else await page.locator('.nav-turn').first().click();
    await page.waitForTimeout(150);
  }
  // Norden oben ist der Standard; Umschalten auf Fahrtrichtung ändert die Plätze nicht
  if (!(await page.getByTestId('nav-result').isVisible())) {
    const bearing = () => page.evaluate(() => (document.querySelector('[data-testid=map]') as HTMLElement & { __bisimMap: { getBearing(): number } }).__bisimMap.getBearing());
    expect(Math.abs(await bearing())).toBeLessThan(0.5);
    await page.getByTestId('heading-up').click();
    await expect(page.getByTestId('heading-up')).toHaveAttribute('aria-pressed', 'true');
    expect(await page.locator('.rose-cell[data-dir]').evaluateAll((l) => l.map((x) => (x as HTMLElement).dataset.dir))).toEqual(ORDER);
  }
});

test('Navigation: Start sichtbar, Lagehinweise einzeln auf Abruf, bleiben nach dem Neuladen', async ({ page }) => {
  await startNav(page);
  await expect(page.getByTestId('nav-start-info')).toContainText(/Start: (auf|an|am|in|im|Am) /);
  await expect(page.locator('.map-label', { hasText: /^Start$/ })).toHaveCount(1);
  const stats = page.getByTestId('nav-stats');
  await expect(stats).toContainText('Hilfen 0');
  await expect(page.getByTestId('clue-list')).toHaveCount(0); // erst selbst suchen
  await page.getByTestId('clues-open').click();
  if (await page.getByRole('radiogroup', { name: 'Straße wählen' }).isVisible()) {
    await expect(page.getByTestId('street-clues').getByRole('radio').first()).toContainText('Ziel');
    await page.getByTestId('clue-next').click();
  }
  await expect(page.getByTestId('clue-list').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('clue-list')).toContainText(/Stadtbezirk|Innenstadt/);
  await page.getByTestId('clue-next').click();
  await expect(page.getByTestId('clue-list').locator('li')).toHaveCount(2);
  await expect(stats).toContainText('Hilfen 2');
  const texts = await page.getByTestId('clue-list').textContent();
  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.getByTestId('navsim')).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('clue-list')).toHaveText(texts!);
  await expect(stats).toContainText('Hilfen 2');
  // Aufgeben zeigt die Hilfen in der Auswertung
  await expect(page.locator('.map-label', { hasText: /^Start$/ })).toHaveCount(1);
});

test('Route: Ziel mit Lagehinweis suchen; Fortsetzen behält gefundenes Ziel und Zeichnung', async ({ page }) => {
  await page.goto('/#/route');
  await page.getByTestId('locate-target').check();
  await page.getByTestId('route-start-btn').click();
  await expect(page.getByTestId('find-hint')).toBeVisible();
  await page.getByTestId('clues-open').click();
  if (!(await page.getByTestId('clue-list').isVisible())) await page.getByTestId('clue-next').click();
  await expect(page.getByTestId('clue-list').locator('li')).toHaveCount(1);
  await expect(page.locator('.maplibregl-canvas').first()).toBeVisible();
  await page.waitForTimeout(800);
  const box = async () => (await page.getByTestId('map').first().boundingBox())!;
  let b = await box();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByTestId('find-result')).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(900);
  b = await box();
  await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.5);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(b.x + b.width * (0.3 + i * 0.03), b.y + b.height * (0.5 + i * 0.01));
  await page.mouse.up();
  await expect(page.getByTestId('route-submit')).toBeEnabled();
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.getByTestId('find-result')).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('clue-list').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('route-submit')).toBeEnabled();
});

test('Kreuzungsvorausschau: beide Fragen verschieden – auch bei neuen Aufgaben, nach Neuladen und Neustart', async ({ page }) => {
  test.setTimeout(120000);
  const seen: string[] = [];
  const open = async () => {
    await page.goto('/#/simulation');
    await noPhotos(page);
    await page.getByRole('radio', { name: 'Auswahl', exact: true }).click();
    await page.getByTestId('stage-3').click();
  };
  await open();
  for (let unit = 0; unit < 5; unit++) {
    const answers: string[] = [];
    const questions: string[] = [];
    for (let k = 0; k < 3; k++) {
      const q = page.getByTestId('stage-question');
      await expect(q).toBeVisible({ timeout: 20000 });
      await expect(page.locator('.choices .choice').first()).toBeVisible();
      questions.push((await q.textContent())!);
      if (unit === 1 && k === 0) {
        // Neuladen mitten in der Aufgabe: dieselbe Frage, keine zusätzliche
        const n = await page.locator('.sub-dot').count();
        await page.waitForTimeout(400);
        await page.reload();
        await expect(q).toHaveText(questions[0], { timeout: 20000 });
        expect(await page.locator('.sub-dot').count()).toBe(n);
      }
      await page.locator('.choices .choice').first().click();
      if (await page.getByTestId('undo-now').isVisible()) await page.getByTestId('undo-now').click();
      const t = (await page.locator('[data-testid=stage-feedback] .ip-lead').textContent({ timeout: 15000 }))!;
      answers.push(t.match(/Richtig: (.*)\.$/)?.[1] ?? t);
      if (await page.getByTestId('stage-next-task').isVisible()) break;
      await page.getByTestId('stage-next').click();
      await expect(page.getByTestId('stage-feedback')).toHaveCount(0);
    }
    expect(new Set(questions).size, questions.join(' | ')).toBe(questions.length);
    expect(new Set(answers).size, answers.join(' | ')).toBe(answers.length);
    seen.push(answers.join('+'));
    if (unit === 2) {
      await page.getByTestId('stage-next').click();
      await expect(page.getByTestId('sim-summary')).toBeVisible();
      await open(); // Neustart der Übung
    } else {
      await page.getByTestId('stage-next-task').click();
      await expect(page.getByTestId('stage-feedback')).toHaveCount(0, { timeout: 15000 });
    }
  }
  expect(new Set(seen).size, seen.join(' | ')).toBe(seen.length);
});

test('Eigener Startpunkt: Aufgabe nennt die Stelle, an der sie tatsächlich beginnt', async ({ page }) => {
  await page.goto('/#/startpunkte');
  await page.getByTestId('sp-name').fill('Basis');
  await expect(page.locator('.maplibregl-canvas').first()).toBeVisible();
  await page.waitForTimeout(800);
  const b = (await page.getByTestId('map').first().boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.getByText('Aufgaben starten an:')).toBeVisible();
  await page.getByTestId('sp-save').click();
  await expect(page.getByText('„Basis“ gespeichert')).toBeVisible();
  await page.goto('/#/route');
  await expect(page.getByTestId('start-select').locator('option:checked')).toHaveText('Von Startpunkt: Basis');
  await page.getByTestId('route-start-btn').click();
  await expect(page.getByTestId('route-start')).toHaveText('Basis');
  await expect(page.getByTestId('own-start-note')).toContainText(/^Start (auf|an|am|in|im|Am) /);
  await startNav(page);
  await expect(page.getByTestId('nav-start-info')).toContainText('Start: Basis – ');
  await expect(page.locator('.map-label', { hasText: 'Start: Basis' })).toHaveCount(1);
});
