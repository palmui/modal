import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/fixture.html');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
});

test('native modal focus wraps, Escape closes and original focus and scroll values return', async ({ page }) => {
  await page.locator('#opener').focus();
  await page.evaluate(async () => {
    document.documentElement.style.setProperty('overflow-x', 'auto', 'important');
    document.body.style.setProperty('overflow-y', 'scroll');
    window.a = window.create();
    await window.a.controller.open();
  });
  const dialog = page.locator('#dialog-1');
  await expect(dialog).toHaveAttribute('data-state', 'open');
  await expect(dialog.getByRole('textbox')).toBeFocused();
  await dialog.getByRole('button', { name: 'Last' }).focus();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Last' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(page.locator('#opener')).toBeFocused();
  expect(await page.evaluate(() => ({
    x: document.documentElement.style.getPropertyValue('overflow-x'),
    priority: document.documentElement.style.getPropertyPriority('overflow-x'),
    y: document.body.style.getPropertyValue('overflow-y'),
    events: window.a.events.map(event => event.type),
  }))).toEqual({ x: 'auto', priority: 'important', y: 'scroll', events: ['open', 'after-open', 'close', 'after-close'] });
});

test('guarded Escape and backdrop gestures share the controller policy', async ({ page }) => {
  await page.evaluate(async () => {
    window.a = window.create({ beforeClose: () => new Promise(resolve => { window.approve = resolve; }) });
    await window.a.controller.open();
  });
  const dialog = page.locator('#dialog-1');
  await expect(dialog).toHaveAttribute('data-state', 'open');
  await page.keyboard.press('Escape');
  await expect(dialog.locator('section')).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => window.approve(false));
  await expect(dialog.locator('section')).not.toHaveAttribute('aria-busy', 'true');
  await expect(dialog).toHaveAttribute('open', '');
  // A drag that starts inside must not count as a backdrop dismissal.
  const box = await dialog.locator('section').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await expect(dialog.locator('section')).not.toHaveAttribute('aria-busy', 'true');
  await page.mouse.click(2, 2);
  await expect(dialog.locator('section')).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => window.approve(true));
  await expect(dialog).not.toHaveAttribute('open', '');
  expect(await page.evaluate(() => window.a.events.at(-1).reason)).toBe('backdrop');
});

test('closing a lower sibling does not steal focus or unlock the top sibling', async ({ page }) => {
  await page.evaluate(async () => {
    window.a = window.create();
    window.b = window.create();
    await window.a.controller.open();
    await window.b.controller.open();
  });
  await expect(page.locator('#dialog-2')).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#dialog-2 input')).toBeFocused();
  await page.evaluate(() => window.a.controller.close());
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open', '');
  await expect(page.locator('#dialog-2 input')).toBeFocused();
  expect(await page.evaluate(() => document.body.style.getPropertyValue('overflow-y'))).toBe('hidden');
  await page.evaluate(() => window.b.controller.close());
  await expect(page.locator('#dialog-2')).not.toHaveAttribute('open', '');
  expect(await page.evaluate(() => document.body.style.getPropertyValue('overflow-y'))).toBe('');
});

test('nested modal waits for its ancestor and closes synchronously with it', async ({ page }) => {
  await page.evaluate(async () => {
    window.a = window.create();
    window.b = window.create({ initialOpen: true, beforeClose: () => false }, window.a.panel);
  });
  await expect(page.locator('#dialog-2')).not.toHaveAttribute('open', '');
  await page.evaluate(() => window.a.controller.open());
  await expect(page.locator('#dialog-2')).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#dialog-2 input')).toBeFocused();
  await page.evaluate(() => window.a.controller.close());
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open', '');
  await expect(page.locator('#dialog-2')).not.toHaveAttribute('open', '');
  expect(await page.evaluate(() => window.b.events.at(-1).reason)).toBe('ancestor');
});

test('external native close, destroy and remount release listeners and DOM resources', async ({ page }) => {
  await page.evaluate(async () => {
    window.a = window.create({ initialOpen: true });
    window.a.dialog.close();
  });
  await expect(page.locator('#dialog-1')).toHaveAttribute('data-state', 'closed');
  expect(await page.evaluate(() => window.a.events.at(-1).reason)).toBe('native');
  await page.evaluate(async () => {
    await window.a.controller.open();
    window.a.binding.destroy();
    window.a.binding.destroy();
  });
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open', '');
  expect(await page.evaluate(() => document.body.style.getPropertyValue('overflow-y'))).toBe('');
});

test('a closing animation retains the native top layer and reopening cancels stale completion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(async () => {
    window.a = window.create();
    window.a.dialog.style.setProperty('--palm-dialog-motion-duration', '350ms');
    await window.a.controller.open();
  });
  await expect(page.locator('#dialog-1')).toHaveAttribute('data-state', 'open');
  await page.evaluate(() => window.a.controller.close());
  await expect(page.locator('#dialog-1')).toHaveAttribute('data-state', 'closing');
  await expect(page.locator('#dialog-1')).toHaveAttribute('open', '');
  await page.evaluate(() => window.a.controller.open());
  await expect(page.locator('#dialog-1')).toHaveAttribute('data-state', 'open');
  expect(await page.evaluate(() => window.a.events.some(event => event.type === 'after-close'))).toBe(false);
});
