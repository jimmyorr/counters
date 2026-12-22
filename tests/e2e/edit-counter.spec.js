import { test, expect } from './fixtures.js';
import { seed, stored, counter, card, valueOf } from './helpers.js';

const openEdit = async (page, id) => {
  await card(page, id).locator('.card-header').click();
  await expect(page.locator('#edit-counter-dialog')).toBeVisible();
};

test.beforeEach(async ({ page }) => {
  await seed(page, { counters: [counter('a', 'Alpha', 10)] });
  await page.goto('/');
});

test('saves label, value, increment, and reset value', async ({ page }) => {
  await openEdit(page, 'a');
  await expect(page.locator('#edit-dialog-title')).toHaveText('Edit Alpha');
  await page.locator('#edit-label').fill('Ace');
  await page.locator('#edit-value-input-details').fill('2.5'); // decimals allowed (#15)
  await page.locator('#edit-increment').fill('3');
  await page.locator('#edit-reset-val').fill('7');
  await page.locator('#edit-btn-save').click();
  await expect(page.locator('#edit-counter-dialog')).toBeHidden();

  const alpha = card(page, 'a');
  await expect(alpha.locator('.counter-label')).toHaveText('Ace');
  await expect(valueOf(alpha)).toHaveText('2.5');
  expect((await stored(page, 'counters-list'))[0]).toMatchObject({
    label: 'Ace', value: 2.5, increment: 3, resetValue: 7,
  });

  // The new increment applies to the + zone
  await alpha.locator('.card-direct-zone-plus').click();
  await expect(valueOf(alpha)).toHaveText('5.5');

  // Reset (now in the edit dialog) honors the configured reset value (#13)
  await openEdit(page, 'a');
  await expect(page.locator('#edit-btn-reset')).toHaveText('Reset to 7');
  await page.locator('#edit-btn-reset').click();
  await expect(valueOf(alpha)).toHaveText('7');
});

test('changing the color updates the card', async ({ page }) => {
  await openEdit(page, 'a');
  await page.locator('#edit-palette-container .palette-swatch[data-color-id="4"]').click();
  await page.locator('#edit-btn-save').click();
  await expect(card(page, 'a')).toHaveClass(/card-color-4/);
  expect((await stored(page, 'counters-list'))[0].color).toBe(4);
});

test('logs value edits separately from detail edits', async ({ page }) => {
  await openEdit(page, 'a');
  await page.locator('#edit-label').fill('Ace');
  await page.locator('#edit-btn-save').click();
  await openEdit(page, 'a');
  await page.locator('#edit-value-input-details').fill('11');
  await page.locator('#edit-btn-save').click();

  await expect
    .poll(async () => (await stored(page, 'counters-history')).map((h) => h.actionLabel))
    .toEqual(['Edited value', 'Edited details']);
});

test('supports fractional increments below 1 without floating-point drift', async ({ page }) => {
  await openEdit(page, 'a');
  await page.locator('#edit-value-input-details').fill('0.1');
  await page.locator('#edit-increment').fill('0.2');
  await page.locator('#edit-btn-save').click();
  await expect(page.locator('#edit-counter-dialog')).toBeHidden();

  const alpha = card(page, 'a');
  await alpha.locator('.card-direct-zone-plus').click();
  await expect(valueOf(alpha)).toHaveText('0.3');
  expect((await stored(page, 'counters-list'))[0].value).toBe(0.3);
});

// iOS's decimal keypad has no minus key, so touch screens get a ± button
test('the ± buttons make the value and reset value negative', async ({ page }) => {
  await openEdit(page, 'a');
  await page.locator('#edit-reset-val').fill('20');
  await page.locator('[data-sign-for="edit-value-input-details"]').click();
  await page.locator('[data-sign-for="edit-reset-val"]').click();
  await expect(page.locator('#edit-value-input-details')).toHaveValue('-10');
  await expect(page.locator('#edit-btn-reset')).toHaveText('Reset to -20');

  // Tapping again flips it back
  await page.locator('[data-sign-for="edit-reset-val"]').click();
  await page.locator('[data-sign-for="edit-reset-val"]').click();
  await page.locator('#edit-btn-save').click();
  await expect(valueOf(card(page, 'a'))).toHaveText('-10');
  expect((await stored(page, 'counters-list'))[0]).toMatchObject({ value: -10, resetValue: -20 });
});

test('the ± button keeps focus in the field so the keyboard stays up', async ({ page }) => {
  const alpha = card(page, 'a');
  const box = await alpha.locator('.card-value-body').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.locator('#edit-value-dialog')).toBeVisible();
  await page.mouse.up();
  const input = page.locator('#edit-value-input');
  await expect(input).toBeFocused();

  await page.locator('[data-sign-for="edit-value-input"]').tap();
  await expect(input).toHaveValue('-10');
  await expect(input).toBeFocused();
  await page.locator('#edit-value-form button[type="submit"]').click();
  await expect(valueOf(alpha)).toHaveText('-10');
});
