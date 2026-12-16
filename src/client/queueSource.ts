import {
  isSortKey,
  isSortOrder,
  MAX_RANDOM_SEED,
  type PlaybackTrackMode,
  type SortKey,
  type SortOrder,
} from '../shared/types.js';

/** Visible queue size, matching the existing Load-more page size. */
export const QUEUE_WINDOW_SIZE = 48;
/** Refill when fewer than this many tracks remain after the current one. */
export const QUEUE_REFILL_THRESHOLD = 12;

/** The query snapshot that owns a Play all queue. */
export interface QueueSourceDescriptor {
  mode: PlaybackTrackMode;
  q: string;
  sort: SortKey;
  order: SortOrder;
  /** Random-sort seed; ignored by the other sort fields. */
  seed: number;
  /** When set, refills read this playlist instead of the track search. */
  playlistId?: string;
  /** When set, refills read this album's tracks instead of the track search. */
  albumKey?: string;
}

/** Serializable cursor for one Play all source. */
export interface QueueSourceState {
  descriptor: QueueSourceDescriptor;
  /** Number of source tracks already fetched into the queue. */
  nextOffset: number;
  total: number;
  libraryVersion: number;
  exhausted: boolean;
}

export interface QueueRefillPlan {
  /** Items before the current track that can be removed at commit time. */
  trimCount: number;
  /** Number of tracks to fetch from the source cursor. */
  fetchLimit: number;
}

export interface QueuePageSummary {
  requested: number;
  received: number;
  total: number;
  libraryVersion: number;
}

/** Build the initial source state from the page at `offset`. */
export function createQueueSource(
  descriptor: QueueSourceDescriptor,
  page: QueuePageSummary,
  offset = 0,
): QueueSourceState {
  const nextOffset = Math.max(0, offset) + page.received;
  const total = Math.max(page.total, nextOffset);
  return {
    descriptor,
    nextOffset,
    total,
    libraryVersion: page.libraryVersion,
    exhausted:
      page.received === 0 ||
      page.received < page.requested ||
      nextOffset >= total,
  };
}

/**
 * Decide whether the visible window needs more tracks.
 *
 * The current track stays at its index until a refill commits. At that point
 * the `trimCount` tracks before it are removed, and `fetchLimit` new tracks are
 * appended so the visible queue returns to `windowSize` (unless the source
 * runs out).
 */
export function planRefill(
  queueLength: number,
  currentIndex: number,
  source: QueueSourceState | null,
  windowSize = QUEUE_WINDOW_SIZE,
  threshold = QUEUE_REFILL_THRESHOLD,
): QueueRefillPlan | null {
  if (!source || source.exhausted) return null;
  if (queueLength <= 0 || currentIndex < 0 || currentIndex >= queueLength) {
    return null;
  }

  const trimCount = currentIndex;
  const remaining = queueLength - trimCount; // current + upcoming
  if (remaining > windowSize) return null;

  // A window smaller than the default threshold (small PAGE_SIZE) must still
  // refill only to its own size, not keep growing past it.
  const refillThreshold = Math.min(threshold, Math.max(1, windowSize - 1));
  const upcoming = remaining - 1;
  if (upcoming >= refillThreshold) return null;

  return {
    trimCount,
    fetchLimit: Math.max(1, windowSize - remaining),
  };
}

/** Advance the source cursor after a page is committed to the queue. */
export function commitPage(
  source: QueueSourceState,
  page: QueuePageSummary,
): QueueSourceState {
  const nextOffset = source.nextOffset + page.received;
  const total = Math.max(page.total, nextOffset);
  return {
    ...source,
    nextOffset,
    total,
    libraryVersion: page.libraryVersion,
    exhausted:
      page.received === 0 ||
      page.received < page.requested ||
      nextOffset >= total,
  };
}

/** Validate a source read back from localStorage; invalid sources are ignored. */
export function isStoredQueueSource(
  value: unknown,
): value is QueueSourceState {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.descriptor !== 'object' || record.descriptor === null) {
    return false;
  }
  const descriptor = record.descriptor as Record<string, unknown>;
  if (descriptor.mode !== 'albums' && descriptor.mode !== 'tracks') {
    return false;
  }
  if (typeof descriptor.q !== 'string') return false;
  if (!isSortKey(descriptor.sort)) return false;
  if (!isSortOrder(descriptor.order)) return false;
  if (
    descriptor.playlistId !== undefined &&
    (typeof descriptor.playlistId !== 'string' || !descriptor.playlistId)
  ) {
    return false;
  }
  if (
    descriptor.albumKey !== undefined &&
    (typeof descriptor.albumKey !== 'string' || !descriptor.albumKey)
  ) {
    return false;
  }
  if (
    descriptor.playlistId !== undefined &&
    descriptor.albumKey !== undefined
  ) {
    return false;
  }
  if (
    typeof descriptor.seed !== 'number' ||
    !Number.isSafeInteger(descriptor.seed) ||
    descriptor.seed < 0 ||
    descriptor.seed > MAX_RANDOM_SEED
  ) {
    return false;
  }
  if (
    typeof record.nextOffset !== 'number' ||
    !Number.isSafeInteger(record.nextOffset) ||
    record.nextOffset < 0
  ) {
    return false;
  }
  if (
    typeof record.total !== 'number' ||
    !Number.isSafeInteger(record.total) ||
    record.total < 0
  ) {
    return false;
  }
  if (
    typeof record.libraryVersion !== 'number' ||
    !Number.isSafeInteger(record.libraryVersion) ||
    record.libraryVersion < 0
  ) {
    return false;
  }
  return typeof record.exhausted === 'boolean';
}
