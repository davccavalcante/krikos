/**
 * Browser entry point of Krikos.
 *
 * The same registry surface as the core, minus the Node-only `fileState` backend (a browser
 * persists through `kvState` over IndexedDB or a remote KV, or in memory). It adds the Web
 * Crypto signer and the Agent Card verifier, so a browser can verify a Signed Agent Card it
 * receives without trusting the sender, before showing or acting on it.
 *
 * @packageDocumentation
 */

export type { A2AAgentCard, A2ASkill, KrikosAgentCard, TrustedKeys } from '../a2a/index.js';
export {
  signAgent,
  toA2ACard,
  toAgentCard,
  verifyAgent,
  verifyAgentCard,
  verifyAgentConsistency,
  verifyCardConsistency,
} from '../a2a/index.js';
export {
  assertValidCapability,
  capabilitiesAuthorize,
  capabilityAdmits,
  resourceMatches,
} from '../capability/match.js';
export { createKrikos } from '../core/createKrikos.js';
export { KrikosError } from '../errors.js';
export type { AgentPassport } from '../identity/fingerprint.js';
export {
  buildPassport,
  canonicalPassportString,
  computeFingerprint,
} from '../identity/fingerprint.js';
export type { KeyPair, Signer } from '../identity/signing.js';
export { webSigner } from '../identity/signing.js';
export {
  ALLOWED_TRANSITIONS,
  canTransition,
  isAuthorizableStatus,
  isTerminalStatus,
} from '../lifecycle/transitions.js';
export { kvState } from '../state/kv.js';
export { memoryState } from '../state/memory.js';
export { combineKeys, fnv1a64 } from '../stats/hash.js';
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
} from '../types.js';
