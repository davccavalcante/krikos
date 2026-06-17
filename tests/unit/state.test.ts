import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KrikosError } from '../../src/errors.js';
import { fileState, parseSnapshot } from '../../src/state/file.js';
import { kvState } from '../../src/state/kv.js';
import { memoryState } from '../../src/state/memory.js';
import type { KvLike, StateSnapshot } from '../../src/types.js';

const SNAPSHOT: StateSnapshot = {
  version: 1,
  agents: [],
  audit: [],
  counter: 0,
  sequence: 0,
};

describe('memoryState', () => {
  it('returns undefined before any save, then the last snapshot', async () => {
    const backend = memoryState();
    expect(await backend.load()).toBeUndefined();
    await backend.save(SNAPSHOT);
    expect(await backend.load()).toEqual(SNAPSHOT);
  });

  it('isolates independent backends', async () => {
    const a = memoryState();
    const b = memoryState();
    await a.save(SNAPSHOT);
    expect(await b.load()).toBeUndefined();
  });
});

describe('kvState', () => {
  function fakeKv(): KvLike & { store: Map<string, string> } {
    const store = new Map<string, string>();
    return {
      store,
      get: (key) => store.get(key) ?? null,
      set: (key, value) => {
        store.set(key, value);
      },
    };
  }

  it('round-trips through a kv client', async () => {
    const kv = fakeKv();
    const backend = kvState(kv);
    expect(await backend.load()).toBeUndefined();
    await backend.save(SNAPSHOT);
    expect(await backend.load()).toEqual(SNAPSHOT);
  });

  it('throws on a present but unparseable value', async () => {
    const kv = fakeKv();
    kv.store.set('krikos:state', 'not json');
    await expect(kvState(kv).load()).rejects.toThrow(KrikosError);
  });
});

describe('parseSnapshot', () => {
  it('rejects a wrong version', () => {
    expect(() => parseSnapshot(JSON.stringify({ version: 2 }), 'x')).toThrow(/version/);
  });

  it('rejects a missing field', () => {
    expect(() => parseSnapshot(JSON.stringify({ version: 1, agents: [] }), 'x')).toThrow(
      KrikosError,
    );
  });
});

describe('fileState', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'krikos-state-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('returns undefined for a missing file (first run)', async () => {
    const backend = fileState({ path: join(dir, 'missing.json') });
    expect(await backend.load()).toBeUndefined();
  });

  it('saves atomically and reloads', async () => {
    const path = join(dir, 'state.json');
    const backend = fileState({ path });
    await backend.save(SNAPSHOT);
    const onDisk = JSON.parse(await readFile(path, 'utf8'));
    expect(onDisk.version).toBe(1);
    expect(await backend.load()).toEqual(SNAPSHOT);
  });

  it('quarantines a corrupt snapshot instead of overwriting it', async () => {
    const path = join(dir, 'state.json');
    await writeFile(path, '{ broken', 'utf8');
    const backend = fileState({ path });
    await expect(backend.load()).rejects.toThrow(KrikosError);
    // The original bytes survive under a quarantine name.
    const { readdir } = await import('node:fs/promises');
    const entries = await readdir(dir);
    expect(entries.some((name) => name.includes('.corrupt-'))).toBe(true);
  });
});
