/**
 * Public surface of Krikos, identity registry and lifecycle management for fleets of Massive
 * Intelligence (IM) agents and non-human entities (NHE).
 *
 * This entry point exports everything, including the Node-only file state backend. The `./web`
 * and `./edge` entry points export the same registry surface without `fileState`, so browser and
 * edge bundles never advertise a backend they cannot run. Cryptographic signing lives in
 * `@takk/krikos/a2a`.
 *
 * @packageDocumentation
 */

export { GENESIS_HASH, verifyAuditChain as verifyAuditEvents } from './audit/chain.js';
export {
  assertValidCapability,
  capabilitiesAuthorize,
  capabilityAdmits,
  resourceMatches,
} from './capability/match.js';
export { createKrikos } from './core/createKrikos.js';
export { KrikosError } from './errors.js';
export type { AgentPassport } from './identity/fingerprint.js';
export {
  buildPassport,
  canonicalCapabilities,
  canonicalPassportString,
  computeFingerprint,
} from './identity/fingerprint.js';
export {
  ALLOWED_TRANSITIONS,
  canTransition,
  isAuthorizableStatus,
  isTerminalStatus,
} from './lifecycle/transitions.js';
export type { FileStateOptions } from './state/file.js';
export { fileState } from './state/file.js';
export { kvState } from './state/kv.js';
export { memoryState } from './state/memory.js';
export { combineKeys, fnv1a64 } from './stats/hash.js';
export type {
  Agent,
  AgentFilter,
  AgentId,
  AgentInput,
  AgentSignature,
  AgentStatus,
  AuditEvent,
  AuditKind,
  AuditOptions,
  Capability,
  Issuer,
  Krikos,
  KrikosOptions,
  KvLike,
  RegistryStats,
  StateBackend,
  StateSnapshot,
  TelemetryEvent,
  TelemetryListener,
} from './types.js';
