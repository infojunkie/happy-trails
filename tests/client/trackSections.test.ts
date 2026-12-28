import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTrackSections,
  sectionCoverKey,
} from '../../src/client/trackSections.js';
import type { Track } from '../../src/shared/types.js';

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Artist',
    artists: ['Artist'],
    albumArtist: 'Artist',
    composer: null,
    composers: [],
    matches: true,
    discCoverKey: null,
    genre: null,
    genres: [],
    regions: [],
    year: 2000,
    track: id,
    disc: null,
    sourceLabel: null,
    duration: 200,
    bitrate: null,
    frequency: null,
    playable: true,
    ...overrides,
  };
}

function shape(sections: ReturnType<typeof buildTrackSections>) {
  return sections.map((section) =>
    section.kind === 'disc'
      ? {
          kind: 'disc',
          disc: section.disc,
          ids: section.tracks.map((item) => item.id),
        }
      : {
          kind: 'label',
          label: section.label,
          discs: section.discs.map((group) => ({
            disc: group.disc,
            ids: group.tracks.map((item) => item.id),
          })),
        },
  );
}

test('unlabeled tracks group and sort by disc number', () => {
  const sections = buildTrackSections([
    track(1, { disc: 2 }),
    track(2, { disc: 1 }),
    track(3, { disc: 1 }),
    track(4, { disc: 2 }),
  ]);
  assert.deepEqual(shape(sections), [
    { kind: 'disc', disc: 1, ids: [2, 3] },
    { kind: 'disc', disc: 2, ids: [1, 4] },
  ]);
});

test('source labels become separate sections sorted naturally', () => {
  const sections = buildTrackSections([
    track(1, { disc: 2, sourceLabel: 'CD10 1990' }),
    track(2, { disc: 1, sourceLabel: 'CD2 1982' }),
    track(3, { disc: 2, sourceLabel: 'CD2 1982' }),
  ]);
  assert.deepEqual(shape(sections), [
    {
      kind: 'label',
      label: 'CD2 1982',
      discs: [
        { disc: 1, ids: [2] },
        { disc: 2, ids: [3] },
      ],
    },
    {
      kind: 'label',
      label: 'CD10 1990',
      discs: [{ disc: 2, ids: [1] }],
    },
  ]);
});

test('labeled tracks stay separate when disc numbers collide', () => {
  const sections = buildTrackSections([
    track(1, { disc: 1, sourceLabel: null }),
    track(2, { disc: 1, sourceLabel: 'Bonus Tracks' }),
    track(3, { disc: 2, sourceLabel: null }),
  ]);
  assert.deepEqual(shape(sections), [
    { kind: 'disc', disc: 1, ids: [1] },
    { kind: 'disc', disc: 2, ids: [3] },
    {
      kind: 'label',
      label: 'Bonus Tracks',
      discs: [{ disc: 1, ids: [2] }],
    },
  ]);
});

test('blank labels and labels on malformed objects fall back to disc headings', () => {
  const malformed = track(3, { disc: 2 });
  delete (malformed as Partial<Track>).sourceLabel;
  const sections = buildTrackSections([
    track(1, { disc: 1, sourceLabel: '   ' }),
    track(2, { disc: 1, sourceLabel: '' }),
    malformed,
  ]);
  assert.deepEqual(shape(sections), [
    { kind: 'disc', disc: 1, ids: [1, 2] },
    { kind: 'disc', disc: 2, ids: [3] },
  ]);
});

test('sectionCoverKey requires every track to share one non-empty key', () => {
  assert.equal(sectionCoverKey([]), null);
  assert.equal(sectionCoverKey([track(1, { discCoverKey: 'a' })]), 'a');
  assert.equal(
    sectionCoverKey([
      track(1, { discCoverKey: 'a' }),
      track(2, { discCoverKey: 'a' }),
    ]),
    'a',
  );
  assert.equal(
    sectionCoverKey([
      track(1, { discCoverKey: 'a' }),
      track(2, { discCoverKey: 'b' }),
    ]),
    null,
  );
  assert.equal(
    sectionCoverKey([
      track(1, { discCoverKey: 'a' }),
      track(2, { discCoverKey: null }),
    ]),
    null,
  );
});
