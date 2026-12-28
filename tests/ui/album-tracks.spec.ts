import { test, expect } from '@playwright/test';
import { expectSummaryFor, submitSearch } from './helpers.js';

async function openAlbum(page: import('@playwright/test').Page, title: string) {
  await page.locator('.album-title', { hasText: new RegExp(`^${title}$`) }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
}

test('album cards and the dialog preserve artist punctuation and composer links', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('artist:toumani')}`);
  const card = page.locator('.album-card', { hasText: 'Songhai' }).first();
  await expect(card).toBeVisible();
  await expect(card.locator('.album-play')).toContainText('Play');
  const artist = card.locator('.album-artist');
  await expect(artist.locator('.artist-link')).toHaveText([
    'Ketama',
    'Toumani Diabaté',
    'Danny Thompson',
  ]);
  await artist.locator('.artist-link', { hasText: 'Toumani Diabaté' }).click();
  await expect(page.locator('#search')).toHaveValue('artist:"Toumani Diabaté"');
  await expectSummaryFor(page, { q: 'artist:"Toumani Diabaté"' });

  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await openAlbum(page, 'Abbey Road');
  await expect(page.locator('.dialog-title')).toHaveText('Abbey Road');
  await expect(page.locator('.dialog-artist')).toHaveText('The Beatles');

  // Details use the header's full-width row instead of the title column.
  const details = page.locator(
    '#album-dialog .dialog-header > .dialog-details',
  );
  await expect(details).toHaveCount(1);
  for (const name of [
    '.dialog-meta',
    '.dialog-added',
    '.dialog-comments',
    '.dialog-genres',
    '.dialog-actions',
  ]) {
    await expect(details.locator(`:scope > ${name}`)).toHaveCount(1);
  }
  await expect(
    page.locator('#album-dialog .dialog-heading > .dialog-genres'),
  ).toHaveCount(0);
  await expect(
    page.locator('#album-dialog .dialog-heading > .dialog-meta'),
  ).toBeVisible();
  await expect(
    page.locator('#album-dialog .dialog-details > .dialog-meta'),
  ).toBeHidden();

  await expect(page.locator('.dialog-genres .chip')).toHaveText(['Rock', 'Pop']);
  await expect(page.locator('#album-dialog .dialog-play')).toContainText(
    'Play',
  );
  await expect(page.locator('.source-heading')).toHaveCount(0);
  await expect(
    page.locator('#album-dialog .track-filter-option'),
  ).toHaveCount(0);
  await expect(
    page.locator('#album-dialog .dialog-track-tools'),
  ).toHaveCount(0);

  const comeTogether = page
    .locator('.track-row', { hasText: 'Come Together' })
    .first();
  await expect(comeTogether.locator('.composer-link')).toHaveText([
    'John Lennon',
    'Paul McCartney',
  ]);

  const guitar = page.locator('.track-row', {
    hasText: 'While My Guitar Gently Weeps',
  });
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
  await expect(
    page
      .locator('.track-row', { hasText: "Maxwell's Silver Hammer" })
      .locator('.track-composer'),
  ).toHaveText('Composer The Beatles');

  await comeTogether
    .locator('.composer-link', { hasText: 'John Lennon' })
    .click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('composer:"John Lennon"');
  await expectSummaryFor(page, { q: 'composer:"John Lennon"' });
});

test('album dialog track Play follows the duration and composer lines always render', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await openAlbum(page, 'Abbey Road');

  const row = page
    .locator('#album-dialog .track-row', { hasText: 'Come Together' })
    .first();
  await expect(
    row.locator('.track-actions > .track-duration + .track-play'),
  ).toHaveCount(1);
  await expect(row.locator('.track-title-row .track-play')).toHaveCount(0);

  // A composer matching the artist is still shown.
  await expect(
    page
      .locator('#album-dialog .track-row', { hasText: "Maxwell's Silver Hammer" })
      .locator('.track-composer'),
  ).toHaveText('Composer The Beatles');
});

test('album dialog deduplicates comments and lists artwork PDFs', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await openAlbum(page, 'Abbey Road');

  const comments = page.locator('#album-dialog .dialog-comments');
  await expect(comments).toBeVisible();
  const commentTexts = await comments
    .locator('.dialog-comment')
    .allTextContents();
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
  await expect(pills.nth(0)).toHaveAttribute('target', '_blank');

  await page.goto(`/?q=${encodeURIComponent('album:songhai')}`);
  await openAlbum(page, 'Songhai');
  await expect(page.locator('#album-dialog .dialog-comments')).toHaveCount(0);

  await page.goto(`/?q=${encodeURIComponent('album:"kind of blue"')}`);
  await openAlbum(page, 'Kind of Blue');
  await expect(page.locator('#album-dialog .dialog-artwork')).toHaveCount(0);
});

test('series pills on cards and in the dialog activate the series facet', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"Blue Train"')}`);
  const card = page.locator('.album-card').filter({
    has: page.locator('.album-title', { hasText: 'Blue Train' }),
  });
  await expect(
    card.locator('.album-genres .chip:not(.chip-more)').last(),
  ).toHaveClass(/chip-serie/);
  const serieChip = card.locator('.album-genres .chip-serie', {
    hasText: 'Blue Note',
  });
  await serieChip.click();
  const serieQuery = 'album:"Blue Train" AND serie:"Blue Note"';
  await expect(page.locator('#search')).toHaveValue(serieQuery);
  await expectSummaryFor(page, { q: serieQuery });
  await expect(
    page.locator('#active-filters .chip', { hasText: 'serie:"Blue Note"' }),
  ).toBeVisible();
  await expect(serieChip).toHaveAttribute('aria-pressed', 'true');
  await expect(serieChip).toHaveClass(/is-active/);

  await page.goto(`/?q=${encodeURIComponent('album:"Blue Train"')}`);
  await openAlbum(page, 'Blue Train {Blue Note}');
  const tagRow = page.locator('#album-dialog .dialog-details > .dialog-genres');
  await expect(tagRow).toHaveCount(1);
  await expect(tagRow.locator('.chip')).toHaveText([
    'Jazz',
    'USA',
    'Blue Note',
  ]);
  await tagRow.locator('.chip-serie', { hasText: 'Blue Note' }).click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expectSummaryFor(page, { q: serieQuery });

  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await expect(page.locator('.album-card .chip-serie')).toHaveCount(0);
  await openAlbum(page, 'Abbey Road');
  await expect(page.locator('#album-dialog .chip-serie')).toHaveCount(0);
});

test('genre and region pills on cards and in the dialog activate filters', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('artist:getz')}`);
  const card = page
    .locator('.album-card', { hasText: 'Getz/Gilberto' })
    .first();
  await card.locator('.chip-region', { hasText: 'Brazil' }).click();
  const regionQuery = 'artist:getz AND region:"Brazil"';
  await expect(page.locator('#search')).toHaveValue(regionQuery);
  await expectSummaryFor(page, { q: regionQuery });
  await expect(
    page.locator('#active-filters .chip', { hasText: 'region:"Brazil"' }),
  ).toBeVisible();

  await page.goto(`/?q=${encodeURIComponent('artist:getz')}`);
  await page
    .locator('.album-card', { hasText: 'Getz/Gilberto' })
    .first()
    .locator('.chip-small', { hasText: 'Jazz' })
    .click();
  const genreQuery = 'artist:getz AND genre:"Jazz"';
  await expect(page.locator('#search')).toHaveValue(genreQuery);
  await expectSummaryFor(page, { q: genreQuery });
  await expect(
    page.locator('#active-filters .chip', { hasText: 'genre:"Jazz"' }),
  ).toBeVisible();

  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await openAlbum(page, 'Abbey Road');
  await page.locator('.dialog-genres .chip', { hasText: 'Rock' }).click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  const dialogGenreQuery = 'album:"abbey road" AND genre:"Rock"';
  await expect(page.locator('#search')).toHaveValue(dialogGenreQuery);
  await expectSummaryFor(page, { q: dialogGenreQuery });

  await page.goto(`/?q=${encodeURIComponent('artist:getz')}`);
  await openAlbum(page, 'Getz/Gilberto');
  const tagRow = page.locator('#album-dialog .dialog-details > .dialog-genres');
  await expect(tagRow.locator('.chip')).toHaveText([
    'Jazz',
    'Bossa Nova',
    'Brazil',
  ]);
  await tagRow.locator('.chip-region', { hasText: 'Brazil' }).click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expectSummaryFor(page, { q: 'artist:getz AND region:"Brazil"' });
});

test('track-specific tags use their own cell and stack on mobile', async ({
  page,
}) => {
  await page.goto(
    `/?q=${encodeURIComponent('album:"Putumayo - Family Gathering"')}`,
  );
  await openAlbum(page, 'Putumayo - Family Gathering');
  await expect(
    page.locator('#album-dialog .dialog-details > .dialog-genres .chip'),
  ).toHaveText(['Folk', 'Iceland', 'Denmark']);

  const icelandic = page.locator('#album-dialog .track-row', {
    hasText: 'Icelandic Track',
  });
  const tags = icelandic.locator('.track-tags');
  await expect(tags.locator('.chip')).toHaveText(['Iceland']);
  const tagParentClass = await tags.evaluate(
    (node) => node.parentElement?.className ?? '',
  );
  expect(tagParentClass).toContain('track-row');
  expect(tagParentClass).not.toContain('track-main');
  await expect(
    page
      .locator('#album-dialog .track-row', { hasText: 'Nordic Track' })
      .locator('.track-tags .chip'),
  ).toHaveText(['Denmark']);
  await expect(
    page
      .locator('#album-dialog .track-row', { hasText: 'Other Track' })
      .locator('.track-tags'),
  ).toHaveCount(0);

  // Mobile keeps the tags visible in the track row and moves metadata into
  // the full-width details row.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(tags).toBeVisible();
  await expect(
    page.locator('#album-dialog .track-row .track-duration').first(),
  ).toBeVisible();
  await expect(
    page.locator('#album-dialog .dialog-heading > .dialog-meta'),
  ).toBeHidden();
  await expect(
    page.locator('#album-dialog .dialog-details > .dialog-meta'),
  ).toBeVisible();
});

test('Back and Forward restore album dialogs and dialog searches', async ({
  page,
}) => {
  await page.goto('/');
  await submitSearch(page, 'album:"abbey road"');
  await expectSummaryFor(page, { q: 'album:"abbey road"' });
  await openAlbum(page, 'Abbey Road');

  await page.goBack();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('album:"abbey road"');

  await page.goForward();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('.dialog-title')).toHaveText('Abbey Road');

  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  // Closing consumes the album history entry with its own history.back();
  // wait for that navigation before issuing another Back.
  await expect
    .poll(() => page.evaluate(() => window.history.state?.album ?? null))
    .toBeNull();
  await page.goBack();
  await expect(page.locator('#search')).toHaveValue('');
  await expectSummaryFor(page);

  // Back from a dialog search reopens the dialog.
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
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
  const login = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(login.ok()).toBeTruthy();

  await page.goto(
    `/?q=${encodeURIComponent('composer:"George Harrison"')}`,
  );
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');

  // The filter strip sits between the header and the track list, not inside
  // the header.
  const trackTools = page.locator('#album-dialog .dialog-track-tools');
  await expect(trackTools).toHaveCount(1);
  await expect(
    page.locator('#album-dialog .dialog-header .dialog-track-filter'),
  ).toHaveCount(0);
  const toolSiblings = await trackTools.evaluate((element) => ({
    previous: element.previousElementSibling?.className ?? '',
    next: element.nextElementSibling?.className ?? '',
  }));
  expect(toolSiblings.previous).toContain('dialog-header');
  expect(toolSiblings.next).toContain('dialog-body');

  await expect(
    page.locator('.track-filter-option', { hasText: 'Matching tracks' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.dialog-track-summary')).toHaveText(
    'Showing 2 of 5 tracks matching this search',
  );
  await expect(page.locator('#album-dialog .track-title')).toHaveText([
    'Something',
    'While My Guitar Gently Weeps',
  ]);
  await expect(page.locator('#album-dialog .dialog-play')).toHaveAttribute(
    'href',
    /q=composer%3A%22George%20Harrison%22/,
  );

  await page
    .locator('.track-filter-option', { hasText: 'Show all' })
    .click();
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

test('matching tracks view shows disc headings on a multi-disc album', async ({
  page,
}) => {
  const baseTrack = {
    artist: 'The Beatles',
    artists: ['The Beatles'],
    albumArtist: 'The Beatles',
    composer: 'George Harrison',
    composers: ['George Harrison'],
    genre: 'Rock',
    genres: ['Rock'],
    regions: [],
    year: 1969,
    duration: 200,
    bitrate: 320000,
    frequency: 44100,
    playable: true,
    sourceLabel: null,
  };
  await page.route(/\/api\/albums\/[^/]+\/tracks(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        album: 'Abbey Road',
        artist: 'The Beatles',
        tracks: [
          {
            ...baseTrack,
            id: 1,
            title: 'Disc 1 Track',
            matches: false,
            track: 1,
            disc: 1,
          },
          {
            ...baseTrack,
            id: 2,
            title: 'Disc 2 Track',
            matches: true,
            track: 1,
            disc: 2,
          },
        ],
      },
    }),
  );
  await page.goto(`/?q=${encodeURIComponent('composer:"George Harrison"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');

  // Matching tracks are all from disc 2, but the album has two discs so its
  // heading is shown.
  await expect(page.locator('#album-dialog .disc-heading')).toHaveText([
    'Disc 2',
  ]);
  await expect(page.locator('#album-dialog .track-title')).toHaveText([
    'Disc 2 Track',
  ]);

  await page
    .locator('.track-filter-option', { hasText: 'Show all' })
    .click();
  await expect(page.locator('#album-dialog .disc-heading')).toHaveText([
    'Disc 1',
    'Disc 2',
  ]);

  await page
    .locator('.track-filter-option', { hasText: 'Matching tracks' })
    .click();
  await expect(page.locator('#album-dialog .disc-heading')).toHaveText([
    'Disc 2',
  ]);
});

test('album dialog uses source labels as headings and falls back to Disc N', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"bonus tracks"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');

  // Matching tracks are the labeled source only, but the album has two
  // sections so its label heading stays visible.
  await expect(page.locator('#album-dialog .disc-heading')).toHaveText([
    'Bonus Tracks',
  ]);
  await expect(page.locator('#album-dialog .track-title')).toHaveText([
    'Come Together (Take 1)',
  ]);

  await page
    .locator('.track-filter-option', { hasText: 'Show all' })
    .click();
  // The unlabeled main album keeps its disc heading; the bonus source shares
  // disc number 1 but stays separate under its label.
  await expect(page.locator('#album-dialog .disc-heading')).toHaveText([
    'Disc 1',
    'Bonus Tracks',
  ]);
  await expect(page.locator('#album-dialog .track-title')).toHaveText([
    'Come Together',
    'Something',
    'While My Guitar Gently Weeps',
    "Maxwell's Silver Hammer",
    'Come Together (Take 1)',
  ]);
});

test('per-disc covers appear before disc headings and open the disc lightbox', async ({
  page,
}) => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
    'base64',
  );
  const baseTrack = {
    artist: 'The Beatles',
    artists: ['The Beatles'],
    albumArtist: 'The Beatles',
    composer: 'George Harrison',
    composers: ['George Harrison'],
    genre: 'Rock',
    genres: ['Rock'],
    regions: [],
    year: 1969,
    duration: 200,
    bitrate: 320000,
    frequency: 44100,
    playable: true,
  };
  await page.route(
    /\/api\/albums\/[^/]+\/tracks(?:\?.*)?$/,
    (route) =>
      route.fulfill({
        json: {
          album: 'Abbey Road',
          artist: 'The Beatles',
          tracks: [
            {
              ...baseTrack,
              id: 1,
              title: 'Disc One',
              matches: true,
              track: 1,
              disc: 1,
              sourceLabel: 'CD01 1981',
              discCoverKey: 'key-1',
            },
            {
              ...baseTrack,
              id: 2,
              title: 'Disc Two',
              matches: false,
              track: 1,
              disc: 2,
              sourceLabel: 'CD02 1982',
              discCoverKey: 'key-2',
            },
          ],
        },
      }),
  );
  await page.route(
    /\/api\/albums\/[^/]+\/cover(?:\/original)?\?disc=key-1$/,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: png,
      }),
  );
  await page.route(
    /\/api\/albums\/[^/]+\/cover\?disc=key-2$/,
    (route) => route.fulfill({ status: 404 }),
  );

  await page.goto(`/?q=${encodeURIComponent('composer:"George Harrison"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await openAlbum(page, 'Abbey Road');

  await expect(page.locator('#album-dialog .disc-heading')).toHaveText([
    'CD01 1981',
  ]);
  const cover = page.locator('#album-dialog .disc-cover-button');
  await expect(cover).toHaveCount(1);
  await expect(cover).toBeVisible();
  await expect(cover).toHaveAttribute('aria-label', 'View CD01 1981 cover');
  await cover.click();

  const lightbox = page.locator('#cover-lightbox');
  await expect(lightbox).toBeVisible();
  await expect(page.locator('#cover-lightbox-title')).toHaveText(
    'Abbey Road — CD01 1981',
  );
  await expect(page.locator('#cover-lightbox-image')).toHaveAttribute(
    'src',
    /\/cover\/original\?disc=key-1$/,
  );
  await page.locator('#cover-lightbox-close').click();
  await expect(lightbox).toBeHidden();

  await page
    .locator('.track-filter-option', { hasText: 'Show all' })
    .click();
  await expect(page.locator('#album-dialog .disc-heading')).toHaveText([
    'CD01 1981',
    'CD02 1982',
  ]);
  // The second disc has no distinct cover file, so its thumbnail is omitted.
  await expect(page.locator('#album-dialog .disc-cover-button')).toHaveCount(1);
});
