import { test, expect } from '@playwright/test';
import { openSearch } from './helpers.js';

test('desktop field opens the dialog with the applied query', async ({
  page,
}) => {
  await page.goto('/?q=beatles');
  await expect(page.locator('.album-card').first()).toBeVisible();

  await expect(page.locator('#search-trigger')).toBeVisible();
  await expect(page.locator('#search-trigger')).toHaveValue('beatles');
  await expect(page.locator('#search-trigger-button')).toBeHidden();

  const input = await openSearch(page);
  await expect(page.locator('#search-dialog')).toBeVisible();
  await expect(input).toHaveValue('beatles');
  await expect(input).toBeFocused();
  expect(
    await input.evaluate((element) => {
      const field = element as HTMLInputElement;
      return [field.selectionStart, field.selectionEnd];
    }),
  ).toEqual([0, 'beatles'.length]);

  const summary = page.locator('.search-operator-summary');
  for (const text of [
    'album:',
    'artist:',
    'albumartist:',
    'genre:',
    'composer:',
    'AND',
    '( )',
    'Whole word',
    '=word',
    '="…"',
  ]) {
    await expect(summary).toContainText(text);
  }
});

test('clicking a field name edits the query draft', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();
  const input = await openSearch(page);
  const fieldButton = (name: string) =>
    page
      .locator('.search-operator-fields button', { hasText: `${name}:` })
      .first();

  // The first plain term is prefixed, skipping fielded terms.
  await input.fill('album:"kind of blue" miles');
  await fieldButton('artist').click();
  await expect(input).toHaveValue('album:"kind of blue" artist:miles');

  // A quoted phrase is one term; the prefix goes outside the quotes.
  await input.fill('"abbey road"');
  await fieldButton('album').click();
  await expect(input).toHaveValue('album:"abbey road"');

  // Operators are skipped and parentheses are transparent.
  await input.fill('NOT(album:x beatles)');
  await fieldButton('artist').click();
  await expect(input).toHaveValue('NOT(album:x artist:beatles)');

  // Aliases count as fielded too.
  await input.fill('label:blue note');
  await fieldButton('track').click();
  await expect(input).toHaveValue('label:blue track:note');

  // With every term fielded, append the field and put the caret after it.
  await input.fill('album:x artist:y');
  await fieldButton('genre').click();
  await expect(input).toHaveValue('album:x artist:y genre:');
  await expect(input).toBeFocused();
  expect(
    await input.evaluate(
      (element) => (element as HTMLInputElement).selectionStart,
    ),
  ).toBe('album:x artist:y genre:'.length);

  // The clicks edit the draft without submitting or closing the dialog.
  await expect(page.locator('#search-dialog')).toBeVisible();
  await expect(page.locator('#search-trigger')).toHaveValue('');
});

test('keyboard focus, slash, and typing drive the search dialog', async ({
  page,
}) => {
  await page.goto('/?q=beatles');
  await expect(page.locator('.album-card').first()).toBeVisible();

  // Focusing the header field opens the dialog; Escape returns focus.
  await page.locator('#search-trigger').focus();
  await expect(page.locator('#search-dialog')).toBeVisible();
  await expect(page.locator('#search')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#search-dialog')).toBeHidden();
  await expect(page.locator('#search-trigger')).toBeFocused();

  // Enter, slash, and the global slash shortcut all reopen it.
  await page.keyboard.press('Enter');
  await expect(page.locator('#search-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#search-dialog')).toBeHidden();
  await page.keyboard.press('/');
  await expect(page.locator('#search-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#search-dialog')).toBeHidden();
  await page.locator('#result-summary').click();
  await page.keyboard.press('/');
  await expect(page.locator('#search-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#search-dialog')).toBeHidden();

  // Typing in the focused header field reopens the dialog with the edit.
  await page.locator('#search-trigger').focus();
  await expect(page.locator('#search-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#search-trigger').press('End');
  await page.keyboard.type('m');
  const input = page.locator('#search');
  await expect(input).toHaveValue('beatlesm');
  await expect(input).toBeFocused();
  await page.keyboard.type('iles');
  await expect(input).toHaveValue('beatlesmiles');

  // Submitting applies the draft and returns focus to the header field.
  await page.keyboard.press('Enter');
  await expect(page.locator('#search-dialog')).toBeHidden();
  await expect(page.locator('#search-trigger')).toHaveValue('beatlesmiles');
  await expect(page.locator('#search-trigger')).toBeFocused();
  await page.locator('#search-trigger').press('End');
  await page.keyboard.type('!');
  await expect(page.locator('#search-dialog')).toBeVisible();
  await expect(page.locator('#search')).toHaveValue('beatlesmiles!');
});

test('the search dialog adapts to the mobile breakpoint', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();

  // An open dialog survives the breakpoint change.
  await page.locator('#search-trigger').click();
  await expect(page.locator('#search-dialog')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#search-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#search-dialog')).toBeHidden();

  // Mobile shows only the icon, which opens the sheet and records the query.
  await expect(page.locator('#search-trigger')).toBeHidden();
  await expect(page.locator('#search-trigger-button')).toBeVisible();
  const input = await openSearch(page);
  await input.fill('beatles');
  await input.press('Enter');
  await expect(page.locator('#search-dialog')).toBeHidden();
  await expect(page.locator('#search-trigger-button')).toHaveClass(/has-query/);
  await expect(page.locator('#search-active-dot')).toBeVisible();
  await expect(page).toHaveURL(/[?&]q=beatles/);
});
