// Validate the gap-rank strategy against the current dense-rank semantics
// (Intl.Collator, folded keys, shared ranks for collator ties) and measure
// rank churn on insertion.
//
// Run: node --import tsx scripts/prototypes/differential-reindexing/gap-ranks.mjs

import assert from 'node:assert/strict';
import { foldAlnum } from '../../../src/shared/text.ts';

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

function sortCompare(a, b) {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Mirror of rankValues() in sqlite.ts, keyed by folded key. */
function denseRanks(foldedKeys) {
  const sorted = [...new Set(foldedKeys)].sort(sortCompare);
  const ranks = new Map();
  let rank = -1;
  let previousKey;
  for (const key of sorted) {
    if (previousKey === undefined || collator.compare(previousKey, key) !== 0) {
      rank += 1;
    }
    ranks.set(key, rank);
    previousKey = key;
  }
  return ranks;
}

class GapRanks {
  constructor(step = 1024) {
    this.step = step;
    this.groups = [];
    this.byKey = new Map();
    this.rebalances = 0;
    /** Existing keys whose rank value changed during the last add(). */
    this.lastChanged = 0;
  }

  lowerBound(key) {
    let lo = 0;
    let hi = this.groups.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (collator.compare(this.groups[mid].key, key) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  findGroup(key) {
    const direct = this.byKey.get(key);
    if (direct) return direct;
    const idx = this.lowerBound(key);
    for (const i of [idx - 1, idx]) {
      const group = this.groups[i];
      if (group && collator.compare(group.key, key) === 0) return group;
    }
    return null;
  }

  rankOf(key) {
    return this.byKey.get(key)?.rank;
  }

  init(keys) {
    const sorted = [...new Set(keys)].sort(sortCompare);
    const groups = [];
    for (const key of sorted) {
      const last = groups[groups.length - 1];
      if (last && collator.compare(last.key, key) === 0) {
        last.keys.add(key);
      } else {
        groups.push({
          key,
          rank: groups.length * this.step,
          keys: new Set([key]),
        });
      }
    }
    this.groups = groups;
    this.byKey.clear();
    for (const group of groups) {
      for (const key of group.keys) this.byKey.set(key, group);
    }
  }

  add(key) {
    this.lastChanged = 0;
    const existing = this.findGroup(key);
    if (existing) {
      if (!existing.keys.has(key)) {
        existing.keys.add(key);
        this.byKey.set(key, existing);
      }
      return existing.rank;
    }

    const idx = this.lowerBound(key);
    const prev = this.groups[idx - 1];
    const next = this.groups[idx];
    let rank;
    let needsRebalance = false;
    if (!prev && !next) {
      rank = 0;
    } else if (!prev) {
      rank = next.rank - this.step;
    } else if (!next) {
      rank = prev.rank + this.step;
    } else {
      const gap = next.rank - prev.rank;
      if (gap >= 2) {
        rank = prev.rank + Math.floor(gap / 2);
      } else {
        rank = prev.rank;
        needsRebalance = true;
      }
    }

    const group = {
      key,
      rank,
      keys: new Set([key]),
      isNew: true,
    };
    this.groups.splice(idx, 0, group);
    this.byKey.set(key, group);
    if (needsRebalance) this.rebalanceAround(idx);
    group.isNew = false;
    return group.rank;
  }

  rebalanceAround(idx) {
    this.rebalances += 1;
    let start = Math.max(0, idx - 32);
    let end = Math.min(this.groups.length, idx + 33);

    while (true) {
      const left = this.groups[start - 1];
      const right = this.groups[end];
      const count = end - start;
      if (!left || !right) break;
      const slots = right.rank - left.rank - 1;
      if (slots >= count) break;
      if (start === 0 && end === this.groups.length) break;
      const newStart = Math.max(0, start - (end - start));
      const newEnd = Math.min(this.groups.length, end + (end - start));
      if (newStart === start && newEnd === end) break;
      start = newStart;
      end = newEnd;
    }

    const left = this.groups[start - 1];
    const right = this.groups[end];
    const count = end - start;
    const ranks = [];
    if (left && right) {
      const slots = right.rank - left.rank - 1;
      assert.ok(slots >= count, `window ${start}..${end} has ${slots} slots for ${count} groups`);
      for (let i = 0; i < count; i += 1) {
        ranks.push(left.rank + 1 + Math.floor((i * slots) / count));
      }
    } else if (left) {
      for (let i = 0; i < count; i += 1) {
        ranks.push(left.rank + (i + 1) * this.step);
      }
    } else if (right) {
      for (let i = 0; i < count; i += 1) {
        ranks.push(right.rank - (count - i) * this.step);
      }
    } else {
      for (let i = 0; i < count; i += 1) ranks.push(i * this.step);
    }

    let changed = 0;
    for (let i = 0; i < count; i += 1) {
      const group = this.groups[start + i];
      const newRank = ranks[i];
      if (group.rank !== newRank) {
        if (!group.isNew) changed += group.keys.size;
        group.rank = newRank;
      }
    }
    this.lastChanged = changed;
  }

  remove(key) {
    const group = this.byKey.get(key);
    if (!group) return false;
    group.keys.delete(key);
    this.byKey.delete(key);
    if (group.keys.size === 0) {
      const idx = this.groups.indexOf(group);
      this.groups.splice(idx, 1);
    }
    return true;
  }
}

function verifyOrder(gap, foldedKeys) {
  const dense = denseRanks(foldedKeys);
  const keys = [...dense.keys()].sort(sortCompare);
  let previousDenseRank;
  let previousGapRank;
  for (const key of keys) {
    const denseRank = dense.get(key);
    const gapRank = gap.rankOf(key);
    assert.notEqual(gapRank, undefined, `gap missing key ${JSON.stringify(key)}`);
    if (previousDenseRank !== undefined) {
      const sameDense = denseRank === previousDenseRank;
      const sameGap = gapRank === previousGapRank;
      assert.equal(
        sameGap,
        sameDense,
        `tie/ordering mismatch at ${JSON.stringify(key)}`,
      );
      if (!sameDense) {
        assert.ok(
          gapRank > previousGapRank,
          `gap order mismatch at ${JSON.stringify(key)}: ${previousGapRank} -> ${gapRank}`,
        );
      }
    }
    previousDenseRank = denseRank;
    previousGapRank = gapRank;
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fuzzTest() {
  const random = mulberry32(42);
  const displayNames = new Set();
  const keyCounts = new Map();

  const addName = (display) => {
    if (displayNames.has(display)) return;
    displayNames.add(display);
    const key = foldAlnum(display);
    keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
  };
  const removeName = (display) => {
    if (!displayNames.has(display)) return;
    displayNames.delete(display);
    const key = foldAlnum(display);
    const next = (keyCounts.get(key) ?? 1) - 1;
    if (next <= 0) keyCounts.delete(key);
    else keyCounts.set(key, next);
  };

  for (let i = 0; i < 1200; i += 1) {
    addName(`Artist ${i}`);
  }
  // Collator ties and folded-key ties.
  for (const name of [
    'Björk',
    'BJORK',
    'M',
    '-M-',
    'Vol 1',
    'Vol 01',
    'The Beatles',
    'TheBeatles',
  ]) {
    addName(name);
  }

  const gap = new GapRanks();
  gap.init([...keyCounts.keys()]);
  verifyOrder(gap, [...keyCounts.keys()]);

  let counter = 0;
  for (let op = 0; op < 200; op += 1) {
    const roll = random();
    if (roll < 0.5) {
      counter += 1;
      addName(`Extra ${counter}`);
      // If a new folded key appeared, add it; if the key already exists,
      // the group is unchanged.
      const key = foldAlnum(`Extra ${counter}`);
      if (keyCounts.get(key) === 1) gap.add(key);
    } else if (roll < 0.8) {
      const names = [...displayNames];
      const victim = names[Math.floor(random() * names.length)];
      const key = foldAlnum(victim);
      const hadKey = (keyCounts.get(key) ?? 0) > 0;
      removeName(victim);
      if (hadKey && !keyCounts.has(key)) gap.remove(key);
    } else {
      counter += 1;
      const display = `Renamed ${counter}`;
      const key = foldAlnum(display);
      addName(display);
      if (keyCounts.get(key) === 1) gap.add(key);
      const names = [...displayNames].filter((name) => name !== display);
      const victim = names[Math.floor(random() * names.length)];
      const victimKey = foldAlnum(victim);
      const hadKey = (keyCounts.get(victimKey) ?? 0) > 0;
      removeName(victim);
      if (hadKey && !keyCounts.has(victimKey)) gap.remove(victimKey);
    }
    if (op % 10 === 0 || op === 199) {
      verifyOrder(gap, [...keyCounts.keys()]);
    }
  }

  return {
    names: displayNames.size,
    foldedKeys: keyCounts.size,
    rebalances: gap.rebalances,
  };
}

function churnTest() {
  const count = 20_000;
  const keys = [];
  for (let i = 0; i < count; i += 1) {
    keys.push(foldAlnum(`Artist ${String(i).padStart(6, '0')}`));
  }
  const gap = new GapRanks();
  gap.init(keys);
  const sortedKeys = [...keys].sort(sortCompare);

  const random = mulberry32(7);
  const insertions = 200;
  let denseShiftTotal = 0;
  let gapChangedTotal = 0;
  let maxGapChanged = 0;
  let rebalancesBefore = gap.rebalances;

  for (let i = 0; i < insertions; i += 1) {
    // Insert immediately after a uniformly random existing name: the extra
    // space-separated token sorts "artist 000123 45" between "artist 000123"
    // and "artist 000124", so dense ranks shift about half the universe.
    const target = Math.floor(random() * count);
    const key = foldAlnum(
      `Artist ${String(target).padStart(6, '0')} ${i}`,
    );
    // Dense ranks: every group after the insertion point shifts by one.
    let lo = 0;
    let hi = sortedKeys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (collator.compare(sortedKeys[mid], key) < 0) lo = mid + 1;
      else hi = mid;
    }
    const denseShift = sortedKeys.length - lo;
    sortedKeys.splice(lo, 0, key);
    denseShiftTotal += denseShift;

    gap.add(key);
    gapChangedTotal += gap.lastChanged;
    maxGapChanged = Math.max(maxGapChanged, gap.lastChanged);
  }

  verifyOrder(gap, sortedKeys);

  return {
    keys: count,
    insertions,
    denseRankChangesAverage: +(denseShiftTotal / insertions).toFixed(1),
    gapRankChangesAverage: +(gapChangedTotal / insertions).toFixed(2),
    gapRankChangesMax: maxGapChanged,
    gapRebalances: gap.rebalances - rebalancesBefore,
  };
}

const fuzz = fuzzTest();
console.log(
  `PASS fuzz: ${fuzz.names} names / ${fuzz.foldedKeys} folded keys, ` +
    `${fuzz.rebalances} gap rebalances, ordering and ties match dense ranks`,
);

const churn = churnTest();
console.log('PASS churn:');
console.log(JSON.stringify(churn, null, 2));
assert.ok(
  churn.gapRankChangesAverage < churn.denseRankChangesAverage / 100,
  'gap ranks should reduce average rank churn dramatically',
);
console.log('PASS gap ranks reduced average rank churn vs dense ranks');
