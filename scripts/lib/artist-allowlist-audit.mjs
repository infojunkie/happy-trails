import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArtists } from '../../src/server/artists.ts';
import { config } from '../../src/server/config.ts';
import { foldSearch } from '../../src/shared/text.ts';

/** A split part seen this often on its own looks like a separate artist. */
export const MIN_INDEPENDENT_COUNT = 3;
/** ... and must also carry this share of the candidate's occurrences. */
export const MIN_INDEPENDENT_RATIO = 0.1;

/** Punctuation that joins separate artists rather than one name. */
const COLLAB_PUNCTUATION = /[&+×/\\-]/u;
/** Configured word separators that act as collaboration connectors. */
const COLLAB_WORDS = new Set(
  config.artistSeparatorWords
    .map((word) => word.trim().replace(/\.+$/, '').toLowerCase())
    .filter(Boolean),
);

export const CATEGORY_LABEL = {
  group: 'group (Discogs members)',
  'member-billing': 'review: member billing',
  'independent-part': 'review: established artist part',
  'name-punctuation': 'name punctuation',
  uncertain: 'review: uncertain',
  'variation-match': 'review: name variation',
};

export function normalizeText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Comparison key for allowlist entries: case-insensitive, accents kept. */
export function allowlistKey(value) {
  return normalizeText(value).toLowerCase();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Locate each parsed part inside the normalized raw string, in order. */
function locateParts(text, parts) {
  const spans = [];
  let cursor = 0;
  for (const part of parts) {
    const pattern = escapeRegExp(part).replace(/\\?\s+/g, '\\s+');
    const match = new RegExp(pattern, 'u').exec(text.slice(cursor));
    if (!match) return null;
    const start = cursor + match.index;
    spans.push({ start, end: start + match[0].length });
    cursor = start + match[0].length;
  }
  return spans;
}

/** True when a separator between two parsed parts is a collab connector. */
function hasCollaborationSeparator(separator) {
  const punctuationRuns = separator.match(/[^\p{L}\p{N}\s]+/gu) ?? [];
  if (punctuationRuns.some((run) => COLLAB_PUNCTUATION.test(run))) {
    return true;
  }
  const word = normalizeText(separator)
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[^\p{L}\p{N}]+$/u, '');
  return COLLAB_WORDS.has(word);
}

export function decodeXml(value) {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,
    (entity, body) => {
      if (body === 'amp') return '&';
      if (body === 'lt') return '<';
      if (body === 'gt') return '>';
      if (body === 'quot') return '"';
      if (body === 'apos') return "'";
      const codePoint = body.startsWith('#x')
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(codePoint) && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : entity;
    },
  );
}

/** Read one literal name per line; blank lines are ignored. */
export function parseNameLines(contents) {
  return contents
    .replace(/^\uFEFF/u, '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function loadDenylist(configuredPath, projectRoot) {
  const configured = configuredPath?.trim();
  const filePath = configured
    ? path.isAbsolute(configured)
      ? configured
      : path.resolve(projectRoot, configured)
    : path.join(projectRoot, 'artist-denylist.txt');
  if (!configured && !fs.existsSync(filePath)) return [];

  let contents;
  try {
    contents = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    console.warn(
      `[audit] ARTIST_DENYLIST_FILE is not readable (${filePath}): ` +
        `${error instanceof Error ? error.message : String(error)}; ` +
        'ignoring it.',
    );
    return [];
  }
  return parseNameLines(contents);
}

/** Build candidate names from the distinct raw artist rows. */
export function generateCandidates(rows, { allowlist = [], denylist = [] } = {}) {
  /** folded raw value -> occurrence count, for standalone-part detection. */
  const rawCounts = new Map();
  for (const row of rows) {
    const key = foldSearch(normalizeText(row.raw));
    if (key) {
      rawCounts.set(
        key,
        (rawCounts.get(key) ?? 0) + Number(row.count ?? 0),
      );
    }
  }

  const existing = new Set(allowlist.map(allowlistKey).filter(Boolean));
  const denied = new Set(denylist.map(allowlistKey).filter(Boolean));

  /** folded candidate name -> { value, raws, discogs, styles, ... } */
  const candidates = new Map();
  let splitValues = 0;

  for (const row of rows) {
    const raw = normalizeText(row.raw);
    if (!raw) continue;

    const parts = parseArtists(raw);
    if (parts.length < 2) continue;
    splitValues += 1;

    const spans = locateParts(raw, parts);
    if (!spans) continue;

    const separators = [];
    for (let index = 0; index < spans.length - 1; index += 1) {
      separators.push(raw.slice(spans[index].end, spans[index + 1].start));
    }
    const independentParts = parts
      .map((part) => ({
        part: normalizeText(part),
        count: rawCounts.get(foldSearch(normalizeText(part))) ?? 0,
      }))
      .filter(
        ({ part, count }) =>
          count >= MIN_INDEPENDENT_COUNT && /[\p{L}\p{N}]/u.test(part),
      );
    // A comma can be name-internal ("Tyler, The Creator") or an artist-list
    // separator ("Artist A, Artist B"). Treat it as a collab connector only
    // when one of the pieces is established independently in the library.
    const hasComma = separators.some((separator) => separator.includes(','));
    const style =
      separators.some(hasCollaborationSeparator) ||
      (hasComma && independentParts.length > 0)
        ? 'collab'
        : 'name';

    const seen = new Set();
    const record = (entry, coveredParts) => {
      entry.styles.add(style);
      const coveredKeys = new Set(
        coveredParts
          .map((part) => foldSearch(normalizeText(part)))
          .filter(Boolean),
      );
      // Evidence must come from the parts that compose this candidate, not
      // from collaborators elsewhere in the raw tag.
      for (const { part, count } of independentParts) {
        if (!coveredKeys.has(foldSearch(part))) continue;
        entry.independent.set(
          part,
          Math.max(entry.independent.get(part) ?? 0, count),
        );
      }
      for (const part of coveredParts) {
        const display = normalizeText(part);
        const key = foldSearch(display);
        if (key) entry.parts.set(key, display);
      }
      entry.raws.set(
        raw,
        (entry.raws.get(raw) ?? 0) + Number(row.count ?? 0),
      );
    };
    const add = (candidate, start, end) => {
      const value = normalizeText(candidate);
      if (!value || seen.has(value)) return;
      seen.add(value);

      const key = foldSearch(value);
      const exclusionKey = allowlistKey(value);
      if (
        !key ||
        existing.has(exclusionKey) ||
        denied.has(exclusionKey)
      ) {
        return;
      }

      let entry = candidates.get(key);
      if (!entry) {
        entry = {
          value,
          raws: new Map(),
          discogs: new Set(),
          members: new Map(),
          parts: new Map(),
          styles: new Set(),
          independent: new Map(),
          primaryMatch: false,
          variationMatches: new Map(),
        };
        candidates.set(key, entry);
      }
      record(entry, parts.slice(start, end + 1));
    };

    for (let start = 0; start < spans.length; start += 1) {
      // Join consecutive fragments: "Earth", "Earth, Wind", full name, ...
      for (let end = start + 1; end < spans.length; end += 1) {
        add(raw.slice(spans[start].start, spans[end].end), start, end);
      }
      // Stop after a fragment's separator punctuation: "Bigre" -> "Bigre !".
      for (let end = start; end < spans.length - 1; end += 1) {
        const separator = raw.slice(spans[end].end, spans[end + 1].start);
        const leading = separator.length - separator.trimStart().length;
        const punctuation =
          /^[^\p{L}\p{N}\s]+/u.exec(separator.slice(leading))?.[0] ?? '';
        if (!punctuation) continue;
        add(
          raw.slice(
            spans[start].start,
            spans[end].end + leading + punctuation.length,
          ),
          start,
          end,
        );
      }
    }
  }

  return { candidates, splitValues };
}

/** Match Discogs artist blocks against the candidate map. */
export async function scanDiscogs(
  lines,
  candidates,
  { onProgress } = {},
) {
  let block = '';
  let artistCount = 0;
  for await (const line of lines) {
    if (!block) {
      if (!/^<artist(?:\s|>)/.test(line)) continue;
      block = line;
    } else {
      block += `\n${line}`;
    }
    if (!block.includes('</artist>')) continue;

    const artist = block;
    block = '';
    artistCount += 1;

    if (onProgress && artistCount % 1_000_000 === 0) {
      onProgress(artistCount);
    }

    const nameMatch = /<name(?:\s[^>]*)?>(.*?)<\/name>/su.exec(artist);
    if (!nameMatch) continue;
    const name = normalizeText(decodeXml(nameMatch[1]));
    if (!name) continue;

    const primaryHit = candidates.get(foldSearch(name));
    if (primaryHit) {
      primaryHit.discogs.add(name);
      primaryHit.primaryMatch = true;
    }

    const variationsBlock =
      /<namevariations>([\s\S]*?)<\/namevariations>/u.exec(artist);
    if (variationsBlock) {
      for (const variationMatch of variationsBlock[1].matchAll(
        /<name[^>]*>(.*?)<\/name>/gu,
      )) {
        const variation = normalizeText(
          decodeXml(variationMatch[1]),
        ).replace(/\s*\(\d+\)\s*$/u, '');
        if (!variation) continue;
        const variationKey = foldSearch(variation);
        const hit = candidates.get(variationKey);
        if (!hit) continue;
        hit.discogs.add(name);
        hit.variationMatches.set(variationKey, {
          variation,
          primary: name,
        });
      }
    }

    // Members only strengthen a candidate that matches this entry's primary
    // name; a variation of an unrelated entry must not change its category.
    if (!primaryHit) continue;
    const membersBlock = /<members>([\s\S]*?)<\/members>/u.exec(artist);
    if (!membersBlock) continue;
    for (const memberMatch of membersBlock[1].matchAll(
      /<name[^>]*>(.*?)<\/name>/gu,
    )) {
      const member = normalizeText(decodeXml(memberMatch[1])).replace(
        /\s*\(\d+\)\s*$/u,
        '',
      );
      if (!member) continue;
      primaryHit.members.set(foldSearch(member), member);
    }
  }
  return artistCount;
}

export function entryTotal(entry) {
  return [...entry.raws.values()].reduce(
    (total, count) => total + count,
    0,
  );
}

/**
 * Decide whether a matched Discogs name is safe to mask. A member whose exact
 * name is one of the split parts is a billing of that member with others; a
 * split part that is an established artist on its own should stay split so the
 * combined album remains reachable from that artist's discography. Both are
 * held for review. Other member entries are groups; name-internal punctuation
 * is safe; otherwise the name is uncertain.
 */
export function categorize(entry) {
  // A variation-only match is useful evidence but not a primary-name
  // assertion, so it never becomes paste-ready.
  if (!entry.primaryMatch && entry.variationMatches.size > 0) {
    return 'variation-match';
  }

  const threshold = Math.max(
    MIN_INDEPENDENT_COUNT,
    entryTotal(entry) * MIN_INDEPENDENT_RATIO,
  );
  entry.evidence = [...entry.independent.entries()].filter(
    ([, count]) => count >= threshold,
  );

  if (entry.members.size > 0) {
    const billing = [...entry.parts.entries()].filter(([key]) =>
      entry.members.has(key),
    );
    if (billing.length > 0) {
      entry.memberEvidence = billing.map(
        ([key, part]) => `${part} ↔ ${entry.members.get(key)}`,
      );
      return 'member-billing';
    }
    return entry.evidence.length > 0 ? 'independent-part' : 'group';
  }
  if (entry.evidence.length > 0) return 'independent-part';
  if (entry.styles.has('name')) return 'name-punctuation';
  return 'uncertain';
}

/**
 * Mark candidates that are only a sub-span of a larger raw tag which itself
 * matches a Discogs entry. "Wind & Fire" from "Earth, Wind & Fire" is a
 * fragment, not a separate artist; a name that is also a full raw tag is kept.
 */
function markFragments(matches) {
  const byKey = new Map(
    matches.map((entry) => [foldSearch(entry.value), entry]),
  );
  for (const entry of matches) {
    const value = normalizeText(entry.value);
    const isOwnRaw = [...entry.raws.keys()].some(
      (raw) => normalizeText(raw) === value,
    );
    if (isOwnRaw) continue;
    for (const raw of entry.raws.keys()) {
      const rawText = normalizeText(raw);
      if (rawText === value || !rawText.includes(value)) continue;
      const full = byKey.get(foldSearch(rawText));
      if (full && full !== entry) {
        entry.fragmentOf = rawText;
        break;
      }
    }
  }
}

/** Allowlist entries that cover a matched candidate or its Discogs entry. */
function allowlistCover(entry, allowlistByKey) {
  const covers = new Set();
  const consider = (name) => {
    const display = allowlistByKey.get(allowlistKey(name));
    if (display !== undefined) covers.add(display);
  };
  consider(entry.value);
  for (const name of entry.discogs) consider(name);
  for (const { variation, primary } of entry.variationMatches.values()) {
    consider(variation);
    consider(primary);
  }
  return [...covers];
}

/**
 * Classify every Discogs-matched candidate. Candidates whose own name, matched
 * primary name, or matched name variation is already in the allowlist are
 * reported separately as overridden instead of being suggested again.
 */
export function finalizeCandidates(candidates, { allowlist = [] } = {}) {
  const allowlistByKey = new Map();
  for (const name of allowlist) {
    const key = allowlistKey(name);
    if (key && !allowlistByKey.has(key)) allowlistByKey.set(key, name);
  }

  const matches = [...candidates.values()].filter(
    (entry) => entry.discogs.size > 0,
  );
  for (const entry of matches) {
    entry.category = categorize(entry);
    delete entry.overriddenBy;
    delete entry.fragmentOf;
  }
  const byName = (left, right) =>
    foldSearch(left.value).localeCompare(foldSearch(right.value));
  matches.sort(byName);
  markFragments(matches);

  const outputMatches = [];
  const reviewMatches = [];
  const overriddenMatches = [];
  const fragmentMatches = [];
  for (const entry of matches) {
    if (entry.fragmentOf) {
      fragmentMatches.push(entry);
      continue;
    }
    const covers = allowlistCover(entry, allowlistByKey);
    if (covers.length > 0) {
      entry.overriddenBy = covers;
      overriddenMatches.push(entry);
      continue;
    }
    if (
      entry.category === 'group' ||
      entry.category === 'name-punctuation'
    ) {
      outputMatches.push(entry);
    } else {
      reviewMatches.push(entry);
    }
  }

  return {
    matches,
    outputMatches,
    reviewMatches,
    overriddenMatches,
    fragmentMatches,
  };
}

/**
 * Merge current allowlist entries with new confirmed names: duplicates are
 * removed (case/whitespace-insensitive, keeping the first spelling), new names
 * are appended once, and the full list is sorted alphabetically.
 */
export function mergeAllowlist(allowlistEntries, outputMatches) {
  const outputNames = [];
  const outputKeys = new Set();
  let duplicates = 0;

  for (const name of allowlistEntries) {
    const key = allowlistKey(name);
    if (!key) continue;
    if (outputKeys.has(key)) {
      duplicates += 1;
      continue;
    }
    outputKeys.add(key);
    outputNames.push(name);
  }
  const carried = outputNames.length;

  let appended = 0;
  for (const entry of outputMatches) {
    const key = allowlistKey(entry.value);
    if (!key || outputKeys.has(key)) continue;
    outputKeys.add(key);
    outputNames.push(entry.value);
    appended += 1;
  }

  outputNames.sort((left, right) =>
    foldSearch(left).localeCompare(foldSearch(right)),
  );
  return { outputNames, appended, carried, duplicates };
}

/**
 * Atomically replace the allowlist file with one name per line. Writing to a
 * temp file in the same directory and renaming avoids truncating the file the
 * audit just read.
 */
export function writeAllowlistFile(filePath, entries) {
  let target = filePath;
  try {
    target = fs.realpathSync(filePath);
  } catch {
    // The file does not exist yet; write it directly by path.
  }

  const dir = path.dirname(target);
  const temp = path.join(
    dir,
    `.${path.basename(target)}.${process.pid}.${randomUUID()}.tmp`,
  );
  let mode = 0o644;
  try {
    mode = fs.statSync(target).mode & 0o777;
  } catch {
    // New file: use the default mode.
  }

  try {
    fs.writeFileSync(
      temp,
      entries.length > 0 ? `${entries.join('\n')}\n` : '',
      { encoding: 'utf8', mode },
    );
    fs.renameSync(temp, target);
    return target;
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Best-effort cleanup.
    }
    throw error;
  }
}
