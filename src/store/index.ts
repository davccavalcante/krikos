/**
 * Structural registry adapters for Krikos: write-through mirrors of the agent registry into an
 * external store for cross-process query, without Krikos importing any database driver.
 *
 * The engine's own persistence is a single snapshot via a {@link import('../types.js').StateBackend}.
 * These adapters are a different concern: they project each agent as an individually queryable
 * row or key so a dashboard, a CISO report, or another service can read the fleet inventory
 * directly from Postgres, SQLite, or a key-value store. Krikos matches the minimal client shape
 * structurally; the host passes a ready, credentialed object.
 *
 * @packageDocumentation
 */

import type { Agent, Krikos } from '../types.js';

/** A write-through registry mirror: upsert and remove one agent at a time. */
export interface RegistryStore {
  /** Inserts or replaces the row/entry for `agent`. */
  upsert(agent: Agent): Promise<void> | void;
  /** Removes the row/entry for `agentId`, if present. */
  remove(agentId: string): Promise<void> | void;
}

/** The flat row shape an agent projects to, stable and driver-agnostic. */
export interface AgentRow {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly issuer: string;
  readonly framework: string | null;
  readonly fingerprint: string;
  readonly credential_version: number;
  readonly capabilities: string;
  readonly issued_at: number;
  readonly expires_at: number | null;
  readonly updated_at: number;
}

/** Projects an agent to its flat row. Capabilities and metadata are JSON-encoded. */
export function toRow(agent: Agent): AgentRow {
  return {
    id: agent.id,
    name: agent.name,
    status: agent.status,
    issuer: agent.issuer.id,
    framework: agent.framework ?? null,
    fingerprint: agent.fingerprint,
    credential_version: agent.credentialVersion,
    capabilities: JSON.stringify(agent.capabilities),
    issued_at: agent.issuedAt,
    expires_at: agent.expiresAt,
    updated_at: agent.updatedAt,
  };
}

/** Structural SQL executor: runs a parameterized statement. Postgres, SQLite, or any wrapper. */
export type SqlExecutor = (sql: string, params: readonly unknown[]) => Promise<unknown> | unknown;

/**
 * Creates a write-through registry store backed by a SQL table.
 *
 * The host supplies an executor and a table name; Krikos issues upsert and delete statements with
 * positional `?` placeholders (the most portable form across SQLite and, via a wrapper, Postgres).
 * Krikos imports no driver and never sees credentials.
 *
 * @param exec - The parameterized statement executor.
 * @param table - The table name. Defaults to `krikos_agents`.
 * @returns A {@link RegistryStore}.
 */
export function sqlRegistryStore(exec: SqlExecutor, table = 'krikos_agents'): RegistryStore {
  const columns =
    'id, name, status, issuer, framework, fingerprint, credential_version, capabilities, issued_at, expires_at, updated_at';
  return {
    upsert(agent: Agent): Promise<void> | void {
      const row = toRow(agent);
      const sql =
        `INSERT INTO ${table} (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ` +
        'ON CONFLICT(id) DO UPDATE SET name=excluded.name, status=excluded.status, ' +
        'issuer=excluded.issuer, framework=excluded.framework, fingerprint=excluded.fingerprint, ' +
        'credential_version=excluded.credential_version, capabilities=excluded.capabilities, ' +
        'issued_at=excluded.issued_at, expires_at=excluded.expires_at, updated_at=excluded.updated_at';
      const result = exec(sql, [
        row.id,
        row.name,
        row.status,
        row.issuer,
        row.framework,
        row.fingerprint,
        row.credential_version,
        row.capabilities,
        row.issued_at,
        row.expires_at,
        row.updated_at,
      ]);
      return result instanceof Promise ? result.then(() => undefined) : undefined;
    },
    remove(agentId: string): Promise<void> | void {
      const result = exec(`DELETE FROM ${table} WHERE id = ?`, [agentId]);
      return result instanceof Promise ? result.then(() => undefined) : undefined;
    },
  };
}

/** Structural key-value client for the registry mirror; satisfied by Redis, Upstash, CF KV. */
export interface KvClientLike {
  set(key: string, value: string): Promise<unknown> | unknown;
  del?(key: string): Promise<unknown> | unknown;
}

/**
 * Creates a write-through registry store backed by a key-value client, one JSON value per agent
 * under `<prefix><id>`. When the client exposes `del`, removal deletes the key; otherwise removal
 * writes an empty tombstone value.
 *
 * @param kv - The structural key-value client.
 * @param prefix - The key prefix. Defaults to `krikos:agent:`.
 * @returns A {@link RegistryStore}.
 */
export function kvRegistryStore(kv: KvClientLike, prefix = 'krikos:agent:'): RegistryStore {
  return {
    upsert(agent: Agent): Promise<void> | void {
      const result = kv.set(`${prefix}${agent.id}`, JSON.stringify(toRow(agent)));
      return result instanceof Promise ? result.then(() => undefined) : undefined;
    },
    remove(agentId: string): Promise<void> | void {
      const result =
        kv.del !== undefined ? kv.del(`${prefix}${agentId}`) : kv.set(`${prefix}${agentId}`, '');
      return result instanceof Promise ? result.then(() => undefined) : undefined;
    },
  };
}

/**
 * Synchronizes the entire current registry into a {@link RegistryStore} in one pass. Use it to
 * seed a fresh mirror or to reconcile after pruning. Returns the number of agents written.
 *
 * @param krikos - The registry to read.
 * @param store - The destination store.
 * @returns The number of agents upserted.
 */
export async function syncAll(krikos: Krikos, store: RegistryStore): Promise<number> {
  const agents = krikos.list();
  for (const agent of agents) {
    await store.upsert(agent);
  }
  return agents.length;
}

/**
 * Wires a live write-through mirror: on every agent lifecycle event, re-read the agent and upsert
 * it (or remove it when it no longer exists). Best-effort and non-blocking; store faults are
 * swallowed so a mirror outage never breaks the registry. Returns an unsubscribe function.
 *
 * For exactness after a prune, follow up with {@link syncAll}.
 *
 * @param krikos - The registry to observe.
 * @param store - The destination store.
 * @returns An unsubscribe function.
 */
export function mirrorRegistry(krikos: Krikos, store: RegistryStore): () => void {
  return krikos.on((event) => {
    if (event.agentId === undefined) {
      return;
    }
    const agent = krikos.get(event.agentId);
    try {
      const result = agent !== undefined ? store.upsert(agent) : store.remove(event.agentId);
      if (result instanceof Promise) {
        result.catch(() => undefined);
      }
    } catch {
      // A mirror fault must never break the registry.
    }
  });
}
