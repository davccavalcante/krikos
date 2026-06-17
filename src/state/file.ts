/**
 * File state backend of Krikos: one JSON file on disk, written atomically, the persistence shape
 * for single-process Node hosts.
 *
 * This module is allowed to touch Node built-ins, and only through lazy dynamic imports inside
 * function bodies, so merely importing it stays safe in browsers and edge runtimes; the platform
 * requirement only materializes when `load` or `save` actually runs.
 *
 * @packageDocumentation
 */

import { KrikosError } from '../errors.js';
import type { StateBackend, StateSnapshot } from '../types.js';

/** Options of {@link fileState}. */
export interface FileStateOptions {
  /** Filesystem path of the snapshot file, absolute or relative to the working directory. */
  readonly path: string;
}

/** True when the value looks like a Node errno error carrying the given code. */
function hasErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

/** Human-readable rendering of an unknown thrown value for error messages. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Parses and validates one serialized Krikos snapshot.
 *
 * @throws KrikosError code `'ERR_STATE_LOAD'` when the text is not valid JSON or not a
 *   snapshot-shaped object.
 * @throws KrikosError code `'ERR_STATE_VERSION'` unless `version` is the literal 1, so a future
 *   layout never half-loads into an engine that cannot interpret it.
 */
export function parseSnapshot(text: string, source: string): StateSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error: unknown) {
    throw new KrikosError(
      `Krikos state at ${source} is not valid JSON: ${describe(error)}`,
      'ERR_STATE_LOAD',
    );
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new KrikosError(
      `Krikos state at ${source} is not a snapshot object, found ${typeof parsed}.`,
      'ERR_STATE_LOAD',
    );
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) {
    throw new KrikosError(
      `Krikos state at ${source} has unsupported snapshot version ${String(record.version)}, expected 1.`,
      'ERR_STATE_VERSION',
    );
  }
  if (
    !Array.isArray(record.agents) ||
    !Array.isArray(record.audit) ||
    typeof record.counter !== 'number' ||
    typeof record.sequence !== 'number'
  ) {
    throw new KrikosError(
      `Krikos state at ${source} is missing a required field of a version 1 snapshot.`,
      'ERR_STATE_LOAD',
    );
  }
  return parsed as StateSnapshot;
}

/** Per-process monotonic counter, so each write and each quarantine gets a unique suffix. */
let writeCounter = 0;

/**
 * Creates a state backend persisting snapshots to one JSON file.
 *
 * Save is atomic via tmp-then-rename: the snapshot is written to a unique temp file and renamed
 * over `<path>`, so readers see either the old complete file or the new complete file, never a
 * torn write. Single-writer is the supported topology; two processes saving to the same path
 * race at the host's own risk. Missing parent directories are created.
 *
 * Load returns `undefined` when the file does not exist yet (ENOENT), the normal first-run case.
 * A present but unparseable or wrong-version file is quarantined aside (`<path>.corrupt-...`) and
 * the parse error is surfaced, so the next save never silently overwrites recoverable history.
 *
 * @param options - See {@link FileStateOptions}.
 */
export function fileState(options: FileStateOptions): StateBackend {
  const { path } = options;
  return {
    async load(): Promise<StateSnapshot | undefined> {
      const fs = await import('node:fs/promises');
      let text: string;
      try {
        text = await fs.readFile(path, 'utf8');
      } catch (error: unknown) {
        if (hasErrnoCode(error, 'ENOENT')) {
          return undefined;
        }
        throw new KrikosError(
          `Failed to read Krikos state from ${path}: ${describe(error)}`,
          'ERR_STATE_LOAD',
        );
      }
      try {
        return parseSnapshot(text, path);
      } catch (error: unknown) {
        // Quarantine an unreadable snapshot instead of letting the next save overwrite it: the
        // bad bytes are renamed aside so the registry can degrade to fresh without destroying
        // any recoverable history.
        writeCounter += 1;
        const quarantine = `${path}.corrupt-${process.pid}-${writeCounter}`;
        try {
          await fs.rename(path, quarantine);
        } catch {
          // If the quarantine rename fails, still surface the original parse error below.
        }
        throw error;
      }
    },
    async save(snapshot: StateSnapshot): Promise<void> {
      const fs = await import('node:fs/promises');
      const { dirname } = await import('node:path');
      await fs.mkdir(dirname(path), { recursive: true });
      // Unique temp name per write so two overlapping saves never collide on one temp file.
      writeCounter += 1;
      const tmpPath = `${path}.${process.pid}.${writeCounter}.tmp`;
      await fs.writeFile(tmpPath, JSON.stringify(snapshot), 'utf8');
      await fs.rename(tmpPath, path);
    },
  };
}
