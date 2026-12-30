import assert from 'node:assert/strict';
import test from 'node:test';
import type { CoverflowItem } from '@northstarxyzz/coverflow';
import {
  applyCoverflowItems,
  uniqueCoverflowItems,
} from '../../src/client/coverflowItems.js';

function item(id: string, title = id): CoverflowItem {
  return { id, title };
}

function fakeFlow(initial: readonly CoverflowItem[]) {
  let items = [...initial];
  let rejectAll = false;
  const calls: CoverflowItem[][] = [];
  return {
    get items() {
      return items;
    },
    get calls() {
      return calls;
    },
    rejectAll(value: boolean) {
      rejectAll = value;
    },
    setItems(next: readonly CoverflowItem[]) {
      calls.push([...next]);
      if (rejectAll) throw new Error('Coverflow unavailable');
      const ids = new Set<string>();
      for (const candidate of next) {
        if (!candidate.id.trim() || !candidate.title.trim()) {
          throw new TypeError('Each cover needs a non-empty id and title.');
        }
        if (ids.has(candidate.id)) {
          throw new TypeError(`Duplicate cover ID: ${candidate.id}`);
        }
        ids.add(candidate.id);
      }
      items = [...next];
    },
  };
}

test('uniqueCoverflowItems drops duplicates and invalid entries in order', () => {
  const unique = uniqueCoverflowItems([
    item('a'),
    item('b'),
    item('a'),
    item('', 'empty id'),
    item('c', '   '),
    item('d'),
  ]);
  assert.deepEqual(unique, [item('a'), item('b'), item('d')]);
});

test('applyCoverflowItems deduplicates repeated IDs without reporting an error', () => {
  const flow = fakeFlow([item('first')]);
  const errors: unknown[] = [];

  const applied = applyCoverflowItems(
    flow,
    [item('a'), item('b'), item('a'), item('c')],
    (error) => errors.push(error),
  );

  assert.deepEqual(applied, [item('a'), item('b'), item('c')]);
  assert.equal(errors.length, 0);
  // First call rejected without replacing the live list; the retry replaced it.
  assert.equal(flow.calls.length, 2);
  assert.deepEqual(flow.items, [item('a'), item('b'), item('c')]);
});

test('applyCoverflowItems reports invalid items and retries with valid ones', () => {
  const flow = fakeFlow([item('first')]);
  const errors: unknown[] = [];

  const applied = applyCoverflowItems(
    flow,
    [item('a'), item('', 'empty id'), item('b')],
    (error) => errors.push(error),
  );

  assert.deepEqual(applied, [item('a'), item('b')]);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /non-empty id and title/);
  assert.deepEqual(flow.items, [item('a'), item('b')]);
});

test('applyCoverflowItems keeps the previous items when both attempts fail', () => {
  const flow = fakeFlow([item('first')]);
  flow.rejectAll(true);
  const errors: unknown[] = [];

  const applied = applyCoverflowItems(
    flow,
    [item('a'), item('b')],
    (error) => errors.push(error),
  );

  assert.equal(applied, null);
  assert.equal(errors.length, 1);
  assert.deepEqual(flow.items, [item('first')]);
});
