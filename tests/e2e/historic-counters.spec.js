import { test, expect } from './fixtures.js';
import { seed, stored, counter, cards, labels, openMainMenuItem, confirm } from './helpers.js';

const renameFirstCounter = async (page, newName) => {
  await cards(page).first().locator('.card-header').click();
  await expect(page.locator('#edit-counter-dialog')).toBeVisible();
  await page.locator('#edit-label').fill(newName);
  await page.locator('#edit-btn-save').click();
  await expect(page.locator('#edit-counter-dialog')).toBeHidden();
};

test('hides empty-state button and menu item until a custom counter name exists', async ({ page }) => {
  await page.goto('/');

  await expect(page.locator('#btn-empty-add-historic')).toBeHidden();
  await page.locator('#btn-open-options').click();
  await expect(page.locator('#menu-btn-add-historic')).toBeHidden();
  await page.locator('#main-menu-dialog .options-close-btn').click();

  // Tapping "+" adds an auto-named placeholder, which should not be recorded
  await page.locator('#btn-empty-placeholder-icon').click();
  await expect(cards(page)).toHaveCount(1);
  expect(await stored(page, 'counters-name-history')).toBeNull();

  // Renaming the counter records the custom name and reveals the triggers
  await renameFirstCounter(page, 'Alice');
  expect((await stored(page, 'counters-name-history')).map((e) => e.name)).toEqual(['Alice']);

  await page.locator('#btn-open-options').click();
  await expect(page.locator('#menu-btn-add-historic')).toBeVisible();
  // Positioned directly above "Shuffle all counters"
  const order = await page.locator('#main-menu-dialog .select-row-btn:not(.hidden)').evaluateAll(
    (els) => els.map((el) => el.id),
  );
  expect(order.indexOf('menu-btn-add-historic')).toBe(order.indexOf('menu-btn-shuffle-counters') - 1);
  await page.locator('#main-menu-dialog .options-close-btn').click();

  // Deleting all counters keeps historic names and reveals the empty-state button
  await openMainMenuItem(page, 'menu-btn-delete-all');
  await confirm(page);
  await expect(page.locator('#empty-state-view')).toBeVisible();
  await expect(page.locator('#btn-empty-add-historic')).toBeVisible();
});

test('re-adds selected historic counters from the empty state and cancels cleanly', async ({ page }) => {
  await seed(page, {
    counters: [],
    nameHistory: [
      { name: 'Charlie', lastUsed: 3000 },
      { name: 'Bob', lastUsed: 2000 },
      { name: 'Alice', lastUsed: 1000 },
    ],
  });
  await page.goto('/');

  await expect(page.locator('#btn-empty-add-historic')).toBeVisible();
  await page.locator('#btn-empty-add-historic').click();
  const dialog = page.locator('#historic-counters-dialog');
  await expect(dialog).toBeVisible();

  const rows = dialog.locator('.historic-counter-row');
  await expect(rows.locator('.historic-counter-name')).toHaveText(['Charlie', 'Bob', 'Alice']);
  await expect(page.locator('#historic-btn-add')).toBeDisabled();

  // Cancel closes without adding
  await rows.nth(0).click();
  await expect(page.locator('#historic-btn-add')).toHaveText('Add (1)');
  await page.locator('#historic-btn-cancel').click();
  await expect(dialog).toBeHidden();
  await expect(cards(page)).toHaveCount(0);

  // Reopen, select two, and add
  await page.locator('#btn-empty-add-historic').click();
  await expect(page.locator('#historic-btn-add')).toBeDisabled();
  await rows.nth(2).click(); // Alice
  await rows.nth(0).click(); // Charlie
  await expect(page.locator('#historic-btn-add')).toHaveText('Add (2)');
  await page.locator('#historic-btn-add').click();

  await expect(dialog).toBeHidden();
  await expect(labels(page)).toHaveText(['Charlie', 'Alice']);

  // Bumped timestamps put Charlie & Alice above Bob
  const saved = await stored(page, 'counters-name-history');
  expect(saved.map((e) => e.name)).toEqual(['Charlie', 'Alice', 'Bob']);
});

test('closes main menu before opening modal and disables already-active names', async ({ page }) => {
  await seed(page, {
    counters: [counter('c1', 'Alice', 5)],
    nameHistory: [
      { name: 'Alice', lastUsed: 3000 },
      { name: 'Bob', lastUsed: 2000 },
    ],
  });
  await page.goto('/');

  await page.locator('#btn-open-options').click();
  await expect(page.locator('#main-menu-dialog')).toBeVisible();
  await page.locator('#menu-btn-add-historic').click();

  await expect(page.locator('#main-menu-dialog')).toBeHidden();
  const dialog = page.locator('#historic-counters-dialog');
  await expect(dialog).toBeVisible();

  const aliceRow = dialog.locator('.historic-counter-row', { hasText: 'Alice' });
  const bobRow = dialog.locator('.historic-counter-row', { hasText: 'Bob' });
  await expect(aliceRow).toBeDisabled();
  await expect(aliceRow.locator('.historic-counter-badge')).toHaveText('Active');
  await expect(bobRow).toBeEnabled();

  await bobRow.click();
  await page.locator('#historic-btn-add').click();
  await expect(dialog).toBeHidden();
  await expect(labels(page)).toHaveText(['Alice', 'Bob']);
});

test('deduplicates case-insensitively when manually adding a previously used name', async ({ page }) => {
  await seed(page, {
    counters: [],
    nameHistory: [
      { name: 'Bob', lastUsed: 3000 },
      { name: 'Alice', lastUsed: 2000 },
      { name: 'steve', lastUsed: 1000 },
    ],
  });
  await page.goto('/');

  await page.locator('#btn-empty-placeholder-icon').click();
  await renameFirstCounter(page, 'Steve');

  const saved = await stored(page, 'counters-name-history');
  expect(saved.map((e) => e.name)).toEqual(['Steve', 'Bob', 'Alice']);
});

test('updates historic name and bumps timestamp when renaming an active counter', async ({ page }) => {
  await seed(page, {
    counters: [counter('s1', 'steve', 0)],
    nameHistory: [
      { name: 'Bob', lastUsed: 3000 },
      { name: 'Alice', lastUsed: 2000 },
      { name: 'steve', lastUsed: 1000 },
    ],
  });
  await page.goto('/');

  await renameFirstCounter(page, 'steven');

  const saved = await stored(page, 'counters-name-history');
  expect(saved.map((e) => e.name)).toEqual(['steven', 'Bob', 'Alice']);
});

test('caps historic list at 20 names and scrolls while keeping footer actions visible', async ({ page }) => {
  const entries = Array.from({ length: 25 }, (_, i) => ({
    name: `Player ${i + 1}`,
    lastUsed: 10000 - i * 100,
  }));
  await seed(page, { counters: [], nameHistory: entries });
  await page.setViewportSize({ width: 375, height: 600 });
  await page.goto('/');

  await page.locator('#btn-empty-add-historic').click();
  const dialog = page.locator('#historic-counters-dialog');
  await expect(dialog).toBeVisible();

  await expect(dialog.locator('.historic-counter-row')).toHaveCount(20);
  await expect(dialog.locator('.historic-counter-name').first()).toHaveText('Player 1');
  await expect(dialog.locator('.historic-counter-name').last()).toHaveText('Player 20');

  const isScrollable = await dialog.locator('.historic-sheet-body').evaluate(
    (el) => el.scrollHeight > el.clientHeight,
  );
  expect(isScrollable).toBe(true);
  await expect(page.locator('#historic-btn-cancel')).toBeInViewport();
  await expect(page.locator('#historic-btn-add')).toBeInViewport();
});
