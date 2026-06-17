/**
 * Key-value state backend of Krikos: one JSON string under one key in any structural
 * {@link KvLike} store, the persistence shape for edge runtimes and multi-instance hosts that
 * already run Redis, Upstash, or Cloudflare KV.
 *
 * Krikos never constructs the client and never sees connection credentials; the host passes a
 * ready object.
 *
 * @packageDocumentation
 */

import type { KvLike, StateBackend, StateSnapshot } from '../types.js';
import { parseSnapshot } from './file.js';

/**
 * Creates a state backend persisting snapshots as one JSON string in a key-value store.
 *
 * Any client exposing string get and set wraps into {@link KvLike} in one line, no adapter
 * package needed:
 *
 * @example
 * ```ts
 * // Redis (node-redis or ioredis):
 * const state = kvState({ get: (k) => redis.get(k), set: (k, v) => redis.set(k, v) });
 *
 * // Upstash Redis:
 * const state = kvState({ get: (k) => upstash.get<string>(k), set: (k, v) => upstash.set(k, v) });
 *
 * // Cloudflare KV (a binding named KRIKOS_KV):
 * const state = kvState({
 *   get: (k) => env.KRIKOS_KV.get(k),
 *   set: (k, v) => env.KRIKOS_KV.put(k, v),
 * });
 * ```
 *
 * Load tolerates both `null` and `undefined` from `get`, the two absence conventions in the
 * wild, and returns `undefined` for either, the normal first-run case. A present but unparseable
 * value throws KrikosError `'ERR_STATE_LOAD'`, and a parseable value with the wrong snapshot
 * version throws KrikosError `'ERR_STATE_VERSION'`.
 *
 * @param kv - The ready client, see {@link KvLike}.
 * @param key - Storage key for the snapshot, namespace it per registry when several share one
 *   store.
 */
export function kvState(kv: KvLike, key = 'krikos:state'): StateBackend {
  return {
    async load(): Promise<StateSnapshot | undefined> {
      const raw = await kv.get(key);
      if (raw === undefined || raw === null) {
        return undefined;
      }
      return parseSnapshot(raw, `kv key "${key}"`);
    },
    async save(snapshot: StateSnapshot): Promise<void> {
      await kv.set(key, JSON.stringify(snapshot));
    },
  };
}
