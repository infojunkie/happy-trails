import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPages, type PageResult } from '../../src/client/pageLoader.js';

function pager<T>(
  all: readonly T[],
  options: { total?: number; version?: number } = {},
) {
  const offsets: number[] = [];
  const fetchPage = async (
    offset: number,
    limit: number,
  ): Promise<PageResult<T>> => {
    offsets.push(offset);
    return {
      items: all.slice(offset, offset + limit),
      total: options.total ?? all.length,
      version: options.version,
    };
  };
  return { fetchPage, offsets };
}

test('loadPages restores the previously loaded page count', async () => {
  const all = Array.from({ length: 20 }, (_, index) => index);
  const { fetchPage, offsets } = pager(all, { version: 7 });

  const result = await loadPages(fetchPage, { pageSize: 3, target: 9 });

  assert.deepEqual(result.items, all.slice(0, 9));
  assert.equal(result.total, 20);
  assert.equal(result.version, 7);
  assert.deepEqual(offsets, [0, 3, 6]);
});

test('loadPages fetches one page when nothing was previously loaded', async () => {
  const all = [1, 2, 3, 4];
  const { fetchPage, offsets } = pager(all);

  const result = await loadPages(fetchPage, { pageSize: 2, target: 0 });

  assert.deepEqual(result.items, [1, 2]);
  assert.deepEqual(offsets, [0]);
});

test('loadPages stops when the list shrinks below the target', async () => {
  const all = Array.from({ length: 5 }, (_, index) => index);
  const { fetchPage, offsets } = pager(all);

  const result = await loadPages(fetchPage, { pageSize: 2, target: 10 });

  assert.deepEqual(result.items, all);
  assert.equal(result.total, 5);
  assert.deepEqual(offsets, [0, 2, 4]);
});

test('loadPages handles an empty result with one request', async () => {
  const { fetchPage, offsets } = pager([]);

  const result = await loadPages(fetchPage, { pageSize: 4, target: 8 });

  assert.deepEqual(result.items, []);
  assert.equal(result.total, 0);
  assert.deepEqual(offsets, [0]);
});

test('loadPages stops when a page comes back empty despite total', async () => {
  const offsets: number[] = [];
  const fetchPage = async (offset: number): Promise<PageResult<number>> => {
    offsets.push(offset);
    return { items: [], total: 100 };
  };

  const result = await loadPages(fetchPage, { pageSize: 2, target: 6 });

  assert.deepEqual(result.items, []);
  assert.deepEqual(offsets, [0]);
});

test('loadPages rejects when aborted', async () => {
  const controller = new AbortController();
  const all = Array.from({ length: 10 }, (_, index) => index);
  const offsets: number[] = [];
  const fetchPage = async (
    offset: number,
    limit: number,
  ): Promise<PageResult<number>> => {
    offsets.push(offset);
    if (offsets.length === 1) controller.abort();
    return { items: all.slice(offset, offset + limit), total: all.length };
  };

  await assert.rejects(
    loadPages(fetchPage, {
      pageSize: 2,
      target: 6,
      signal: controller.signal,
    }),
    (error: unknown) => (error as { name?: string }).name === 'AbortError',
  );
  assert.deepEqual(offsets, [0]);
});
