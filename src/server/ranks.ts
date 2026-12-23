/**
 * Sparse integer ranks for sortable names.
 *
 * A dense rank shifts every later value whenever a name is inserted or
 * removed. These ranks instead leave large integer gaps between collation
 * groups, so an incremental insert normally takes a midpoint without touching
 * existing rows. If a gap is exhausted, a bounded neighbourhood is redistributed
 * locally; callers fall back to a full rebuild if that window exceeds the cap.
 */

import { foldAlnum } from './search.js';

export type RankKind =
  | 'album'
  | 'album_artist'
  | 'album_key'
  | 'track_artist';

export const RANK_KINDS: readonly RankKind[] = [
  'album',
  'album_artist',
  'album_key',
  'track_artist',
];

/** Initial spacing between distinct collation groups. */
export const RANK_STEP = 1_048_576;

/** Local rebalance window cap; beyond this an incremental apply falls back. */
export const MAX_REBALANCE_GROUPS = 512;

export const MIN_RANK = Number.MIN_SAFE_INTEGER;
export const MAX_RANK = Number.MAX_SAFE_INTEGER;

const collator = new Intl.Collator('en', {
  sensitivity: 'base',
  numeric: true,
});

export interface SparseRankRow {
  kind: RankKind;
  foldKey: string;
  rank: number;
}

export interface SparseRankSeed {
  rows: SparseRankRow[];
  rankOf(value: string): number;
}

export interface RankChange {
  oldRank: number;
  newRank: number;
}

export interface SparseRankPlan {
  newRows: Array<{ foldKey: string; rank: number }>;
  rowUpdates: Array<{ foldKey: string; rank: number }>;
  rankChanges: RankChange[];
}

export interface SparseRankFamilyOptions {
  step?: number;
  maxRebalanceGroups?: number;
}

export class RankInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RankInvariantError';
  }
}

export class RankRebalanceLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RankRebalanceLimitError';
  }
}

export class RankOverflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RankOverflowError';
  }
}

export function rankNormalizer(kind: RankKind): (value: string) => string {
  return kind === 'album_key' ? (value) => value : foldAlnum;
}

function compareText(left: string, right: string): number {
  return (
    collator.compare(left, right) ||
    (left < right ? -1 : left > right ? 1 : 0)
  );
}

function assertSafeRank(rank: number, context: string): number {
  if (!Number.isSafeInteger(rank) || rank < MIN_RANK || rank > MAX_RANK) {
    throw new RankOverflowError(`${context}: rank ${rank} is out of range`);
  }
  return rank;
}

interface RankGroup {
  /** Representative collation key; every key in `keys` compares equal to it. */
  key: string;
  keys: Set<string>;
  rank: number;
  /** Rank this group loaded with; null for a group created incrementally. */
  originalRank: number | null;
}

/**
 * Seed a fresh sparse rank space from all active values. Values that fold to
 * collator-equal keys share one rank; distinct groups are spaced by `step`.
 */
export function seedSparseRanks(
  kind: RankKind,
  values: Iterable<string>,
  step = RANK_STEP,
): SparseRankSeed {
  if (!Number.isSafeInteger(step) || step < 1) {
    throw new RankInvariantError(`invalid rank step ${step}`);
  }
  const normalize = rankNormalizer(kind);
  const keys = new Set<string>();
  for (const value of values) keys.add(normalize(value));
  const sorted = [...keys].sort(compareText);
  const ranks = new Map<string, number>();
  const rows: SparseRankRow[] = [];
  let group = -1;
  let previousKey: string | null = null;
  for (const key of sorted) {
    if (previousKey === null || collator.compare(previousKey, key) !== 0) {
      group += 1;
    }
    const rank = assertSafeRank(
      group * step,
      `seeding ${kind} ranks`,
    );
    ranks.set(key, rank);
    rows.push({ kind, foldKey: key, rank });
    previousKey = key;
  }
  return {
    rows,
    rankOf(value: string): number {
      const rank = ranks.get(normalize(value));
      if (rank === undefined) {
        throw new RankInvariantError(
          `no seeded ${kind} rank for ${JSON.stringify(value)}`,
        );
      }
      return rank;
    },
  };
}

/**
 * Mutable rank family loaded from `rank_groups` for one incremental apply.
 * Only groups whose rank actually changes (a collision rebalance) or new
 * fold keys are reported by `plan()`.
 */
export class SparseRankFamily {
  readonly kind: RankKind;
  private readonly normalize: (value: string) => string;
  private readonly step: number;
  private readonly maxRebalanceGroups: number;
  private readonly groups: RankGroup[] = [];
  private readonly byKey = new Map<string, RankGroup>();
  private readonly originalKeys = new Map<string, number>();
  private rebalances = 0;

  constructor(
    kind: RankKind,
    rows: readonly { foldKey: string; rank: number }[],
    options: SparseRankFamilyOptions = {},
  ) {
    this.kind = kind;
    this.normalize = rankNormalizer(kind);
    this.step = options.step ?? RANK_STEP;
    this.maxRebalanceGroups = options.maxRebalanceGroups ?? MAX_REBALANCE_GROUPS;
    if (!Number.isSafeInteger(this.step) || this.step < 1) {
      throw new RankInvariantError(`invalid rank step ${this.step}`);
    }
    if (
      !Number.isSafeInteger(this.maxRebalanceGroups) ||
      this.maxRebalanceGroups < 1
    ) {
      throw new RankInvariantError(
        `invalid max rebalance groups ${this.maxRebalanceGroups}`,
      );
    }

    const byRank = new Map<number, Set<string>>();
    for (const row of rows) {
      if (!Number.isSafeInteger(row.rank)) {
        throw new RankInvariantError(
          `non-integer ${kind} rank for ${JSON.stringify(row.foldKey)}`,
        );
      }
      let keys = byRank.get(row.rank);
      if (!keys) {
        keys = new Set<string>();
        byRank.set(row.rank, keys);
      }
      if (keys.has(row.foldKey)) {
        throw new RankInvariantError(
          `duplicate ${kind} rank key ${JSON.stringify(row.foldKey)}`,
        );
      }
      keys.add(row.foldKey);
    }

    const sortedRanks = [...byRank.keys()].sort((left, right) => left - right);
    let previous: RankGroup | null = null;
    for (const rank of sortedRanks) {
      const keys = byRank.get(rank);
      if (!keys || keys.size === 0) continue;
      const sortedKeys = [...keys].sort();
      const representative = sortedKeys[0];
      if (!representative) continue;
      // Every key sharing a rank must be collation-equal; distinct rank groups
      // must be strictly ordered.
      for (const key of sortedKeys) {
        if (collator.compare(representative, key) !== 0) {
          throw new RankInvariantError(
            `rank ${rank} for ${kind} mixes non-equal keys`,
          );
        }
      }
      if (previous) {
        const comparison = collator.compare(previous.key, representative);
        if (comparison >= 0) {
          throw new RankInvariantError(
            `rank order is invalid for ${kind}: ${JSON.stringify(previous.key)} -> ${JSON.stringify(representative)}`,
          );
        }
      }
      const group: RankGroup = {
        key: representative,
        keys,
        rank,
        originalRank: rank,
      };
      this.groups.push(group);
      previous = group;
      for (const key of sortedKeys) {
        if (this.originalKeys.has(key)) {
          throw new RankInvariantError(
            `duplicate ${kind} rank key ${JSON.stringify(key)}`,
          );
        }
        this.originalKeys.set(key, rank);
        this.byKey.set(key, group);
      }
    }
  }

  get rebalanceCount(): number {
    return this.rebalances;
  }

  get size(): number {
    return this.groups.length;
  }

  /** Current rank for a value, or undefined when its folded key is unknown. */
  rankOf(value: string): number | undefined {
    return this.byKey.get(this.normalize(value))?.rank;
  }

  /**
   * Return the rank for a value, allocating a sparse slot (and possibly a
   * bounded local rebalance) when the value is new.
   */
  ensure(value: string): number {
    const foldKey = this.normalize(value);
    const existing = this.byKey.get(foldKey);
    if (existing) return existing.rank;

    const index = this.lowerBound(foldKey);
    const equal = this.findEqual(foldKey, index);
    if (equal) {
      equal.keys.add(foldKey);
      this.byKey.set(foldKey, equal);
      return equal.rank;
    }

    const previous = index > 0 ? this.groups[index - 1] : undefined;
    const next = index < this.groups.length ? this.groups[index] : undefined;
    let rank: number;
    if (!previous && !next) {
      rank = 0;
    } else if (!previous && next) {
      rank = assertSafeRank(
        next.rank - this.step,
        `inserting ${this.kind} before first`,
      );
    } else if (previous && !next) {
      rank = assertSafeRank(
        previous.rank + this.step,
        `inserting ${this.kind} after last`,
      );
    } else if (previous && next) {
      const gap = next.rank - previous.rank;
      if (gap >= 2) {
        rank = previous.rank + Math.floor(gap / 2);
      } else {
        // No integer between the neighbours: insert provisionally and let the
        // local rebalance redistribute this window into fresh slots.
        const group: RankGroup = {
          key: foldKey,
          keys: new Set([foldKey]),
          rank: previous.rank,
          originalRank: null,
        };
        this.groups.splice(index, 0, group);
        this.byKey.set(foldKey, group);
        this.rebalanceAround(index);
        return group.rank;
      }
    } else {
      // Unreachable: both neighbours absent was handled above.
      throw new RankInvariantError('unexpected empty rank window');
    }

    const group: RankGroup = {
      key: foldKey,
      keys: new Set([foldKey]),
      rank,
      originalRank: null,
    };
    this.groups.splice(index, 0, group);
    this.byKey.set(foldKey, group);
    return group.rank;
  }

  /**
   * Changes needed to persist this family: new/updated key rows, and old-to-new
   * rank mappings for any group moved by a local rebalance.
   */
  plan(): SparseRankPlan {
    const newRows: Array<{ foldKey: string; rank: number }> = [];
    const rowUpdates: Array<{ foldKey: string; rank: number }> = [];
    const changes = new Map<number, number>();
    for (const group of this.groups) {
      if (
        group.originalRank !== null &&
        group.originalRank !== group.rank
      ) {
        const existing = changes.get(group.originalRank);
        if (existing !== undefined && existing !== group.rank) {
          throw new RankInvariantError(
            `conflicting ${this.kind} rank rebalance for ${group.originalRank}`,
          );
        }
        changes.set(group.originalRank, group.rank);
      }
      for (const foldKey of group.keys) {
        const oldRank = this.originalKeys.get(foldKey);
        if (oldRank === undefined) {
          newRows.push({ foldKey, rank: group.rank });
        } else if (oldRank !== group.rank) {
          rowUpdates.push({ foldKey, rank: group.rank });
        }
      }
    }
    const rankChanges = [...changes.entries()]
      .map(([oldRank, newRank]) => ({ oldRank, newRank }))
      .sort((left, right) => left.oldRank - right.oldRank);
    return { newRows, rowUpdates, rankChanges };
  }

  private lowerBound(foldKey: string): number {
    let low = 0;
    let high = this.groups.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const group = this.groups[middle];
      if (!group) break;
      if (collator.compare(group.key, foldKey) < 0) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private findEqual(foldKey: string, index: number): RankGroup | undefined {
    for (const position of [index - 1, index]) {
      const group = this.groups[position];
      if (group && collator.compare(group.key, foldKey) === 0) return group;
    }
    return undefined;
  }

  private rebalanceAround(index: number): void {
    this.rebalances += 1;
    let start = Math.max(0, index - 32);
    let end = Math.min(this.groups.length, index + 33);
    while (true) {
      const count = end - start;
      if (count > this.maxRebalanceGroups) {
        throw new RankRebalanceLimitError(
          `${this.kind} rebalance needs ${count} groups (cap ${this.maxRebalanceGroups})`,
        );
      }
      const left = start > 0 ? this.groups[start - 1] : undefined;
      const right = end < this.groups.length ? this.groups[end] : undefined;
      if (!left || !right) break;
      const slots = right.rank - left.rank - 1;
      if (slots >= count) break;
      const span = end - start;
      const newStart = Math.max(0, start - span);
      const newEnd = Math.min(this.groups.length, end + span);
      if (newStart === start && newEnd === end) break;
      start = newStart;
      end = newEnd;
    }

    const count = end - start;
    const left = start > 0 ? this.groups[start - 1] : undefined;
    const right = end < this.groups.length ? this.groups[end] : undefined;
    const ranks: number[] = [];
    if (left && right) {
      const slots = right.rank - left.rank - 1;
      if (slots < count) {
        throw new RankInvariantError(
          `${this.kind} rebalance window has ${slots} slots for ${count} groups`,
        );
      }
      for (let offset = 0; offset < count; offset += 1) {
        ranks.push(
          assertSafeRank(
            left.rank + 1 + Math.floor((offset * slots) / count),
            `rebalancing ${this.kind}`,
          ),
        );
      }
    } else if (left) {
      for (let offset = 0; offset < count; offset += 1) {
        ranks.push(
          assertSafeRank(
            left.rank + (offset + 1) * this.step,
            `rebalancing ${this.kind} after last`,
          ),
        );
      }
    } else if (right) {
      for (let offset = 0; offset < count; offset += 1) {
        ranks.push(
          assertSafeRank(
            right.rank - (count - offset) * this.step,
            `rebalancing ${this.kind} before first`,
          ),
        );
      }
    } else {
      for (let offset = 0; offset < count; offset += 1) {
        ranks.push(
          assertSafeRank(
            offset * this.step,
            `rebalancing ${this.kind}`,
          ),
        );
      }
    }
    for (let offset = 0; offset < count; offset += 1) {
      const group = this.groups[start + offset];
      const rank = ranks[offset];
      if (group && rank !== undefined) group.rank = rank;
    }
  }
}
