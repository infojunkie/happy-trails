import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';

export type BuildLogSource = 'main' | 'worker';
export type BuildLogFields = Record<string, unknown>;

function readDiskIo(): { readBytes?: number; writeBytes?: number } {
  try {
    const text = fs.readFileSync('/proc/self/io', 'utf8');
    const values = new Map<string, number>();
    for (const line of text.split('\n')) {
      const [name, raw] = line.split(':', 2);
      if (!name || raw === undefined) continue;
      const value = Number.parseInt(raw.trim(), 10);
      if (Number.isFinite(value)) values.set(name, value);
    }
    return {
      readBytes: values.get('read_bytes'),
      writeBytes: values.get('write_bytes'),
    };
  } catch {
    return {};
  }
}

function mb(bytes: number): number {
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

/** Resource values included at phase boundaries. */
export function resourceSnapshot(): BuildLogFields {
  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  return {
    rssMb: mb(memory.rss),
    heapUsedMb: mb(memory.heapUsed),
    heapTotalMb: mb(memory.heapTotal),
    externalMb: mb(memory.external),
    cpuUserMs: Math.round(cpu.user / 1000),
    cpuSystemMs: Math.round(cpu.system / 1000),
    ...readDiskIo(),
  };
}

/** Environment metadata that helps compare builds across machines. */
export function buildEnvironment(): BuildLogFields {
  const cpus = os.cpus();
  return {
    node: process.versions.node,
    sqlite: process.versions.sqlite,
    platform: process.platform,
    arch: process.arch,
    cpus: cpus.length,
    cpuModel: cpus[0]?.model ?? null,
    totalMemoryMb: mb(os.totalmem()),
    freeMemoryMb: mb(os.freemem()),
    indexDbDir: config.indexDbDir ?? ':memory:',
    logFile: config.indexBuildLogFile,
  };
}

/**
 * Append-only JSONL logger for one index build. Both the main process and the
 * builder worker can write to the same file; each line is one JSON object.
 */
export class BuildLogger {
  readonly run: string;
  readonly source: BuildLogSource;
  readonly file: string;
  private enabled = true;

  constructor(run: string, source: BuildLogSource, file = config.indexBuildLogFile) {
    this.run = run;
    this.source = source;
    this.file = file;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    } catch (error) {
      this.enabled = false;
      console.warn(`[build-log] could not create ${file}:`, error);
    }
  }

  event(phase: string, event: string, fields: BuildLogFields = {}): void {
    if (!this.enabled) return;
    try {
      fs.appendFileSync(
        this.file,
        `${JSON.stringify({
          ts: new Date().toISOString(),
          run: this.run,
          source: this.source,
          phase,
          event,
          ...fields,
        })}\n`,
      );
    } catch (error) {
      this.enabled = false;
      console.warn(`[build-log] could not append to ${this.file}:`, error);
    }
  }

  /** Log a start event and return a function that logs the matching end. */
  time(phase: string, fields: BuildLogFields = {}): (extra?: BuildLogFields) => void {
    const started = performance.now();
    this.event(phase, 'start', fields);
    return (extra: BuildLogFields = {}) => {
      this.event(phase, 'end', {
        ...extra,
        durationMs: Math.round(performance.now() - started),
      });
    };
  }
}

export function createBuildLogger(
  run: string,
  source: BuildLogSource,
  file = config.indexBuildLogFile,
): BuildLogger {
  return new BuildLogger(run, source, file);
}
