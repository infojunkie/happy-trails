import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import pg from 'pg';
import {
  config,
  musicTable,
  parseArtistAllowlistFile,
} from '../src/server/config.ts';
import {
  CATEGORY_LABEL,
  entryTotal,
  finalizeCandidates,
  generateCandidates,
  loadDenylist,
  mergeAllowlist,
  scanDiscogs,
  writeAllowlistFile,
} from './lib/artist-allowlist-audit.mjs';

/**
 * Find ARTIST_ALLOWLIST_FILE candidates by comparing the raw artist tags in the
 * library with the primary artist names and name variations in a Discogs
 * artists dump.
 *
 * Usage:
 *   node --import tsx scripts/audit-artist-allowlist.mjs <artists.xml[.gz]> \
 *     [--write-allowlist]
 *
 * A candidate is a name that spans a boundary the current parser splits:
 * either a whole name such as "Earth, Wind & Fire", or a name whose trailing
 * punctuation was taken for a separator, such as "Bigre !" in
 * "Bigre ! & Célia Kameni".
 *
 * Candidates are classified before output:
 * - member billing: a split part exactly matches one of the entry's members,
 *   so the tag bills that member with others;
 * - established artist part: a split part is itself an established artist in
 *   the library, so masking the name would hide that artist's discography
 *   (for example "Béla Fleck & The Flecktones" vs a solo "Béla Fleck");
 * - group: the Discogs entry lists members and no part is established alone;
 * - name punctuation: the split is internal to a name (commas, periods, ...);
 * - uncertain: a collaboration connector without member data;
 * - variation match: only a Discogs name variation matches the candidate, not
 *   the entry's primary name.
 * Only groups and name-punctuation names are paste-ready; the other
 * categories are held back for review.
 *
 * stdout is the merged ARTIST_ALLOWLIST_FILE, sorted alphabetically with
 * duplicates removed: the current entries plus new confirmed candidates, one
 * per line. With
 * `--write-allowlist` the script atomically replaces ARTIST_ALLOWLIST_FILE
 * with that merged list after reading the current entries. The match report,
 * including the review list, goes to stderr.
 *
 * Candidates whose own name, matched Discogs primary name, or matched name
 * variation is already in ARTIST_ALLOWLIST_FILE are reported under an
 * "overridden by ARTIST_ALLOWLIST_FILE" section instead of the review list.
 * Candidates that are only a nested sub-span of a larger raw tag whose full
 * string also matches a Discogs entry are reported as ignored fragments and
 * never added (for example "Wind & Fire" inside "Earth, Wind & Fire").
 * The allowlist is re-read after scanning so edits made during the run are
 * reflected in the report and the rewritten file.
 *
 * An optional ARTIST_DENYLIST_FILE (default: artist-denylist.txt at the
 * project root when it exists) lists names that must never be suggested again,
 * one per line.
 */

const args = process.argv.slice(2);
let dumpPath = null;
let writeAllowlist = false;
for (const arg of args) {
  if (arg === '--write-allowlist') {
    writeAllowlist = true;
  } else if (!dumpPath) {
    dumpPath = arg;
  } else {
    console.error(`[audit] unexpected argument: ${arg}`);
    process.exit(1);
  }
}
if (!dumpPath) {
  console.error(
    'Usage: node --import tsx scripts/audit-artist-allowlist.mjs ' +
      '<artists.xml[.gz]> [--write-allowlist]',
  );
  process.exit(1);
}
if (!fs.existsSync(dumpPath)) {
  console.error(`[audit] Discogs dump not found: ${dumpPath}`);
  process.exit(1);
}

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const denylist = loadDenylist(
  process.env.ARTIST_DENYLIST_FILE,
  projectRoot,
);
if (denylist.length > 0) {
  process.stderr.write(
    `[audit] ${denylist.length.toLocaleString()} denylist entries loaded.\n`,
  );
}

const pool = new pg.Pool(
  config.databaseUrl ? { connectionString: config.databaseUrl } : {},
);

let rows;
try {
  const result = await pool.query(`
    SELECT raw, SUM(n)::int AS count
    FROM (
      SELECT m.artist AS raw, COUNT(*)::int AS n
      FROM ${musicTable} m
      WHERE m.fs_online IS NOT FALSE
        AND m.artist IS NOT NULL AND btrim(m.artist) <> ''
      GROUP BY 1
      UNION ALL
      SELECT m.album_artist AS raw, COUNT(*)::int AS n
      FROM ${musicTable} m
      WHERE m.fs_online IS NOT FALSE
        AND m.album_artist IS NOT NULL AND btrim(m.album_artist) <> ''
      GROUP BY 1
    ) combined
    GROUP BY raw
    ORDER BY count DESC, raw
  `);
  rows = result.rows;
} catch (error) {
  console.error(`[audit] Database query failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
if (!rows) process.exit();

const { candidates, splitValues } = generateCandidates(rows, {
  allowlist: config.artistAllowlist,
  denylist,
});

process.stderr.write(
  `[audit] ${rows.length.toLocaleString()} distinct raw artist values, ` +
    `${splitValues.toLocaleString()} split by the current rules, ` +
    `${candidates.size.toLocaleString()} candidate names.\n`,
);

const source = dumpPath.endsWith('.gz')
  ? fs.createReadStream(dumpPath).pipe(createGunzip())
  : fs.createReadStream(dumpPath);
const lines = readline.createInterface({ input: source, crlfDelay: Infinity });
const artistCount = await scanDiscogs(lines, candidates, {
  onProgress: (count) => {
    process.stderr.write(
      `[audit] ${count.toLocaleString()} Discogs artists scanned\n`,
    );
  },
});

// Re-read the allowlist after the scan so edits made while the audit ran are
// reflected in the report and the overwritten file.
let allowlistEntries = config.artistAllowlist;
if (
  config.artistAllowlistPath &&
  fs.existsSync(config.artistAllowlistPath)
) {
  try {
    allowlistEntries = parseArtistAllowlistFile(
      config.artistAllowlistPath,
    );
  } catch (error) {
    console.warn(
      '[audit] could not re-read ARTIST_ALLOWLIST_FILE; ' +
        'using the startup entries: ' +
        (error instanceof Error ? error.message : String(error)),
    );
  }
}

const {
  outputMatches,
  reviewMatches,
  overriddenMatches,
  fragmentMatches,
} = finalizeCandidates(candidates, { allowlist: allowlistEntries });
const { outputNames, appended, carried, duplicates } = mergeAllowlist(
  allowlistEntries,
  outputMatches,
);

process.stderr.write(
  `[audit] ${artistCount.toLocaleString()} Discogs artists scanned; ` +
    `${(outputMatches.length +
      reviewMatches.length +
      overriddenMatches.length +
      fragmentMatches.length).toLocaleString()} ` +
    'candidates found ' +
    `(${appended.toLocaleString()} new confirmed, ` +
    `${reviewMatches.length.toLocaleString()} for review, ` +
    `${overriddenMatches.length.toLocaleString()} overridden by allowlist, ` +
    `${fragmentMatches.length.toLocaleString()} ignored fragments).\n` +
    `[audit] ${carried.toLocaleString()} current allowlist entries carried` +
    `${duplicates > 0 ? ` (${duplicates.toLocaleString()} duplicate(s) removed)` : ''}; ` +
    `output has ${outputNames.length.toLocaleString()} entries.\n`,
);

const writeEntry = (
  entry,
  label = CATEGORY_LABEL[entry.category],
) => {
  const rawEntries = [...entry.raws.entries()].sort(
    (left, right) => right[1] - left[1],
  );
  const count = entryTotal(entry);
  const samples = rawEntries
    .slice(0, 3)
    .map(([raw, n]) => `${raw} (${n})`)
    .join('; ');
  process.stderr.write(
    `  ${String(count).padStart(6)}  ${entry.value}  ` +
      `[${label}]  ->  ` +
      `${[...entry.discogs].join(' / ')}\n` +
      `          seen in: ${samples}${rawEntries.length > 3 ? '; …' : ''}\n`,
  );
  if (entry.category === 'member-billing' && entry.memberEvidence?.length) {
    process.stderr.write(
      `          member billing: ${entry.memberEvidence.join(', ')}\n`,
    );
  }
  if (entry.category === 'independent-part' && entry.evidence?.length) {
    process.stderr.write(
      `          established: ${entry.evidence
        .map(([part, n]) => `${part} (${n} rows)`)
        .join(', ')}; candidate: ${count} rows\n`,
    );
  }
  if (entry.category === 'variation-match' && entry.variationMatches?.size) {
    const examples = [...entry.variationMatches.values()]
      .slice(0, 3)
      .map(({ variation, primary }) => `"${variation}" → ${primary}`)
      .join('; ');
    process.stderr.write(
      `          name variation: ${examples}` +
        `${entry.variationMatches.size > 3 ? '; …' : ''}\n`,
    );
  }
};
for (const match of outputMatches) writeEntry(match);
if (reviewMatches.length > 0) {
  process.stderr.write(
    `\n[audit] ${reviewMatches.length} match(es) held back for review ` +
      '(member billing / established artist part / uncertain / ' +
      'name variation):\n',
  );
  for (const match of reviewMatches) writeEntry(match);
}
if (overriddenMatches.length > 0) {
  process.stderr.write(
    `\n[audit] ${overriddenMatches.length} match(es) overridden by ` +
      'ARTIST_ALLOWLIST_FILE:\n',
  );
  for (const match of overriddenMatches) {
    writeEntry(match, 'overridden by existing allowlist');
    process.stderr.write(
      `          allowlist: ${match.overriddenBy.join(', ')}\n`,
    );
  }
}
if (fragmentMatches.length > 0) {
  process.stderr.write(
    `\n[audit] ${fragmentMatches.length} candidate fragment(s) ignored ` +
      '(nested in a larger matched name):\n',
  );
  for (const match of fragmentMatches) {
    writeEntry(match, 'ignored: fragment of a larger match');
    process.stderr.write(
      `          fragment of: ${match.fragmentOf}\n`,
    );
  }
}

if (outputNames.length > 0) {
  process.stdout.write(`${outputNames.join('\n')}\n`);
}

if (writeAllowlist) {
  if (!config.artistAllowlistPath) {
    console.error(
      '[audit] ARTIST_ALLOWLIST_FILE is not configured; cannot overwrite it.',
    );
    process.exitCode = 1;
  } else {
    try {
      const target = writeAllowlistFile(
        config.artistAllowlistPath,
        outputNames,
      );
      process.stderr.write(
        `[audit] wrote ${outputNames.length} entries to ${target}\n`,
      );
    } catch (error) {
      console.error(
        `[audit] could not overwrite ${config.artistAllowlistPath}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      process.exitCode = 1;
    }
  }
}
