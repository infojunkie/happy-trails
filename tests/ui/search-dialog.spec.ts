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

test('clicking a field name edits the query draft at the caret or selection', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();
  const input = await openSearch(page);
  const fieldButton = (name: string) =>
    page
      .locator('.search-operator-fields button', { hasText: `${name}:` })
      .first();
  const select = async (start: number, end: number) => {
    await input.evaluate(
      (element, [rangeStart, rangeEnd]: [number, number]) => {
        const field = element as HTMLInputElement;
        field.focus();
        field.setSelectionRange(rangeStart, rangeEnd);
      },
      [start, end] as [number, number],
    );
  };

  // A plain selection is prefixed in place.
  await input.fill('beatles abbey');
  await select(0, 7);
  await fieldButton('artist').click();
  await expect(input).toHaveValue('artist:beatles abbey');

  // A selection containing whitespace is enclosed in quotes.
  await input.fill('beatles abbey stones');
  await select(8, 20);
  await fieldButton('album').click();
  await expect(input).toHaveValue('beatles album:"abbey stones"');

  // An already quoted selection is prefixed outside the quotes.
  await input.fill('"abbey road"');
  await select(0, 12);
  await fieldButton('album').click();
  await expect(input).toHaveValue('album:"abbey road"');

  // A caret or selection inside an existing field name replaces it.
  await input.fill('album:beatles');
  await select(2, 2);
  await fieldButton('artist').click();
  await expect(input).toHaveValue('artist:beatles');

  await input.fill('album:beatles');
  await select(0, 13);
  await fieldButton('artist').click();
  await expect(input).toHaveValue('artist:beatles');

  // A caret inside a token prefixes that token.
  await input.fill('beatles abbey');
  await select(3, 3);
  await fieldButton('artist').click();
  await expect(input).toHaveValue('artist:beatles abbey');

  // A caret right at the last character of a token prefixes that token.
  await input.fill('beatles abbey');
  await select(7, 7);
  await fieldButton('artist').click();
  await expect(input).toHaveValue('artist:beatles abbey');

  // Same for the last token in the draft.
  await input.fill('beatles abbey');
  await select(13, 13);
  await fieldButton('artist').click();
  await expect(input).toHaveValue('beatles artist:abbey');

  // A caret beyond the last token appends the field and moves the caret to
  // the end.
  await input.fill('beatles abbey ');
  await select(14, 14);
  await fieldButton('artist').click();
  await expect(input).toHaveValue('beatles abbey artist:');
  await expect(input).toBeFocused();
  expect(
    await input.evaluate(
      (element) => (element as HTMLInputElement).selectionStart,
    ),
  ).toBe('beatles abbey artist:'.length);

  // The clicks edit the draft without submitting or closing the dialog.
  await expect(page.locator('#search-dialog')).toBeVisible();
  await expect(page.locator('#search-trigger')).toHaveValue('');
});

test('clicking whole-word and operator buttons edits the draft', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();
  const input = await openSearch(page);
  const select = async (start: number, end: number) => {
    await input.evaluate(
      (element, [rangeStart, rangeEnd]: [number, number]) => {
        const field = element as HTMLInputElement;
        field.focus();
        field.setSelectionRange(rangeStart, rangeEnd);
      },
      [start, end] as [number, number],
    );
  };
  const wholeWord = page.locator(
    '.search-operator-summary [data-whole-word="word"]',
  );
  const wholeWordQuoted = page.locator(
    '.search-operator-summary [data-whole-word="quoted"]',
  );
  const operator = (name: string) =>
    page.locator(`.search-operator-summary [data-operator="${name}"]`);

  await input.fill('beatles abbey');
  await select(0, 13);
  await wholeWord.click();
  await expect(input).toHaveValue('="beatles abbey"');

  await input.fill('artist:beatles');
  await select(7, 7);
  await wholeWord.click();
  await expect(input).toHaveValue('artist:=beatles');

  await input.fill('beatles abbey');
  await select(8, 13);
  await wholeWordQuoted.click();
  await expect(input).toHaveValue('beatles ="abbey"');

  const wholeField = page.locator(
    '.search-operator-summary [data-whole-field="word"]',
  );
  const wholeFieldQuoted = page.locator(
    '.search-operator-summary [data-whole-field="quoted"]',
  );

  await input.fill('beatles abbey');
  await select(0, 13);
  await wholeField.click();
  await expect(input).toHaveValue('=="beatles abbey"');

  await input.fill('artist:beatles');
  await select(7, 7);
  await wholeField.click();
  await expect(input).toHaveValue('artist:==beatles');

  await input.fill('beatles abbey');
  await select(8, 13);
  await wholeFieldQuoted.click();
  await expect(input).toHaveValue('beatles =="abbey"');

  await input.fill('=beatles');
  await select(4, 4);
  await wholeField.click();
  await expect(input).toHaveValue('==beatles');

  await input.fill('beatles abbey');
  await select(3, 3);
  await operator('and').click();
  await expect(input).toHaveValue('AND beatles abbey');

  await input.fill('beatles abbey');
  await select(8, 8);
  await operator('and').click();
  await expect(input).toHaveValue('beatles AND abbey');

  await input.fill('beatles abbey');
  await select(10, 10);
  await operator('or').click();
  await expect(input).toHaveValue('beatles OR abbey');

  await input.fill('beatles abbey');
  await select(10, 10);
  await operator('not').click();
  await expect(input).toHaveValue('beatles NOT(abbey)');

  await input.fill('beatles abbey');
  await select(10, 10);
  await operator('quote').click();
  await expect(input).toHaveValue('beatles "abbey"');

  await input.fill('beatles abbey');
  await select(10, 10);
  await operator('parens').click();
  await expect(input).toHaveValue('beatles (abbey)');

  await input.fill('beatles abbey');
  await select(8, 13);
  await operator('not').click();
  await expect(input).toHaveValue('beatles NOT(abbey)');

  await input.fill('beatles abbey');
  await select(8, 13);
  await operator('quote').click();
  await expect(input).toHaveValue('beatles "abbey"');

  await input.fill('beatles abbey');
  await select(8, 13);
  await operator('parens').click();
  await expect(input).toHaveValue('beatles (abbey)');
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
