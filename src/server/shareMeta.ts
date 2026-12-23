/**
 * Server-rendered social-card metadata. Crawlers do not run the client
 * bundle, so the head tags are built here for every shareable URL.
 */

import {
  isSortKey,
  isSortOrder,
  MAX_RANDOM_SEED,
} from '../shared/types.js';

const MAX_TITLE_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 200;
const MAX_SEARCH_QUERY_LENGTH = 200;

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** Replace ASCII control characters; URLs can carry them unescaped. */
function stripControlCharacters(value: string): string {
  let result = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    result += code < 0x20 || code === 0x7f ? ' ' : char;
  }
  return result;
}

/** Collapse whitespace and truncate on a word boundary when possible. */
function truncate(value: string, maxLength: number): string {
  const text = stripControlCharacters(value).replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength - 1);
  const space = cut.lastIndexOf(' ');
  const prefix = space > maxLength * 0.6 ? cut.slice(0, space) : cut;
  return `${prefix.trimEnd()}…`;
}

export interface ShareImage {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
}

export interface ShareMeta {
  title: string;
  description: string;
  /** Absolute URL used for `og:url` and `<link rel="canonical">`. */
  canonicalUrl: string;
  type: 'website' | 'music.album' | 'music.playlist';
  image?: ShareImage;
  /** Ask search engines not to index the page (personal content). */
  noindex?: boolean;
  /**
   * Omit Open Graph and Twitter tags entirely so platforms show a bare link.
   * Used for personal playlists, whose names must not reach crawlers.
   */
  suppressSocial?: boolean;
}

/**
 * Canonical URL for a search/list page. Known parameters are kept in a fixed
 * order with defaults omitted, matching the client's URL builder; transient
 * parameters (login, playback, tracking) are dropped.
 */
export function canonicalSearchUrl(
  origin: string,
  params: URLSearchParams,
): string {
  const canonical = new URLSearchParams();
  const query = (params.get('q') ?? '').trim().slice(0, MAX_SEARCH_QUERY_LENGTH);
  if (query) canonical.set('q', query);

  const sort = params.get('sort');
  if (sort !== null && isSortKey(sort) && sort !== 'added') {
    canonical.set('sort', sort);
  }
  if (sort === 'random') {
    const seed = Number(params.get('seed') ?? '');
    if (Number.isSafeInteger(seed) && seed >= 0 && seed <= MAX_RANDOM_SEED) {
      canonical.set('seed', String(seed));
    }
  } else {
    const order = params.get('order');
    if (order !== null && isSortOrder(order) && order !== 'desc') {
      canonical.set('order', order);
    }
  }

  const view = params.get('view');
  if (view === 'tracks' || view === 'artists' || view === 'pins') {
    canonical.set('view', view);
  } else if (view === 'playlists') {
    canonical.set('view', 'playlists');
    const playlist = params.get('playlist')?.trim();
    if (playlist) canonical.set('playlist', playlist);
  }

  const layout = params.get('layout');
  if (layout === 'coverflow' || layout === 'map') {
    canonical.set('layout', layout);
  }

  const search = canonical.toString();
  const base = origin.replace(/\/+$/, '');
  return search ? `${base}/?${search}` : `${base}/`;
}

/** Build the `<head>` fragment inserted into the app shell. */
export function buildShareHead(meta: ShareMeta): string {
  const title = truncate(meta.title, MAX_TITLE_LENGTH);
  const description = truncate(meta.description, MAX_DESCRIPTION_LENGTH);
  const canonicalUrl = escapeHtml(meta.canonicalUrl);
  const tags = [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${canonicalUrl}" />`,
  ];

  if (meta.noindex) {
    tags.push('<meta name="robots" content="noindex, nofollow" />');
  }

  if (!meta.suppressSocial) {
    tags.push(
      '<meta property="og:site_name" content="Happy Trails" />',
      `<meta property="og:type" content="${meta.type}" />`,
      `<meta property="og:title" content="${escapeHtml(title)}" />`,
      `<meta property="og:description" content="${escapeHtml(description)}" />`,
      `<meta property="og:url" content="${canonicalUrl}" />`,
    );

    if (meta.image) {
      tags.push(
        `<meta property="og:image" content="${escapeHtml(meta.image.url)}" />`,
      );
      if (meta.image.alt) {
        tags.push(
          `<meta property="og:image:alt" content="${escapeHtml(meta.image.alt)}" />`,
        );
      }
      if (meta.image.width !== undefined) {
        tags.push(
          `<meta property="og:image:width" content="${meta.image.width}" />`,
        );
      }
      if (meta.image.height !== undefined) {
        tags.push(
          `<meta property="og:image:height" content="${meta.image.height}" />`,
        );
      }
    }

    tags.push(
      `<meta name="twitter:card" content="${meta.image ? 'summary_large_image' : 'summary'}" />`,
      `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
      `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    );
    if (meta.image) {
      tags.push(
        `<meta name="twitter:image" content="${escapeHtml(meta.image.url)}" />`,
      );
    }
  }

  return tags.join('\n    ');
}

/**
 * Replace the shell's default title/description (when present) and inject the
 * share tags. The shell itself stays placeholder-free; the server injects the
 * package description on the homepage and route-specific tags elsewhere.
 */
export function renderShareHtml(baseHtml: string, meta: ShareMeta): string {
  const head = buildShareHead(meta);
  const withoutTitle = baseHtml.replace(/<title>[^<]*<\/title>/i, '');
  const withoutDescription = withoutTitle.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/>/i,
    '',
  );
  return withoutDescription.replace(
    /<\/head>/i,
    `    ${head}\n  </head>`,
  );
}
