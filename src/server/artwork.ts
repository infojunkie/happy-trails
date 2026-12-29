import { createHash } from 'node:crypto';
import type { AlbumPdf } from '../shared/types.js';
import { config } from './config.js';
import { DsmClient, type FileStream } from './dsm.js';

const AVAILABLE_TTL_MS = 10 * 60_000;
const MISSING_TTL_MS = 2 * 60_000;
const MAX_CACHE_ENTRIES = 1000;
const ERROR_LOG_INTERVAL_MS = 60_000;

interface PdfListEntry {
  pdfs: AlbumPdf[];
  expiresAt: number;
}

function sharePathForMediaPath(value: string): string | null {
  const normalized = value.trim().replaceAll('\\', '/').replace(/\/+$/, '');
  if (!normalized.startsWith('/')) return null;
  const sharePath = normalized.replace(/^\/volume\d+(?=\/)/, '');
  return sharePath && sharePath !== '/' ? sharePath : null;
}

/**
 * Translate a mediaserver file path into its album folder in the share
 * namespace expected by FileStation. Media files are recorded as
 * `/volume1/music/...`; FileStation addresses the same files as `/music/...`.
 */
export function albumFolderPathFor(filePath: string): string | null {
  const sharePath = sharePathForMediaPath(filePath);
  if (!sharePath) return null;
  const separator = sharePath.lastIndexOf('/');
  if (separator < 1) return null;
  return sharePath.slice(0, separator);
}

/** Translate a mediaserver folder path to a FileStation folder path. */
export function shareFolderPathFor(folderPath: string): string | null {
  return sharePathForMediaPath(folderPath);
}

/** Whether a single path segment is a PDF booklet filename. */
export function isPdfFilename(name: string): boolean {
  return (
    name.length > '.pdf'.length &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0') &&
    /\.pdf$/i.test(name)
  );
}

/** Validate a PDF path relative to an album folder. */
export function isPdfRelativePath(value: string): boolean {
  if (!value || value.startsWith('/') || value.endsWith('/')) return false;
  if (value.includes('\\') || value.includes('\0')) return false;
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return false;
  }
  const base = segments[segments.length - 1] ?? '';
  return isPdfFilename(base);
}

/** The pill label for a PDF: its filename with only the final extension removed. */
export function pdfLabelFor(name: string): string {
  return name.replace(/\.pdf$/i, '');
}

/** Build the list entry for one PDF path relative to the album folder. */
export function pdfEntryFor(relativePath: string): AlbumPdf {
  const separator = relativePath.lastIndexOf('/');
  const baseName =
    separator >= 0 ? relativePath.slice(separator + 1) : relativePath;
  const folder = separator >= 0 ? relativePath.slice(0, separator) : '';
  const label = pdfLabelFor(baseName);
  return {
    name: relativePath,
    label: folder ? `${folder} — ${label}` : label,
  };
}

const PDF_NAME_COLLATOR = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
});

/** Natural, case-insensitive filename comparison for the PDF pills. */
export function comparePdfNames(left: string, right: string): number {
  return PDF_NAME_COLLATOR.compare(left, right);
}

/** Root PDFs come first, then children sorted naturally by relative path. */
export function comparePdfEntries(left: AlbumPdf, right: AlbumPdf): number {
  return (
    left.name.split('/').length - right.name.split('/').length ||
    comparePdfNames(left.name, right.name)
  );
}

const MAX_PDF_FOLDERS = 200;
const MAX_PDF_DEPTH = 6;

/** Common Synology album-art filenames, in preference order. */
const ORIGINAL_COVER_NAMES = [
  'Folder.jpg',
  'folder.jpg',
  'Cover.jpg',
  'cover.jpg',
  'front.jpg',
  'Folder.jpeg',
  'cover.jpeg',
  'Folder.png',
  'folder.png',
  'Cover.png',
  'cover.png',
] as const;

interface OriginalCoverEntry {
  path: string | null;
  expiresAt: number;
}

interface CoverDigestEntry {
  digest: string;
  expiresAt: number;
}

/**
 * Lists and streams the PDF booklets in an album folder through the optional
 * Synology service account. The folder listing is cached briefly so opening
 * the same album repeatedly does not query the NAS every time.
 */
export class ArtworkService {
  private readonly dsm: DsmClient | null;
  private readonly pdfLists = new Map<string, PdfListEntry>();
  private readonly pendingLists = new Map<string, Promise<AlbumPdf[]>>();
  private readonly originalCovers = new Map<string, OriginalCoverEntry>();
  private readonly coverDigests = new Map<string, CoverDigestEntry>();
  private lastErrorLog = 0;

  constructor(dsmOverride?: DsmClient | null) {
    this.dsm =
      dsmOverride === undefined
        ? config.dsm
          ? new DsmClient(config.dsm)
          : null
        : dsmOverride;
    if (dsmOverride === undefined) {
      console.log(
        this.dsm
          ? `[artwork] Synology FileStation artwork enabled (${config.dsm?.url})`
          : '[artwork] Synology artwork disabled (set DSM_URL/DSM_USER/DSM_PASS or DSADDR/DSUSER/DSPASSWD)',
      );
    }
  }

  async listArtworks(filePath: string): Promise<AlbumPdf[]> {
    const dsm = this.dsm;
    if (!dsm) return [];

    const folder = albumFolderPathFor(filePath);
    if (!folder) return [];

    const now = Date.now();
    const cached = this.pdfLists.get(folder);
    if (cached && cached.expiresAt > now) {
      this.pdfLists.delete(folder);
      this.pdfLists.set(folder, cached);
      return cached.pdfs;
    }
    if (cached) this.pdfLists.delete(folder);

    const inFlight = this.pendingLists.get(folder);
    if (inFlight) return inFlight;

    const load = this.loadPdfList(dsm, folder).finally(() => {
      this.pendingLists.delete(folder);
    });
    this.pendingLists.set(folder, load);
    return load;
  }

  async openArtwork(
    filePath: string,
    relativePath: string,
    range?: string,
  ): Promise<FileStream | null> {
    const dsm = this.dsm;
    if (!dsm || !isPdfRelativePath(relativePath)) return null;

    const folder = albumFolderPathFor(filePath);
    if (!folder) return null;

    try {
      return await dsm.openFile(`${folder}/${relativePath}`, range);
    } catch (error) {
      this.logError(error);
      throw error;
    }
  }

  /**
   * Open a full-resolution album cover from the album folder. Synology's
   * AudioStation cover API only serves a 480px JPEG; the original is usually
   * `Folder.jpg` (or a similarly named image) next to the tracks.
   */
  async openOriginalCover(
    filePath: string,
    range?: string,
  ): Promise<FileStream | null> {
    const dsm = this.dsm;
    if (!dsm) return null;

    const folder = albumFolderPathFor(filePath);
    if (!folder) return null;

    const path = await this.findOriginalCover(dsm, folder);
    if (!path) return null;

    try {
      return await dsm.openFile(path, range, {
        accept: 'image/*',
        contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
      });
    } catch (error) {
      this.originalCovers.delete(folder);
      this.logError(error);
      throw error;
    }
  }

  /**
   * Resolve the FileStation path of the cover file in a folder without opening
   * it. Used to compare a disc cover with the album's root cover.
   */
  async originalCoverFile(filePath: string): Promise<string | null> {
    const dsm = this.dsm;
    if (!dsm) return null;
    const folder = albumFolderPathFor(filePath);
    if (!folder) return null;
    return this.findOriginalCover(dsm, folder);
  }

  /** Whether two FileStation image files have identical contents. */
  async coverFilesEqual(left: string, right: string): Promise<boolean> {
    if (left === right) return true;
    const [leftDigest, rightDigest] = await Promise.all([
      this.coverDigest(left),
      this.coverDigest(right),
    ]);
    return (
      leftDigest !== null &&
      rightDigest !== null &&
      leftDigest === rightDigest
    );
  }

  private async coverDigest(filePath: string): Promise<string | null> {
    const dsm = this.dsm;
    if (!dsm) return null;
    const now = Date.now();
    const cached = this.coverDigests.get(filePath);
    if (cached && cached.expiresAt > now) {
      this.coverDigests.delete(filePath);
      this.coverDigests.set(filePath, cached);
      return cached.digest;
    }
    this.coverDigests.delete(filePath);

    let file;
    try {
      file = await dsm.openFile(filePath, undefined, {
        accept: 'image/*',
        contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
      });
    } catch (error) {
      this.logError(error);
      return null;
    }
    if (!file) return null;

    try {
      const hash = createHash('sha256');
      for await (const chunk of file.stream) {
        hash.update(chunk as Buffer);
      }
      const digest = hash.digest('hex');
      this.coverDigests.delete(filePath);
      this.coverDigests.set(filePath, {
        digest,
        expiresAt: now + AVAILABLE_TTL_MS,
      });
      while (this.coverDigests.size > MAX_CACHE_ENTRIES) {
        const oldest = this.coverDigests.keys().next().value;
        if (oldest === undefined) break;
        this.coverDigests.delete(oldest);
      }
      return digest;
    } catch (error) {
      file.stream.destroy();
      this.logError(error);
      return null;
    }
  }

  private async findOriginalCover(
    dsm: DsmClient,
    folder: string,
  ): Promise<string | null> {
    const now = Date.now();
    const cached = this.originalCovers.get(folder);
    if (cached && cached.expiresAt > now) {
      this.originalCovers.delete(folder);
      this.originalCovers.set(folder, cached);
      return cached.path;
    }
    this.originalCovers.delete(folder);

    let entries;
    try {
      entries = await dsm.listFiles(folder);
    } catch (error) {
      this.logError(error);
      return null;
    }
    const names = new Set(
      entries.filter((entry) => !entry.isdir).map((entry) => entry.name),
    );
    const name = ORIGINAL_COVER_NAMES.find((candidate) => names.has(candidate));
    if (name) {
      const path = `${folder}/${name}`;
      this.storeOriginalCover(folder, path);
      return path;
    }

    this.storeOriginalCover(folder, null);
    return null;
  }

  private storeOriginalCover(folder: string, path: string | null): void {
    this.originalCovers.delete(folder);
    this.originalCovers.set(folder, {
      path,
      expiresAt:
        Date.now() + (path ? AVAILABLE_TTL_MS : MISSING_TTL_MS),
    });
    while (this.originalCovers.size > MAX_CACHE_ENTRIES) {
      const oldest = this.originalCovers.keys().next().value;
      if (oldest === undefined) break;
      this.originalCovers.delete(oldest);
    }
  }

  private async loadPdfList(
    dsm: DsmClient,
    folder: string,
  ): Promise<AlbumPdf[]> {
    const pdfs: AlbumPdf[] = [];
    const queue: Array<{ folder: string; relative: string; depth: number }> = [
      { folder, relative: '', depth: 0 },
    ];
    const visited = new Set<string>();
    let listed = 0;
    while (
      queue.length > 0 &&
      listed < MAX_PDF_FOLDERS
    ) {
      const current = queue.shift();
      if (!current || visited.has(current.folder)) continue;
      visited.add(current.folder);
      listed += 1;

      let entries;
      try {
        entries = await dsm.listFiles(current.folder);
      } catch (error) {
        this.logError(error);
        continue;
      }

      const childFolders: string[] = [];
      for (const entry of entries) {
        const relative = current.relative
          ? `${current.relative}/${entry.name}`
          : entry.name;
        if (entry.isdir) {
          if (current.depth < MAX_PDF_DEPTH) childFolders.push(entry.name);
        } else if (isPdfFilename(entry.name)) {
          pdfs.push(pdfEntryFor(relative));
        }
      }
      childFolders.sort(comparePdfNames);
      for (const name of childFolders) {
        queue.push({
          folder: `${current.folder}/${name}`,
          relative: current.relative ? `${current.relative}/${name}` : name,
          depth: current.depth + 1,
        });
      }
    }

    pdfs.sort(comparePdfEntries);
    this.storePdfList(folder, pdfs);
    return pdfs;
  }

  private storePdfList(folder: string, pdfs: AlbumPdf[]): void {
    this.pdfLists.delete(folder);
    this.pdfLists.set(folder, {
      pdfs,
      expiresAt:
        Date.now() + (pdfs.length > 0 ? AVAILABLE_TTL_MS : MISSING_TTL_MS),
    });

    while (this.pdfLists.size > MAX_CACHE_ENTRIES) {
      const oldest = this.pdfLists.keys().next().value;
      if (oldest === undefined) break;
      this.pdfLists.delete(oldest);
    }
  }

  private logError(error: unknown): void {
    const now = Date.now();
    if (now - this.lastErrorLog < ERROR_LOG_INTERVAL_MS) return;
    this.lastErrorLog = now;
    console.error(
      '[artwork] FileStation request failed:',
      error instanceof Error ? error.message : error,
    );
  }
}

export const artwork = new ArtworkService();
