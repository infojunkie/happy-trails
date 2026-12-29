import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import {
  albumFolderPathFor,
  ArtworkService,
  comparePdfEntries,
  comparePdfNames,
  isPdfFilename,
  isPdfRelativePath,
  pdfEntryFor,
  pdfLabelFor,
  shareFolderPathFor,
} from '../../src/server/artwork.js';
import type { DsmClient } from '../../src/server/dsm.js';

test('albumFolderPathFor maps volume paths to FileStation share folders', () => {
  assert.equal(
    albumFolderPathFor(
      '/volume1/music/AUDIO/ALBUMS/E/Elvis Presley - (2015) The Complete 1954-1962 U.S.A. Singles/1-14 My Baby Left Me.flac',
    ),
    '/music/AUDIO/ALBUMS/E/Elvis Presley - (2015) The Complete 1954-1962 U.S.A. Singles',
  );
  assert.equal(
    albumFolderPathFor('/volume2/media/Artist/Album/01.flac'),
    '/media/Artist/Album',
  );
  assert.equal(
    albumFolderPathFor('/music/Artist/Album/01.flac'),
    '/music/Artist/Album',
  );
  assert.equal(
    albumFolderPathFor('\\volume1\\music\\Artist\\Album\\01.flac'),
    '/music/Artist/Album',
  );
});

test('albumFolderPathFor rejects paths without an album folder', () => {
  assert.equal(albumFolderPathFor(''), null);
  assert.equal(albumFolderPathFor('relative/Album/01.flac'), null);
  assert.equal(albumFolderPathFor('/volume1'), null);
  assert.equal(albumFolderPathFor('/volume1/music'), null);
  assert.equal(albumFolderPathFor('/volume1/music/'), null);
});

test('pdfLabelFor strips only the final extension', () => {
  assert.equal(pdfLabelFor('Artwork.pdf'), 'Artwork');
  assert.equal(pdfLabelFor('Booklet.PDF'), 'Booklet');
  assert.equal(pdfLabelFor('Booklet.v2.pdf'), 'Booklet.v2');
  assert.equal(pdfLabelFor('My Booklet — 2024.pdf'), 'My Booklet — 2024');
});

test('isPdfFilename accepts only single-segment PDF filenames', () => {
  assert.equal(isPdfFilename('Artwork.pdf'), true);
  assert.equal(isPdfFilename('Booklet.PDF'), true);
  assert.equal(isPdfFilename('Booklet.v2.pdf'), true);
  assert.equal(isPdfFilename('Artwork.jpg'), false);
  assert.equal(isPdfFilename('.pdf'), false);
  assert.equal(isPdfFilename('notes.pdf.txt'), false);
  assert.equal(isPdfFilename('folder/Artwork.pdf'), false);
  assert.equal(isPdfFilename('folder\\Artwork.pdf'), false);
  assert.equal(isPdfFilename('../Artwork.pdf'), false);
  assert.equal(isPdfFilename('Artwork.pdf\0.png'), false);
});

test('comparePdfNames sorts naturally and case-insensitively', () => {
  const sorted = ['Booklet 10.pdf', 'artwork.pdf', 'Booklet 2.pdf'].sort(
    comparePdfNames,
  );
  assert.deepEqual(sorted, [
    'artwork.pdf',
    'Booklet 2.pdf',
    'Booklet 10.pdf',
  ]);
});

test('PDF helpers build prefixed labels and sort root PDFs first', () => {
  assert.equal(isPdfRelativePath('Artwork.pdf'), true);
  assert.equal(isPdfRelativePath('CD2/Booklet.pdf'), true);
  assert.equal(isPdfRelativePath('CD2/Scans/Notes.pdf'), true);
  assert.equal(isPdfRelativePath('../Booklet.pdf'), false);
  assert.equal(isPdfRelativePath('CD2/../Booklet.pdf'), false);
  assert.equal(isPdfRelativePath('/CD2/Booklet.pdf'), false);
  assert.equal(isPdfRelativePath('CD2/Booklet.jpg'), false);

  assert.deepEqual(pdfEntryFor('Artwork.pdf'), {
    name: 'Artwork.pdf',
    label: 'Artwork',
  });
  assert.deepEqual(pdfEntryFor('CD2/Booklet.pdf'), {
    name: 'CD2/Booklet.pdf',
    label: 'CD2 — Booklet',
  });
  assert.deepEqual(pdfEntryFor('CD2/Scans/Notes.pdf'), {
    name: 'CD2/Scans/Notes.pdf',
    label: 'CD2/Scans — Notes',
  });

  const sorted = [
    pdfEntryFor('CD2/Scans/Notes.pdf'),
    pdfEntryFor('CD2/Booklet.pdf'),
    pdfEntryFor('Zeta.pdf'),
    pdfEntryFor('Artwork.pdf'),
  ].sort(comparePdfEntries);
  assert.deepEqual(
    sorted.map((entry) => entry.label),
    ['Artwork', 'Zeta', 'CD2 — Booklet', 'CD2/Scans — Notes'],
  );
  assert.equal(
    shareFolderPathFor('/volume1/music/Box'),
    '/music/Box',
  );
});

test('ArtworkService lists PDFs recursively and finds folder covers', async () => {
  const dirs = new Map<string, Array<{ name: string; isdir: boolean }>>([
    [
      '/music/Box',
      [
        { name: 'Artwork.pdf', isdir: false },
        { name: 'Folder.jpg', isdir: false },
        { name: 'CD2', isdir: true },
        { name: 'CD1', isdir: true },
      ],
    ],
    [
      '/music/Box/CD1',
      [{ name: 'Extra.pdf', isdir: false }],
    ],
    [
      '/music/Box/CD2',
      [
        { name: 'Booklet.pdf', isdir: false },
        { name: 'Scans', isdir: true },
      ],
    ],
    [
      '/music/Box/CD2/Scans',
      [{ name: 'Notes.pdf', isdir: false }],
    ],
  ]);
  const opened: string[] = [];
  const fake = {
    async listFiles(folder: string) {
      return dirs.get(folder) ?? [];
    },
    async openFile(path: string) {
      opened.push(path);
      return {
        stream: Readable.from(Buffer.from('img')),
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      };
    },
  } as unknown as DsmClient;

  const service = new ArtworkService(fake);
  const pdfs = await service.listArtworks('/volume1/music/Box/track.flac');
  assert.deepEqual(pdfs, [
    { name: 'Artwork.pdf', label: 'Artwork' },
    { name: 'CD1/Extra.pdf', label: 'CD1 — Extra' },
    { name: 'CD2/Booklet.pdf', label: 'CD2 — Booklet' },
    { name: 'CD2/Scans/Notes.pdf', label: 'CD2/Scans — Notes' },
  ]);

  // The cover lookup uses one folder listing rather than trying names one by one.
  await service.openOriginalCover('/volume1/music/Box/track.flac');
  assert.deepEqual(opened, ['/music/Box/Folder.jpg']);

  await service.openArtwork('/volume1/music/Box/track.flac', 'CD2/Booklet.pdf');
  assert.deepEqual(opened.at(-1), '/music/Box/CD2/Booklet.pdf');

  assert.equal(
    await service.originalCoverFile('/volume1/music/Box/CD2/01.flac'),
    null,
  );
  assert.equal(
    await service.originalCoverFile('/volume1/music/Box/track.flac'),
    '/music/Box/Folder.jpg',
  );
  assert.equal(
    await service.coverFilesEqual(
      '/music/Box/Folder.jpg',
      '/music/Box/Folder.jpg',
    ),
    true,
  );
});
