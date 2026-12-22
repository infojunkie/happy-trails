import { Readable } from 'node:stream';
import { createApp } from '../../src/server/app.js';
import { createFixtureContext } from './library.js';

const port = Number.parseInt(process.env.UI_PORT ?? '4173', 10);

/** Silent WAV bytes for the optional slow-streaming test mode. */
function silentWav(seconds: number): Buffer {
  const rate = 8_000;
  const samples = Math.round(seconds * rate);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

async function* pacedChunks(
  body: Buffer,
  initialBytes: number,
  chunkBytes: number,
  delayMs: number,
): AsyncGenerator<Buffer> {
  let offset = 0;
  let first = true;
  while (offset < body.length) {
    if (!first) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    first = false;
    const size = offset === 0 ? initialBytes : chunkBytes;
    const chunk = body.subarray(offset, Math.min(offset + size, body.length));
    offset += chunk.length;
    yield chunk;
  }
}

const context = await createFixtureContext({
  artworkFiles: new Map([
    [
      'covers/abbey.jpg',
      new Map([
        ['Artwork.pdf', Buffer.from('%PDF-1.4\nfixture artwork\n')],
        ['Booklet.pdf', Buffer.from('%PDF-1.4\nfixture booklet\n')],
      ]),
    ],
  ]),
  // Ensure both facet-search inputs are visible in the UI (more than 12 tags).
  extraRows: [
    {
      album: 'Kraftwerk',
      artist: 'Kraftwerk',
      year: 1974,
      track_count: 5,
      duration: 1900,
      latest: '2014-01-01T10:00:00',
      genres: 'Electronic,Krautrock,Germany',
      track_artists: ['Kraftwerk'],
      composers: ['Ralf Hütter, Florian Schneider'],
      comments: null,
      cover_path: '',
      title_track: false,
    },
    {
      album: 'Madredeus',
      artist: 'Madredeus',
      year: 1990,
      track_count: 10,
      duration: 2600,
      latest: '2013-01-01T10:00:00',
      genres: 'Folk,Fado,Portugal',
      track_artists: ['Madredeus'],
      composers: ['Pedro Ayres Magalhães'],
      comments: null,
      cover_path: '',
      title_track: false,
    },
    {
      album: 'Paolo Conte',
      artist: 'Paolo Conte',
      year: 1987,
      track_count: 6,
      duration: 2100,
      latest: '2012-01-01T10:00:00',
      genres: 'Jazz,Chanson,Italy',
      track_artists: ['Paolo Conte'],
      composers: ['Paolo Conte'],
      comments: null,
      cover_path: '',
      title_track: false,
    },
    // Enough genres and regions to exercise the +N expansion in album cards,
    // the album dialog, and track rows.
    {
      album: 'World Sampler',
      artist: 'Various Artists',
      year: 2020,
      track_count: 1,
      duration: 240,
      latest: '2024-06-01T10:00:00',
      genres:
        'Folk,Pop,Jazz,Blues,Soul,Funk,Rock,Reggae,Brazil,France,Spain,Italy,Germany,Portugal,Japan,USA',
      track_artists: ['Various Artists'],
      composers: [],
      comments: null,
      cover_path: '',
      title_track: false,
    },
  ],
  trackSeries: new Map([['World Sampler', 'Covers Collection']]),
});

// Dedicated tests can opt into a slow streaming WAV so an interrupted server
// cuts off the active track partway through rather than delivering it whole.
const slowSeconds = Number.parseInt(process.env.UI_SLOW_AUDIO_SECONDS ?? '', 10);
if (Number.isFinite(slowSeconds) && slowSeconds > 0) {
  const wav = silentWav(slowSeconds);
  const initialBytes = Number.parseInt(
    process.env.UI_SLOW_AUDIO_INITIAL_BYTES ?? '16384',
    10,
  );
  const chunkBytes = Number.parseInt(
    process.env.UI_SLOW_AUDIO_CHUNK_BYTES ?? '1024',
    10,
  );
  const delayMs = Number.parseInt(
    process.env.UI_SLOW_AUDIO_DELAY_MS ?? '100',
    10,
  );
  context.dependencies.playback.openStream = async (
    _client,
    _musicId,
    streamOptions = {},
  ) => {
    const total = wav.length;
    const headers: Record<string, string> = {
      'content-type': 'audio/wav',
      'accept-ranges': 'bytes',
    };
    let start = 0;
    let end = total - 1;
    let status = 200;
    const match = streamOptions.range
      ? /^bytes=(\d*)-(\d*)$/.exec(streamOptions.range.trim())
      : null;
    if (streamOptions.range && match) {
      const startRaw = match[1] ?? '';
      const endRaw = match[2] ?? '';
      start = startRaw ? Number(startRaw) : 0;
      end = endRaw ? Number(endRaw) : total - 1;
      if (!startRaw && endRaw) {
        start = Math.max(0, total - Number(endRaw));
        end = total - 1;
      }
      if (start >= total || start < 0) {
        return {
          stream: Readable.from([]),
          status: 416,
          headers: { ...headers, 'content-range': `bytes */${total}` },
        };
      }
      end = Math.min(end, total - 1);
      status = 206;
      headers['content-range'] = `bytes ${start}-${end}/${total}`;
    }
    const body = wav.subarray(start, end + 1);
    headers['content-length'] = String(body.length);
    const method = streamOptions.method ?? 'GET';
    return {
      stream:
        method === 'HEAD'
          ? Readable.from([])
          : Readable.from(
              pacedChunks(body, initialBytes, chunkBytes, delayMs),
            ),
      status,
      headers,
    };
  };
}

const server = createApp(context.dependencies).listen(port, '127.0.0.1', () => {
  console.log(`[ui-fixture] listening on http://127.0.0.1:${port}`);
});

let shuttingDown = false;
function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close(() => {
    context.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
