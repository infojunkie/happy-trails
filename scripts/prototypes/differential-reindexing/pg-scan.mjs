// READ-ONLY benchmark of the PostgreSQL-side assumptions in
// docs/features/differential-reindexing.md. It runs SELECT/EXPLAIN/SET only and
// never modifies the source database.
//
// Requires explicit opt-in:
//   node --import tsx scripts/prototypes/differential-reindexing/pg-scan.mjs --run
// or:
//   ALLOW_PG_SCAN=1 node --import tsx scripts/prototypes/differential-reindexing/pg-scan.mjs

import pg from 'pg';
import { config, musicTable } from '../../../src/server/config.ts';

const allowRun =
  process.argv.includes('--run') || process.env.ALLOW_PG_SCAN === '1';
if (!allowRun) {
  console.log(
    [
      'This script runs read-only benchmark queries against the PostgreSQL',
      'database configured in .env / DATABASE_URL (or PG* variables).',
      'It does not modify the database, but it does scan the music table.',
      '',
      'Run it explicitly with --run (or ALLOW_PG_SCAN=1):',
      '  node --import tsx scripts/prototypes/differential-reindexing/pg-scan.mjs --run',
    ].join('\n'),
  );
  process.exit(0);
}

const ALBUM_ARTIST = `COALESCE(NULLIF(m.album_artist, ''), NULLIF(m.artist, ''), 'Unknown Artist')`;
const IGNORE_PREDICATE = `NOT EXISTS (
  SELECT 1 FROM unnest($1::text[]) AS ignored(folder)
   WHERE starts_with(m.path, ignored.folder || '/')
)`;
const INCLUDE_PREDICATE = `m.fs_online IS NOT FALSE AND ${IGNORE_PREDICATE}`;

// Canonical projection covering every field used by ALBUM_QUERY and
// TRACK_INDEX_QUERY (plus comment for album_comments). The exact encoding is
// illustrative; the benchmark measures hashing a full scan in PostgreSQL.
const ROW_HASH = `md5(jsonb_build_array(
  m.id,
  m.title,
  m.artist,
  ${ALBUM_ARTIST},
  m.album,
  m.composer,
  m.comment,
  m.genre,
  m.year,
  m.track,
  m.disc,
  m.duration,
  to_char(m.date, 'YYYY-MM-DD"T"HH24:MI:SS'),
  lower(substring(m.path from '\\.([^./]+)$')),
  m.path
)::text)`;

const FINGERPRINT_SQL = `
  SELECT
    COUNT(*)::int AS tracks,
    COALESCE(to_char(MAX(m.date), 'YYYY-MM-DD"T"HH24:MI:SS'), '') AS max_date,
    COALESCE(to_char(MAX(m.mdate), 'YYYY-MM-DD"T"HH24:MI:SS'), '') AS max_mdate,
    COALESCE(SUM(m.filesize), 0)::text AS total_size,
    COALESCE(MAX(m.id), 0)::int AS max_id
  FROM ${musicTable} m
  WHERE ${INCLUDE_PREDICATE}
`;

function elapsedMs(started) {
  return Math.round(Number(process.hrtime.bigint() - started) / 1e6);
}

async function timed(label, fn) {
  const started = process.hrtime.bigint();
  const result = await fn();
  return { label, ms: elapsedMs(started), result };
}

async function main() {
  const client = new pg.Client({
    ...(config.databaseUrl ? { connectionString: config.databaseUrl } : {}),
    application_name: 'happy-trails-differential-prototype',
  });
  await client.connect();
  const findings = {};
  try {
    await client.query("SET statement_timeout = '120s'");

    const count = await timed('count included rows', () =>
      client.query(
        `SELECT COUNT(*)::int AS n FROM ${musicTable} m WHERE ${INCLUDE_PREDICATE}`,
        [config.ignoreFolders],
      ),
    );
    const includedRows = Number(count.result.rows[0].n);
    findings.includedRows = includedRows;
    console.log(`Included rows: ${includedRows} (${count.ms} ms)`);

    const fingerprint = await timed('fingerprint', () =>
      client.query(FINGERPRINT_SQL, [config.ignoreFolders]),
    );
    findings.fingerprintMs = fingerprint.ms;
    findings.fingerprint = fingerprint.result.rows[0];
    console.log(
      `Fingerprint query: ${fingerprint.ms} ms (${JSON.stringify(fingerprint.result.rows[0])})`,
    );

    const mdateStats = await timed('mdate stats', () =>
      client.query(
        `SELECT
           COUNT(*) FILTER (WHERE m.mdate IS NULL)::int AS null_mdate,
           COUNT(*) FILTER (WHERE m.mdate IS NOT NULL)::int AS set_mdate,
           MAX(m.mdate) AS max_mdate,
           MIN(m.mdate) AS min_mdate
         FROM ${musicTable} m
         WHERE ${INCLUDE_PREDICATE}`,
        [config.ignoreFolders],
      ),
    );
    findings.mdateStats = mdateStats.result.rows[0];
    findings.mdateStatsMs = mdateStats.ms;
    console.log(`mdate stats (${mdateStats.ms} ms):`, mdateStats.result.rows[0]);

    const triggers = await client.query(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid = $1::regclass AND NOT tgisinternal
        ORDER BY tgname`,
      [musicTable],
    );
    findings.triggers = triggers.rows.map((row) => row.tgname);
    console.log('Non-internal triggers on music:', findings.triggers);

    const indexes = await client.query(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = $1 AND tablename = $2
        ORDER BY indexname`,
      [config.schema, config.table],
    );
    findings.indexes = indexes.rows.map((row) => row.indexname);
    console.log('Indexes on music:', findings.indexes.join(', '));

    // Keyset-paginated scan + per-row hash, as the manifest diff would read it.
    const pageSize = 20_000;
    let lastId = 0;
    let scanned = 0;
    let pages = 0;
    let sampleHash = null;
    let hashPatternOk = true;
    const scanStarted = process.hrtime.bigint();
    while (true) {
      const page = await client.query(
        `SELECT m.id, ${ROW_HASH} AS hash
           FROM ${musicTable} m
          WHERE ${INCLUDE_PREDICATE} AND m.id > $2
          ORDER BY m.id
          LIMIT $3`,
        [config.ignoreFolders, lastId, pageSize],
      );
      if (page.rows.length === 0) break;
      if (sampleHash === null) {
        sampleHash = String(page.rows[0].hash);
        hashPatternOk = /^[0-9a-f]{32}$/.test(sampleHash);
      }
      scanned += page.rows.length;
      pages += 1;
      lastId = Number(page.rows[page.rows.length - 1].id);
      if (page.rows.length < pageSize) break;
    }
    findings.manifestScan = {
      rows: scanned,
      pages,
      ms: elapsedMs(scanStarted),
      sampleHash,
      hashPatternOk,
    };
    console.log(
      `Manifest hash scan: ${scanned} rows in ${pages} pages, ` +
        `${findings.manifestScan.ms} ms (hash pattern ok: ${hashPatternOk})`,
    );

    // Watermark query plan: does the mdate index get used?
    const watermarkPlan = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS)
       SELECT m.id, m.mdate
         FROM ${musicTable} m
        WHERE ${INCLUDE_PREDICATE}
          AND m.mdate > $2::timestamp
        ORDER BY m.mdate`,
      [config.ignoreFolders, '9999-01-01 00:00:00'],
    );
    findings.watermarkPlan = watermarkPlan.rows.map((row) => row['QUERY PLAN']);
    console.log('Watermark EXPLAIN (future timestamp, zero rows):');
    console.log(findings.watermarkPlan.join('\n'));

    const keysetPlan = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS)
       SELECT m.id, ${ROW_HASH}
         FROM ${musicTable} m
        WHERE ${INCLUDE_PREDICATE} AND m.id > $2
        ORDER BY m.id
        LIMIT 20000`,
      [config.ignoreFolders, 0],
    );
    findings.keysetPlan = keysetPlan.rows.map((row) => row['QUERY PLAN']);
    console.log('Keyset page EXPLAIN (first 20k page):');
    console.log(findings.keysetPlan.join('\n'));

    // Targeted album aggregate query for a real album/artist pair.
    const sample = await client.query(
      `SELECT m.album, ${ALBUM_ARTIST} AS artist
         FROM ${musicTable} m
        WHERE ${INCLUDE_PREDICATE}
        LIMIT 1`,
      [config.ignoreFolders],
    );
    if (sample.rows.length > 0) {
      const album = sample.rows[0].album;
      const artist = sample.rows[0].artist;
      const albumQuery = await timed('targeted album aggregate', () =>
        client.query(
          `SELECT
             COUNT(*)::int AS track_count,
             COALESCE(SUM(m.duration), 0)::int AS duration,
             MIN(m.year)::int AS year,
             to_char(MAX(m.date), 'YYYY-MM-DD"T"HH24:MI:SS') AS latest
           FROM ${musicTable} m
           WHERE ${INCLUDE_PREDICATE}
             AND ${ALBUM_ARTIST} = $2
             AND m.album = $3`,
          [config.ignoreFolders, artist, album],
        ),
      );
      findings.targetedAlbum = {
        album,
        artist,
        ms: albumQuery.ms,
        row: albumQuery.result.rows[0],
      };
      console.log(
        `Targeted album aggregate (${albumQuery.ms} ms): ` +
          `${JSON.stringify(albumQuery.result.rows[0])} for ${JSON.stringify(artist)} / ${JSON.stringify(album)}`,
      );
    }

    console.log('\nSummary:');
    console.log(JSON.stringify(findings, null, 2));
  } finally {
    await client.end().catch(() => undefined);
  }
}

await main().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});
