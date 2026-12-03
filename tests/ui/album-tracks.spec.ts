import { test, expect } from '@playwright/test';
import { expectSummaryFor, submitSearch } from './helpers.js';

async function openAlbum(page: import('@playwright/test').Page, title: string) {
  await page.locator('.album-title', { hasText: new RegExp(`^${title}$`) }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
}

test('album cards preserve original artist punctuation and link the parts', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('artist:toumani')}`);
  const card = page.locator('.album-card', { hasText: 'Songhai' }).first();
  await expect(card).toBeVisible();
  const artist = card.locator('.album-artist');
  await expect(artist).toHaveText('Ketama, Toumani Diabaté, Danny Thompson');
  await expect(artist.locator('.artist-link')).toHaveText([
    'Ketama',
    'Toumani Diabaté',
    'Danny Thompson',
  ]);
  await artist.locator('.artist-link', { hasText: 'Toumani Diabaté' }).click();
  await expect(page.locator('#search')).toHaveValue('Toumani Diabaté');
  await expectSummaryFor(page, { q: 'Toumani Diabaté' });

  await page.goto(`/?q=${encodeURIComponent('artist:earth')}`);
  const earth = page.locator('.album-card', { hasText: 'Earth, Wind & Fire' }).first();
  await expect(earth).toBeVisible();
  await expect(earth.locator('.album-artist')).toHaveText('Earth, Wind & Fire');
  await expect(earth.locator('.album-artist .artist-link')).toHaveCount(1);
});

test('album dialog aggregates and deduplicates track comments and links URLs', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await openAlbum(page, 'Abbey Road');

  const comments = page.locator('#album-dialog .dialog-comments');
  await expect(comments).toBeVisible();
  // Both merged source titles contribute; their shared URL is shown once.
  await expect(comments.locator('.dialog-comment')).toHaveCount(3);
  const commentTexts = await comments.locator('.dialog-comment').allTextContents();
  expect(new Set(commentTexts)).toEqual(
    new Set([
      'Original mix notes',
      'Bonus disc notes',
      'https://example.com/abbey-road',
    ]),
  );

  const link = comments.locator('a.comment-link');
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute('href', 'https://example.com/abbey-road');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toBeVisible();

  // Comments sit above the tag pills, below the "Added" line.
  const previousClass = await comments.evaluate(
    (node) => node.previousElementSibling?.className ?? '',
  );
  expect(previousClass).toContain('dialog-added');
  const nextClass = await comments.evaluate(
    (node) => node.nextElementSibling?.className ?? '',
  );
  expect(nextClass).toContain('dialog-genres');
  await expect(page.locator('#album-dialog .dialog-actions')).toBeVisible();

  await page.goto(`/?q=${encodeURIComponent('album:songhai')}`);
  await openAlbum(page, 'Songhai');
  await expect(page.locator('#album-dialog .dialog-comments')).toHaveCount(0);
});

test('album chips activate the corresponding filters', async ({ page }) => {
  await page.goto(`/?q=${encodeURIComponent('artist:getz')}`);
  const card = page.locator('.album-card', { hasText: 'Getz/Gilberto' }).first();
  await expect(card).toBeVisible();
  await expect(card.locator('.chip-region')).toHaveText(['Brazil']);
  await card.locator('.chip-region', { hasText: 'Brazil' }).click();
  await expect(page.locator('#search')).toHaveValue('region:"Brazil"');
  await expect(page).toHaveURL(/q=region/);
  await expectSummaryFor(page, { q: 'region:"Brazil"' });
  await expect(
    page.locator('[data-remove-region="Brazil"]'),
  ).toBeVisible();

  await page.goto(`/?q=${encodeURIComponent('artist:getz')}`);
  const genreCard = page.locator('.album-card', { hasText: 'Getz/Gilberto' }).first();
  await expect(genreCard).toBeVisible();
  await genreCard.locator('.chip-small', { hasText: 'Jazz' }).click();
  await expect(page.locator('#search')).toHaveValue('genre:"Jazz"');
  await expect(page).toHaveURL(/q=genre/);
  await expectSummaryFor(page, { q: 'genre:"Jazz"' });
  await expect(page.locator('[data-remove-genre="Jazz"]')).toBeVisible();
});

test('album dialog shows merged tracks, composer lines, and artist punctuation', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');

  await expect(page.locator('.dialog-title')).toHaveText('Abbey Road');
  await expect(page.locator('.dialog-artist')).toHaveText('The Beatles');
  await expect(page.locator('.dialog-genres .chip')).toHaveText(['Rock', 'Pop']);
  await expect(page.locator('.source-heading')).toContainText(['Main album', 'Bonus Tracks']);
  await expect(
    page.locator('#album-dialog .track-play').first(),
  ).toBeVisible();
  await expect(
    page.locator('#album-dialog .track-filter-option'),
  ).toHaveCount(0);
  await expect(
    page.locator('#album-dialog .dialog-track-summary'),
  ).toHaveCount(0);

  const comeTogether = page
    .locator('.track-row', { hasText: 'Come Together' })
    .first();
  await expect(comeTogether.locator('.track-composer')).toHaveText(
    'Composer John Lennon, Paul McCartney',
  );
  await expect(comeTogether.locator('.composer-link')).toHaveText([
    'John Lennon',
    'Paul McCartney',
  ]);

  const guitar = page.locator('.track-row', {
    hasText: 'While My Guitar Gently Weeps',
  });
  await expect(guitar.locator('.track-sub')).toHaveCount(2);
  await expect(guitar.locator('.track-sub').first()).toHaveText(
    'The Beatles feat. Eric Clapton',
  );
  await expect(guitar.locator('.artist-link')).toHaveText([
    'The Beatles',
    'Eric Clapton',
  ]);
  await expect(guitar.locator('.track-composer')).toHaveText(
    'Composer George Harrison',
  );

  const maxwell = page.locator('.track-row', {
    hasText: "Maxwell's Silver Hammer",
  });
  await expect(maxwell.locator('.track-composer')).toHaveCount(0);

  await comeTogether.locator('.composer-link', { hasText: 'John Lennon' }).click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('composer:"John Lennon"');
  await expectSummaryFor(page, { q: 'composer:"John Lennon"' });
});

test('album cards show series pills and search the serie field', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"Blue Train"')}`);
  const card = page.locator('.album-card').filter({
    has: page.locator('.album-title', { hasText: 'Blue Train' }),
  });
  await expect(card).toBeVisible();

  // Series trails the genre and region pills, before any +N more control.
  await expect(
    card.locator('.album-genres .chip:not(.chip-more)').last(),
  ).toHaveClass(/chip-serie/);
  const pill = card.locator('.album-genres .chip-serie', {
    hasText: 'Blue Note',
  });
  await expect(pill).toBeVisible();
  await pill.click();
  await expect(page.locator('#search')).toHaveValue('serie:"Blue Note"');
  await expectSummaryFor(page, { q: 'serie:"Blue Note"' });

  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  const abbey = page.locator('.album-card').filter({
    has: page.locator('.album-title', { hasText: /^Abbey Road$/ }),
  });
  await expect(abbey).toBeVisible();
  await expect(abbey.locator('.chip-serie')).toHaveCount(0);
});

test('album dialog shows series pills and searches the serie field', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"Blue Train"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await page
    .locator('.album-title', { hasText: 'Blue Train {Blue Note}' })
    .click();
  await expect(page.locator('#album-dialog')).toBeVisible();

  // Series shares the genre/region row, after the region pills.
  const tagRow = page.locator('#album-dialog .dialog-heading > .dialog-genres');
  await expect(tagRow).toHaveCount(1);
  await expect(tagRow.locator('.chip')).toHaveText([
    'Jazz',
    'USA',
    'Blue Note',
  ]);
  const pill = tagRow.locator('.chip-serie', { hasText: 'Blue Note' });
  await expect(pill).toBeVisible();
  await pill.click();

  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('serie:"Blue Note"');
  await expectSummaryFor(page, { q: 'serie:"Blue Note"' });

  // Albums without a series do not render series chips.
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');
  await expect(page.locator('#album-dialog .chip-serie')).toHaveCount(0);
});

test('album dialog genre and region chips activate filters', async ({ page }) => {
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');
  await page.locator('.dialog-genres .chip', { hasText: 'Rock' }).click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('genre:"Rock"');
  await expect(page).toHaveURL(/q=genre/);
  await expectSummaryFor(page, { q: 'genre:"Rock"' });

  await page.goto(`/?q=${encodeURIComponent('artist:getz')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Getz/Gilberto');
  // Genres and regions share a single wrapping row, regions after genres.
  const tagRow = page.locator('#album-dialog .dialog-heading > .dialog-genres');
  await expect(tagRow).toHaveCount(1);
  await expect(tagRow.locator('.chip')).toHaveText([
    'Jazz',
    'Bossa Nova',
    'Brazil',
  ]);
  await page.locator('.dialog-genres .chip-region', { hasText: 'Brazil' }).click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('region:"Brazil"');
  await expect(page).toHaveURL(/q=region/);
  await expectSummaryFor(page, { q: 'region:"Brazil"' });
});

test('album dialog shows only tags specific to each track', async ({ page }) => {
  await page.goto(
    `/?q=${encodeURIComponent('album:"Putumayo - Family Gathering"')}`,
  );
  await openAlbum(page, 'Putumayo - Family Gathering');

  // The album header shows the union of all track tags.
  await expect(
    page.locator('#album-dialog .dialog-heading > .dialog-genres .chip'),
  ).toHaveText(['Folk', 'Iceland', 'Denmark']);

  const icelandic = page.locator('#album-dialog .track-row', {
    hasText: 'Icelandic Track',
  });
  // Tags are their own row cell, matching the global track listing.
  const tags = icelandic.locator('.track-tags');
  await expect(tags).toHaveCount(1);
  const tagParentClass = await tags.evaluate(
    (node) => node.parentElement?.className ?? '',
  );
  expect(tagParentClass).toContain('track-row');
  expect(tagParentClass).not.toContain('track-main');
  await expect(tags.locator('.chip')).toHaveText(['Iceland']);
  await expect(icelandic.locator('.track-tags')).not.toContainText('Folk');

  const nordic = page.locator('#album-dialog .track-row', {
    hasText: 'Nordic Track',
  });
  await expect(nordic.locator('.track-tags .chip')).toHaveText(['Denmark']);
  await expect(nordic.locator('.track-tags')).not.toContainText('Folk');

  // A track with no tags beyond the album-wide set gets no tag row.
  const other = page.locator('#album-dialog .track-row', {
    hasText: 'Other Track',
  });
  await expect(other.locator('.track-tags')).toHaveCount(0);
});

test.describe('mobile album dialog track tags', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('tags stack under the title and duration stays right-aligned', async ({
    page,
  }) => {
    await page.goto(
      `/?q=${encodeURIComponent('album:"Putumayo - Family Gathering"')}`,
    );
    await openAlbum(page, 'Putumayo - Family Gathering');

    const row = page.locator('#album-dialog .track-row', {
      hasText: 'Icelandic Track',
    });
    const boxes = await row.evaluate((element) => {
      const rowBox = element.getBoundingClientRect();
      const title = element
        .querySelector('.track-title-row')!
        .getBoundingClientRect();
      const tags = element.querySelector('.track-tags')!.getBoundingClientRect();
      const duration = element
        .querySelector('.track-duration')!
        .getBoundingClientRect();
      return {
        contentRight: rowBox.right -
          Number.parseFloat(getComputedStyle(element).paddingRight),
        titleLeft: title.left,
        titleBottom: title.bottom,
        tagsLeft: tags.left,
        tagsTop: tags.top,
        durationTop: duration.top,
        durationRight: duration.right,
      };
    });

    expect(boxes.tagsTop).toBeGreaterThanOrEqual(boxes.titleBottom - 1);
    expect(Math.abs(boxes.tagsLeft - boxes.titleLeft)).toBeLessThanOrEqual(1);
    expect(boxes.durationTop).toBeLessThan(boxes.tagsTop);
    expect(Math.abs(boxes.durationRight - boxes.contentRight)).toBeLessThanOrEqual(
      1,
    );
  });
});

test('album dialog lists every PDF in the folder as a pill', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');

  const pills = page.locator('#album-dialog .dialog-artwork');
  await expect(pills).toHaveCount(2);
  await expect(pills.nth(0)).toContainText('Artwork');
  await expect(pills.nth(1)).toContainText('Booklet');
  await expect(pills.nth(0)).toHaveAttribute(
    'href',
    /^\/api\/albums\/[^/]+\/artworks\/Artwork\.pdf$/,
  );
  await expect(pills.nth(1)).toHaveAttribute(
    'href',
    /^\/api\/albums\/[^/]+\/artworks\/Booklet\.pdf$/,
  );
  for (const pill of [pills.nth(0), pills.nth(1)]) {
    await expect(pill).toHaveAttribute('target', '_blank');
    await expect(pill).toHaveAttribute('rel', 'noopener');
  }

  await page.locator('#album-dialog .dialog-close').click();
  await expect
    .poll(() => page.evaluate(() => window.history.state?.album ?? null))
    .toBeNull();
  await page.goto(`/?q=${encodeURIComponent('album:"kind of blue"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Kind of Blue');
  await expect(
    page.locator('#album-dialog .dialog-artwork'),
  ).toHaveCount(0);
});

test('Back closes an album dialog and Forward reopens it', async ({ page }) => {
  await page.goto('/');
  await submitSearch(page, 'album:"abbey road"');
  await expectSummaryFor(page, { q: 'album:"abbey road"' });

  await openAlbum(page, 'Abbey Road');
  await expect(page.locator('#album-dialog')).toBeVisible();

  await page.goBack();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('album:"abbey road"');

  await page.goForward();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('.dialog-title')).toHaveText('Abbey Road');

  // Closing by button consumes the modal entry rather than leaving a stale one.
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => window.history.state?.album ?? null))
    .toBeNull();

  await page.goBack();
  await expect(page.locator('#search')).toHaveValue('');
  await expectSummaryFor(page);
});

test('Back from a dialog search reopens the album dialog', async ({ page }) => {
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');

  await page
    .locator('#album-dialog .composer-link', { hasText: 'John Lennon' })
    .first()
    .click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('composer:"John Lennon"');
  await expectSummaryFor(page, { q: 'composer:"John Lennon"' });

  await page.goBack();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('.dialog-title')).toHaveText('Abbey Road');
  await expect(page.locator('#search')).toHaveValue('album:"abbey road"');
});

test('track filter defaults to matching tracks and updates album Play', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('#session-button').click();
  await page.locator('#login-username').fill('alice');
  await page.locator('#login-password').fill('secret');
  await page.locator('#login-submit').click();
  await expect(page.locator('#session-button')).toHaveText('alice');

  await page.goto(
    `/?q=${encodeURIComponent('composer:"George Harrison"')}`,
  );
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');

  await expect(
    page.locator('.track-filter-option', { hasText: 'Matching tracks' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.locator('.track-filter-option', { hasText: 'Show all' }),
  ).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.dialog-track-summary')).toHaveText(
    'Showing 2 of 5 tracks matching this search',
  );
  await expect(page.locator('#album-dialog .track-row')).toHaveCount(2);
  await expect(
    page.locator('#album-dialog .track-title'),
  ).toHaveText(['Something', 'While My Guitar Gently Weeps']);
  await expect(page.locator('#album-dialog .dialog-play')).toHaveAttribute(
    'href',
    /q=composer%3A%22George%20Harrison%22/,
  );

  await page
    .locator('.track-filter-option', { hasText: 'Show all' })
    .click();
  await expect(
    page.locator('.track-filter-option', { hasText: 'Show all' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.dialog-track-summary')).toHaveText(
    'Showing all 5 tracks (2 match)',
  );
  await expect(page.locator('#album-dialog .track-row')).toHaveCount(5);
  await expect(
    page.locator('#album-dialog .dialog-play'),
  ).not.toHaveAttribute('href', /q=/);

  await page
    .locator('.track-filter-option', { hasText: 'Matching tracks' })
    .click();
  await expect(page.locator('#album-dialog .track-row')).toHaveCount(2);
  await expect(page.locator('#album-dialog .dialog-play')).toHaveAttribute(
    'href',
    /q=composer%3A%22George%20Harrison%22/,
  );
});

test('Play links stay visible across sign-in and sign-out', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#session-button')).toHaveText('Sign in');
  await expect(page.locator('.album-play').first()).toBeVisible();
  const href = await page.locator('.album-play').first().getAttribute('href');
  expect(href).toMatch(/^\/play\//);
  await expect(page.locator('.album-play').first()).toHaveAttribute(
    'target',
    '_blank',
  );

  await page
    .locator('.album-title', { hasText: /^Abbey Road$/ })
    .first()
    .click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#album-dialog .dialog-play')).toBeVisible();
  const trackPlay = page.locator('#album-dialog .track-play').first();
  await expect(trackPlay).toBeVisible();
  await expect(trackPlay).toHaveAttribute('href', /^\/play\/track\/\d+$/);
  await expect(trackPlay).toHaveAttribute('target', '_blank');
  await page.locator('#album-dialog .dialog-close').click();
  await expect
    .poll(() => page.evaluate(() => window.history.state?.album ?? null))
    .toBeNull();

  await page.locator('#session-button').click();
  await expect(page.locator('#login-dialog')).toBeVisible();
  await page.locator('#login-username').fill('alice');
  await page.locator('#login-password').fill('secret');
  await page.locator('#login-submit').click();
  await expect(page.locator('#login-dialog')).toBeHidden();
  await expect(page.locator('#session-button')).toHaveText('alice');
  await expect(page.locator('.album-play').first()).toBeVisible();

  await page.reload();
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#session-button')).toHaveText('alice');
  await expect(page.locator('.album-play').first()).toBeVisible();

  await page.locator('#session-button').click();
  await expect(page.locator('#session-button')).toHaveText('Sign in');
  await expect(page.locator('.album-play').first()).toBeVisible();
});
