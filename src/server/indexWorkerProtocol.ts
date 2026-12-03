/** Messages exchanged between Library and the index builder worker. */

export interface IndexWorkerData {
  databasePath: string;
  version: number;
  /** Signature of the code/configuration that produced this build. */
  buildSignature: string;
  /** Shared JSONL build log destination. */
  buildLog?: { run: string; file: string };
}

export type IndexWorkerMessage =
  | { ok: true }
  | { ok: false; error: string };
