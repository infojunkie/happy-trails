/**
 * Fetch enough pages to restore a paginated list after a refresh. Pages are
 * requested sequentially at the current page size until the previously loaded
 * item count is reached or the list is exhausted.
 */

export interface PageResult<T> {
  items: readonly T[];
  total: number;
  version?: number;
}

export interface LoadedPages<T> {
  items: T[];
  total: number;
  version: number | null;
}

function abortError(): Error {
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

export async function loadPages<T>(
  fetchPage: (offset: number, limit: number) => Promise<PageResult<T>>,
  options: { pageSize: number; target: number; signal?: AbortSignal },
): Promise<LoadedPages<T>> {
  const limit = Math.max(1, Math.floor(options.pageSize));
  const target = Math.max(options.target, limit);
  const items: T[] = [];
  let version: number | null = null;

  if (options.signal?.aborted) throw abortError();
  let page = await fetchPage(items.length, limit);
  if (options.signal?.aborted) throw abortError();
  let total = page.total;
  if (page.version !== undefined) version = page.version;
  items.push(...page.items);

  while (
    page.items.length > 0 &&
    items.length < target &&
    items.length < total
  ) {
    if (options.signal?.aborted) throw abortError();
    page = await fetchPage(items.length, limit);
    if (options.signal?.aborted) throw abortError();
    total = page.total;
    if (page.version !== undefined) version = page.version;
    items.push(...page.items);
  }

  return { items, total, version };
}
