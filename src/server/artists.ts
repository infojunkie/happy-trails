import { currentArtistAllowlist } from './allowlistState.js';
import { config } from './config.js';

/** Placeholder used while splitting; stripped from input first. */
const SPLIT_TOKEN = '\u0000';

/**
 * A run of non-letter/non-digit characters is a separator only when it has
 * whitespace on both sides. This keeps "AC/DC", "Jay-Z", and "R.E.M." intact
 * while splitting "Artist A & Artist B" and "Artist A / Artist B".
 */
const PUNCTUATION_SEPARATOR = /\s+[^\p{L}\p{N}\s]+\s+/gu;

/**
 * A comma followed by whitespace separates names: "A, B, C". The optional
 * leading whitespace also accepts "A , B". Commas without a following space
 * (for example "AC,DC") are left alone.
 */
const COMMA_SEPARATOR = /\s*,\s+/gu;

/** Private-use delimiters that cannot appear in normal artist names. */
const ALLOWLIST_OPEN = String.fromCharCode(0xe000);
const ALLOWLIST_CLOSE = String.fromCharCode(0xe001);
const ALLOWLIST_TOKEN_RE = new RegExp(
  `${ALLOWLIST_OPEN}(\\d+)${ALLOWLIST_CLOSE}`,
  'g',
);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildWordSeparators(words: readonly string[]): RegExp[] {
  const seen = new Set<string>();
  const patterns: RegExp[] = [];

  // Longest first, so "y sus" wins over "y su" and "y" when all three are
  // configured; otherwise the shortest word would consume the prefix.
  const sorted = words
    .map((word) => word.trim().replace(/\.+$/, ''))
    .filter((word) => word.length > 0)
    .sort((left, right) => right.length - left.length);

  for (const base of sorted) {
    const key = base.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const escaped = escapeRegExp(base).replace(/\\?\s+/g, '\\s+');
    // One-letter words are case-sensitive so "E Street Band" is not split.
    const flags = base.length === 1 ? 'gu' : 'giu';
    patterns.push(new RegExp(`\\s+${escaped}\\.?\\s+`, flags));
  }

  return patterns;
}

function buildAllowlistPattern(names: readonly string[]): RegExp | null {
  const seen = new Set<string>();
  const alternatives: string[] = [];

  // Longest first, so "Earth, Wind & Fire" wins over a hypothetical "Earth".
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const base = name.trim();
    if (!base) continue;

    const key = base.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    alternatives.push(escapeRegExp(base).replace(/\\?\s+/g, '\\s+'));
  }
  if (alternatives.length === 0) return null;
  // Match whole names only, so a name embedded in a longer word is left to
  // the normal rules.
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`,
    'giu',
  );
}

const WORD_SEPARATORS = buildWordSeparators(config.artistSeparatorWords);
let ALLOWLIST_PATTERN = buildAllowlistPattern(currentArtistAllowlist());

/** Rebuild the masking pattern after the allowlist file changes. */
export function reloadArtistAllowlist(): void {
  ALLOWLIST_PATTERN = buildAllowlistPattern(currentArtistAllowlist());
}

/**
 * Replace configured allowlist names with opaque placeholders so none of the
 * separator rules can touch their punctuation. The original spelling is
 * restored after splitting, so allowlist entries are returned exactly as written.
 */
function maskAllowlist(value: string): {
  text: string;
  restore: (value: string) => string;
} {
  const originals: string[] = [];
  const text = ALLOWLIST_PATTERN
    ? value.replace(ALLOWLIST_PATTERN, (match) => {
        const index = originals.length;
        originals.push(match);
        return `${ALLOWLIST_OPEN}${index}${ALLOWLIST_CLOSE}`;
      })
    : value;

  return {
    text,
    restore(value: string): string {
      return value.replace(
        ALLOWLIST_TOKEN_RE,
        (token: string, index: string) => originals[Number(index)] ?? token,
      );
    },
  };
}

/**
 * Split an artist/album_artist value into individual artist names.
 *
 * Rules:
 * - A punctuation run is a separator only when surrounded by whitespace.
 * - A comma followed by whitespace is a separator: "A, B, C" → three names.
 * - Configured words (`ARTIST_SEPARATOR_WORDS`) are separators when they are
 *   standalone words surrounded by whitespace. One-letter words are matched
 *   case-sensitively.
 * - Names in `ARTIST_ALLOWLIST_FILE` are kept intact and returned verbatim.
 */
export function parseArtists(value: string | null | undefined): string[] {
  const raw = (value ?? '').replaceAll(SPLIT_TOKEN, '').trim();
  if (!raw) return [];

  const masked = maskAllowlist(raw);
  let text = masked.text;

  for (const pattern of WORD_SEPARATORS) {
    text = text.replace(pattern, SPLIT_TOKEN);
  }
  text = text.replace(PUNCTUATION_SEPARATOR, SPLIT_TOKEN);
  text = text.replace(COMMA_SEPARATOR, SPLIT_TOKEN);

  const names: string[] = [];
  const seen = new Set<string>();
  for (const part of text.split(SPLIT_TOKEN)) {
    const name = masked.restore(part.replace(/\s+/g, ' ').trim()).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }

  return names;
}

/**
 * Split a composer tag into individual names. It reuses artist rules, then
 * additionally splits semicolons and slashes, including without surrounding
 * whitespace (for example "jacques dutronc/jacques lanzmann").
 */
export function parseComposers(
  value: string | null | undefined,
): string[] {
  const names: string[] = [];
  const seen = new Set<string>();

  for (const part of parseArtists(value)) {
    for (const piece of part.split(/\s*[;/]\s*/u)) {
      const name = piece.replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(name);
    }
  }

  return names;
}
