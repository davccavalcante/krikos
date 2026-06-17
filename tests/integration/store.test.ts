import { describe, expect, it } from 'vitest';
import { createKrikos } from '../../src/core/createKrikos.js';
import {
  kvRegistryStore,
  mirrorRegistry,
  sqlRegistryStore,
  syncAll,
  toRow,
} from '../../src/store/index.js';

function registry() {
  return createKrikos({ seed: 7, clock: () => 1_000_000 });
}

describe('toRow', () => {
  it('projects an agent to a flat row', () => {
    const k = registry();
    const a = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      framework: 'hermes',
      capabilities: [{ name: 'fs', actions: ['read'] }],
    });
    const row = toRow(a);
    expect(row.id).toBe(a.id);
    expect(row.framework).toBe('hermes');
    expect(JSON.parse(row.capabilities)).toHaveLength(1);
  });
});

describe('sqlRegistryStore', () => {
  it('issues upsert and delete statements with positional params', async () => {
    const calls: { sql: string; params: readonly unknown[] }[] = [];
    const store = sqlRegistryStore((sql, params) => {
      calls.push({ sql, params });
    });
    const k = registry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' } });
    await store.upsert(a);
    await store.remove(a.id);
    expect(calls[0]?.sql).toContain('INSERT INTO krikos_agents');
    expect(calls[0]?.sql).toContain('ON CONFLICT(id)');
    expect(calls[0]?.params[0]).toBe(a.id);
    expect(calls[1]?.sql).toContain('DELETE FROM krikos_agents');
  });
});

describe('kvRegistryStore', () => {
  it('writes one JSON value per agent and deletes when del is present', async () => {
    const store = new Map<string, string>();
    const deleted: string[] = [];
    const adapter = kvRegistryStore({
      set: (key, value) => {
        store.set(key, value);
      },
      del: (key) => {
        deleted.push(key);
        store.delete(key);
      },
    });
    const k = registry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' } });
    await adapter.upsert(a);
    expect(store.has(`krikos:agent:${a.id}`)).toBe(true);
    await adapter.remove(a.id);
    expect(deleted).toContain(`krikos:agent:${a.id}`);
  });

  it('tombstones when del is absent', async () => {
    const store = new Map<string, string>();
    const adapter = kvRegistryStore({
      set: (key, value) => {
        store.set(key, value);
      },
    });
    const k = registry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' } });
    await adapter.upsert(a);
    await adapter.remove(a.id);
    expect(store.get(`krikos:agent:${a.id}`)).toBe('');
  });
});

describe('syncAll and mirrorRegistry', () => {
  it('syncAll writes every current agent', async () => {
    const k = registry();
    k.issue({ name: 'a', issuer: { id: 'p' } });
    k.issue({ name: 'b', issuer: { id: 'p' } });
    const written: string[] = [];
    const count = await syncAll(k, {
      upsert: (agent) => {
        written.push(agent.id);
      },
      remove: () => undefined,
    });
    expect(count).toBe(2);
    expect(written).toHaveLength(2);
  });

  it('mirrorRegistry writes through on lifecycle events', () => {
    const k = registry();
    const mirror = new Map<string, string>();
    mirrorRegistry(k, {
      upsert: (agent) => {
        mirror.set(agent.id, agent.status);
      },
      remove: (id) => {
        mirror.delete(id);
      },
    });
    const a = k.issue({ name: 'bot', issuer: { id: 'team' } });
    expect(mirror.get(a.id)).toBe('provisioned');
    k.activate(a.id);
    expect(mirror.get(a.id)).toBe('active');
  });

  it('mirror faults never break the registry', () => {
    const k = registry();
    mirrorRegistry(k, {
      upsert: () => {
        throw new Error('store down');
      },
      remove: () => undefined,
    });
    expect(() => k.issue({ name: 'bot', issuer: { id: 'team' } })).not.toThrow();
  });
});
