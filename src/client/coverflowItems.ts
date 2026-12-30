import type { CoverflowItem } from '@northstarxyzz/coverflow';

/** Whether Coverflow rejected the list solely for repeated IDs. */
export function isDuplicateCoverIdError(error: unknown): boolean {
  return (
    error instanceof Error && error.message.startsWith('Duplicate cover ID:')
  );
}

/** Drop duplicate IDs and invalid entries that Coverflow rejects. */
export function uniqueCoverflowItems(
  items: readonly CoverflowItem[],
): CoverflowItem[] {
  const seen = new Set<string>();
  const unique: CoverflowItem[] = [];
  for (const item of items) {
    if (
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      typeof item.title !== 'string' ||
      !item.title.trim() ||
      seen.has(item.id)
    ) {
      continue;
    }
    seen.add(item.id);
    unique.push(item);
  }
  return unique;
}

/**
 * Update a live Coverflow without letting invalid input stop the slideshow.
 * Coverflow validates before mutating, so after an error the previous items
 * remain in place; we retry with a sanitized list. Duplicate IDs are quietly
 * dropped (overlapping pages are normal pagination drift); other validation
 * errors are reported before the retry. Returns the items that were accepted,
 * or null when even the sanitized retry failed.
 */
export function applyCoverflowItems(
  flow: { setItems(items: readonly CoverflowItem[]): void },
  items: readonly CoverflowItem[],
  onError: (error: unknown) => void,
): CoverflowItem[] | null {
  try {
    flow.setItems(items);
    return [...items];
  } catch (error) {
    if (!isDuplicateCoverIdError(error)) onError(error);
  }
  const unique = uniqueCoverflowItems(items);
  try {
    flow.setItems(unique);
    return unique;
  } catch {
    return null;
  }
}
