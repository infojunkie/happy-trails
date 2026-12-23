import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_RANK,
  MIN_RANK,
  RANK_STEP,
  RankInvariantError,
  RankOverflowError,
  RankRebalanceLimitError,
  seedSparseRanks,
  SparseRankFamily,
  type RankKind,
} from '../../src/server/ranks.js';
import { foldAlnum } from '../../src/shared/text.js';

const collator = new Intl.Collator('en', {
  sensitivity: 'base',
  numeric: true,
});

function compareText(left: string, right: string): number {
  return (
    collator.compare(left, right) ||
    (left < right ? -1 : left > right ? 1 : 0)
  );
}

function normalizeFor(kind: RankKind): (value: string) => string {
  return kind === 'album_key' ? (value) => value : foldAlnum;
}

function familyFromValues(
  kind: RankKind,
  values: string[],
  options: { step?: number; maxRebalanceGroups?: number } = {},
): SparseRankFamily {
  const seed = seedSparseRanks(kind, values, options.step);
  const rows = seed.rows.map((row) => ({
    foldKey: row.foldKey,
    rank: row.rank,
  }));
  return new SparseRankFamily(kind, rows, options);
}

function assertOrderMatchesDense(
  family: SparseRankFamily,
  activeValues: Iterable<string>,
  kind: RankKind,
): void {
  const normalize = normalizeFor(kind);
  const entries = [...new Set(activeValues)].map((value) => {
    const rank = family.rankOf(value);
    assert.notEqual(rank, undefined, `missing rank for ${JSON.stringify(value)}`);
    return { value, key: normalize(value), rank: rank as number };
  });
  entries.sort(
    (left, right) =>
      compareText(left.key, right.key) ||
      compareText(left.value, right.value),
  );
  for (let index = 1; index < entries.length; index += 1) {
    const previous = entries[index - 1]!;
    const current = entries[index]!;
    const comparison = collator.compare(previous.key, current.key);
    if (comparison === 0) {
      assert.equal(
        current.rank,
        previous.rank,
        `tie mismatch for ${JSON.stringify(previous.value)} and ${JSON.stringify(current.value)}`,
      );
    } else {
      assert.ok(
        current.rank > previous.rank,
        `order mismatch for ${JSON.stringify(previous.value)} (${previous.rank}) -> ${JSON.stringify(current.value)} (${current.rank})`,
      );
    }
  }
}

function applyPlanToRanks(
  initialRows: readonly { foldKey: string; rank: number }[],
  plan: ReturnType<SparseRankFamily['plan']>,
): Map<string, number> {
  const ranks = new Map<string, number>();
  for (const row of initialRows) ranks.set(row.foldKey, row.rank);
  for (const update of plan.rowUpdates) ranks.set(update.foldKey, update.rank);
  for (const row of plan.newRows) ranks.set(row.foldKey, row.rank);
  return ranks;
}

function mulberry32(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('seedSparseRanks preserves collator order and ties with evenly spaced ranks', () => {
  const values = [
    'Björk',
    'BJORK',
    'M',
    '-M-',
    'Vol 1',
    'Vol 01',
    'The Beatles',
    'TheBeatles',
    'Artist 2',
    'Artist 10',
    'Artist 01',
    'Artist 1',
    'Alpha',
    'Zeta',
    '---',
    '',
  ];
  const kind: RankKind = 'album';
  const seed = seedSparseRanks(kind, values);
  assertOrderMatchesDense(
    { rankOf: (value: string) => seed.rankOf(value) } as SparseRankFamily,
    values,
    kind,
  );
  assert.equal(seed.rankOf('Björk'), seed.rankOf('BJORK'));
  assert.equal(seed.rankOf('Vol 1'), seed.rankOf('Vol 01'));
  assert.equal(seed.rankOf('M'), seed.rankOf('-M-'));
  assert.equal(seed.rankOf('Artist 2') > seed.rankOf('Artist 10'), false);

  const ranks = [...new Set(seed.rows.map((row) => row.rank))].sort(
    (left, right) => left - right,
  );
  assert.equal(ranks[0], 0);
  for (let index = 1; index < ranks.length; index += 1) {
    const gap = ranks[index]! - ranks[index - 1]!;
    // Some fold keys collide only by collation (e.g. numeric/letter variants),
    // so the row ranks are spaced by RANK_STEP and duplicate across one group.
    assert.ok(gap === 0 || gap === RANK_STEP);
  }
  assert.equal(new Set(seed.rows.map((row) => row.foldKey)).size, seed.rows.length);
});

test('SparseRankFamily looks up existing values, ties and fold aliases without churn', () => {
  const kind: RankKind = 'album';
  const family = familyFromValues(
    kind,
    ['Alpha', 'Björk', 'Vol 1', 'Zeta'],
    { step: 64 },
  );
  const alpha = family.rankOf('Alpha');
  const bjork = family.rankOf('Björk');
  const vol = family.rankOf('Vol 1');
  const zeta = family.rankOf('Zeta');
  assert.ok(alpha !== undefined && bjork !== undefined && vol !== undefined && zeta !== undefined);

  assert.equal(family.ensure('Alpha'), alpha);
  assert.equal(family.ensure('BJORK'), bjork);
  assert.equal(family.ensure('Vol 01'), vol);
  assert.equal(family.plan().rowUpdates.length, 0);
  assert.deepEqual(
    family.plan().newRows.map((row) => row.foldKey),
    ['vol 01'],
  );

  const plan = family.plan();
  assert.deepEqual(plan.newRows, [{ foldKey: 'vol 01', rank: vol }]);
  assert.deepEqual(plan.rankChanges, []);
  const initial = seedSparseRanks(kind, ['Alpha', 'Björk', 'Vol 1', 'Zeta'], 64)
    .rows.map((row) => ({ foldKey: row.foldKey, rank: row.rank }));
  const model = applyPlanToRanks(initial, plan);
  for (const value of ['Alpha', 'BJORK', 'Vol 01', 'Zeta']) {
    assert.equal(
      model.get(normalizeFor(kind)(value)),
      family.rankOf(value),
    );
  }
});

test('SparseRankFamily allocates before-first, after-last and midpoint ranks', () => {
  const kind: RankKind = 'track_artist';
  const family = familyFromValues(kind, ['Middle'], { step: 100 });
  const middle = family.rankOf('Middle')!;
  const after = family.ensure('Zeta');
  const before = family.ensure('Alpha');
  const between = family.ensure('Middle Extra');
  assert.equal(after, middle + 100);
  assert.equal(before, middle - 100);
  assert.ok(between > middle && between < after);
  assertOrderMatchesDense(
    family,
    ['Alpha', 'Middle', 'Middle Extra', 'Zeta'],
    kind,
  );
  assert.equal(family.rebalanceCount, 0);

  const empty = new SparseRankFamily(kind, []);
  assert.equal(empty.ensure('First'), 0);
  assert.equal(empty.ensure('Second'), RANK_STEP);
});

test('a collision triggers a local rebalance and reports exact rank changes', () => {
  const keys: string[] = [];
  const rows: Array<{ foldKey: string; rank: number }> = [];
  for (let index = 0; index < 200; index += 1) {
    const key = `k${String(index).padStart(4, '0')}`;
    keys.push(key);
    let rank = index * 1000;
    if (index === 100) rank = 100_000;
    if (index === 101) rank = 100_001;
    rows.push({ foldKey: key, rank });
  }
  const family = new SparseRankFamily('album_key', rows);
  const farBefore = family.rankOf('k0000');
  const farAfter = family.rankOf('k0199');

  const inserted = family.ensure('k0100a');
  assert.ok(family.rebalanceCount >= 1);
  assert.ok(inserted > family.rankOf('k0100')!);
  assert.ok(inserted < family.rankOf('k0101')!);
  assert.equal(family.rankOf('k0000'), farBefore);
  assert.equal(family.rankOf('k0199'), farAfter);

  const plan = family.plan();
  assert.ok(plan.rankChanges.length > 0);
  assert.ok(plan.rowUpdates.length > 0);
  assert.ok(plan.newRows.some((row) => row.foldKey === 'k0100a' && row.rank === inserted));
  assertOrderMatchesDense(
    family,
    [...keys, 'k0100a'],
    'album_key',
  );
  const model = applyPlanToRanks(rows, plan);
  for (const key of [...keys, 'k0100a']) {
    assert.equal(model.get(key), family.rankOf(key));
  }
});

test('rebalance expands beyond the initial neighbourhood and respects the window cap', () => {
  const keys: string[] = [];
  const rows: Array<{ foldKey: string; rank: number }> = [];
  for (let index = 0; index < 200; index += 1) {
    const key = `k${String(index).padStart(4, '0')}`;
    keys.push(key);
    let rank: number;
    if (index === 0) rank = -1_000_000;
    else if (index === 199) rank = 2_000_000;
    else rank = 1000 + index;
    rows.push({ foldKey: key, rank });
  }

  const family = new SparseRankFamily('album_key', rows);
  const inserted = family.ensure('k0100a');
  assert.ok(family.rebalanceCount >= 1);
  assert.ok(inserted > family.rankOf('k0100')!);
  assert.ok(inserted < family.rankOf('k0101')!);
  assertOrderMatchesDense(family, [...keys, 'k0100a'], 'album_key');

  const capped = new SparseRankFamily('album_key', rows, {
    maxRebalanceGroups: 8,
  });
  assert.throws(
    () => capped.ensure('k0100a'),
    RankRebalanceLimitError,
  );
});

test('repeated insertions into one gap exhaust it and trigger local rebalances', () => {
  const kind: RankKind = 'album';
  const initial = ['cluster a', 'cluster b'];
  const seed = seedSparseRanks(kind, initial, 16);
  const family = new SparseRankFamily(
    kind,
    seed.rows.map((row) => ({ foldKey: row.foldKey, rank: row.rank })),
    { step: 16 },
  );
  const added: string[] = [];
  for (let index = 1; index <= 100; index += 1) {
    const value = `cluster a${'a'.repeat(index)}`;
    added.push(value);
    family.ensure(value);
  }
  assert.ok(family.rebalanceCount > 0);
  assertOrderMatchesDense(family, [...initial, ...added], kind);
  const plan = family.plan();
  const model = applyPlanToRanks(seed.rows, plan);
  for (const value of [...initial, ...added]) {
    assert.equal(model.get(normalizeFor(kind)(value)), family.rankOf(value));
  }
});

test('rebalance preserves collator-equal aliases sharing one rank', () => {
  const kind: RankKind = 'album';
  const aliases = ['Vol 1', 'Vol 01'];
  const seed = seedSparseRanks(kind, ['Alpha', ...aliases, 'Zeta'], 8);
  const family = new SparseRankFamily(kind, seed.rows, { step: 8 });
  assert.equal(family.rankOf('Vol 1'), family.rankOf('Vol 01'));
  // Put the tie group at rank 0 between tight neighbours so the collision
  // rebalance has to move the whole alias group together.
  const rows = seed.rows.map((row) => ({
    foldKey: row.foldKey,
    rank:
      row.foldKey === foldAlnum('Zeta')
        ? 1
        : row.foldKey === foldAlnum('Alpha')
          ? -1
          : 0,
  }));
  const tight = new SparseRankFamily(kind, rows, { step: 8 });
  assert.equal(tight.rankOf('Vol 1'), 0);
  assert.equal(tight.rankOf('Vol 01'), 0);
  const inserted = tight.ensure('Vol 1 Extra');
  assert.ok(tight.rebalanceCount >= 1);
  assert.ok(inserted > 0);
  assert.equal(family.rankOf('Vol 1'), family.rankOf('Vol 01'));
  assertOrderMatchesDense(
    tight,
    ['Alpha', ...aliases, 'Vol 1 Extra', 'Zeta'],
    kind,
  );
  const plan = tight.plan();
  const movedAliasUpdates = plan.rowUpdates.filter(
    (row) => row.foldKey === 'vol 1' || row.foldKey === 'vol 01',
  );
  assert.ok(movedAliasUpdates.length > 0);
  assert.equal(movedAliasUpdates[0]?.rank, movedAliasUpdates[1]?.rank);
});

test('rank invariants and safe-integer overflow fail explicitly', () => {
  assert.throws(
    () =>
      new SparseRankFamily('album_key', [
        { foldKey: 'a', rank: 10 },
        { foldKey: 'b', rank: 5 },
      ]),
    RankInvariantError,
  );
  assert.throws(
    () =>
      new SparseRankFamily('album_key', [
        { foldKey: 'a', rank: 10 },
        { foldKey: 'b', rank: 10 },
      ]),
    RankInvariantError,
  );
  assert.throws(
    () =>
      new SparseRankFamily('album_key', [{ foldKey: 'm', rank: MAX_RANK }]).ensure(
        'z',
      ),
    RankOverflowError,
  );
  assert.throws(
    () =>
      new SparseRankFamily('album_key', [{ foldKey: 'm', rank: MIN_RANK }]).ensure(
        'a',
      ),
    RankOverflowError,
  );
});

test('randomized incremental insertions and removals keep dense collation order', () => {
  const kind: RankKind = 'album';
  const random = mulberry32(12345);
  const initial = [
    ...Array.from({ length: 400 }, (_, index) => `Artist ${index}`),
    'Björk',
    'BJORK',
    'M',
    '-M-',
    'Vol 1',
    'Vol 01',
    'The Beatles',
    'TheBeatles',
    'cluster a',
    'cluster b',
  ];
  const seed = seedSparseRanks(kind, initial, 32);
  const initialRows = seed.rows.map((row) => ({
    foldKey: row.foldKey,
    rank: row.rank,
  }));
  const family = new SparseRankFamily(kind, initialRows, {
    step: 32,
    maxRebalanceGroups: 512,
  });
  const active = new Set(initial);
  const seen = new Set(initial);
  let counter = 0;
  let rebalances = 0;
  const add = (value: string): void => {
    active.add(value);
    seen.add(value);
    family.ensure(value);
  };
  const removeRandom = (): void => {
    if (active.size <= 1) return;
    const values = [...active];
    const victim = values[Math.floor(random() * values.length)];
    if (victim !== undefined) active.delete(victim);
  };

  assertOrderMatchesDense(family, active, kind);
  for (let operation = 0; operation < 500; operation += 1) {
    const roll = random();
    if (roll < 0.45) {
      counter += 1;
      // Clustered names force repeated insertions into the same gaps.
      const choice = random();
      if (choice < 0.3) {
        add(`Artist ${Math.floor(random() * 400)} Z${counter}`);
      } else if (choice < 0.5) {
        add(`Björk ${counter % 7 === 0 ? 'Vol 01' : 'Vol 1'} ${counter}`);
      } else if (choice < 0.7) {
        add(`cluster a${'a'.repeat(counter)}`);
      } else if (choice < 0.85) {
        add(`Cluster ${String(counter % 10)} ${'x'.repeat(counter % 12)} ${counter}`);
      } else {
        add(`Extra ${counter}`);
      }
    } else if (roll < 0.7) {
      removeRandom();
    } else if (roll < 0.85) {
      removeRandom();
      counter += 1;
      add(`Renamed ${counter}`);
    } else {
      // Re-adding an existing/removed spelling must reuse its rank.
      const values = [...active];
      const value = values[Math.floor(random() * values.length)];
      if (value !== undefined) {
        const before = family.rankOf(value);
        family.ensure(value);
        assert.equal(family.rankOf(value), before);
      }
    }
    if (operation % 15 === 0 || operation === 499) {
      assertOrderMatchesDense(family, active, kind);
    }
    rebalances = family.rebalanceCount;
  }

  assert.equal(rebalances, family.rebalanceCount);
  assert.ok(family.rebalanceCount > 0, 'fuzz should exercise a collision rebalance');
  const plan = family.plan();
  const model = applyPlanToRanks(initialRows, plan);
  for (const value of seen) {
    const rank = family.rankOf(value);
    assert.notEqual(rank, undefined);
    assert.equal(model.get(normalizeFor(kind)(value)), rank);
  }
  assertOrderMatchesDense(family, active, kind);
});
