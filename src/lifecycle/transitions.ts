/**
 * The Krikos lifecycle state machine: the single source of truth for which agent status
 * transitions are legal.
 *
 * An agent identity moves through a small, explicit set of states. Modeling the legal moves as
 * data, instead of scattering `if` checks through the engine, means the rules are auditable in
 * one place and the same table answers both "may I do this?" and "what could I do next?".
 *
 * @packageDocumentation
 */

import type { AgentStatus } from '../types.js';

/**
 * Adjacency list of legal transitions, keyed by source state.
 *
 * - `provisioned` may activate, or be revoked before ever going live, or expire, or archive
 *   (a provisioned identity that is no longer wanted can be retired directly).
 * - `active` may suspend, revoke, expire, or rotate-in-place (rotation is not a state change,
 *   handled separately; active is listed as its own target to express the no-op identity move).
 * - `suspended` may resume to active, be revoked, or expire.
 * - `expired` may be renewed back to active (its expiry extended) or archived.
 * - `revoked` may only be archived; revocation is permanent.
 * - `archived` is terminal.
 *
 * The targets are the states reachable by an operator-driven transition. Auto-expiry is modeled
 * as a transition to `expired` and is therefore a legal target from the live states.
 */
export const ALLOWED_TRANSITIONS: Readonly<Record<AgentStatus, readonly AgentStatus[]>> = {
  provisioned: ['active', 'revoked', 'expired', 'archived'],
  active: ['suspended', 'revoked', 'expired'],
  suspended: ['active', 'revoked', 'expired'],
  expired: ['active', 'archived'],
  revoked: ['archived'],
  archived: [],
};

/**
 * True when an agent may move from `from` to `to` under the lifecycle rules.
 *
 * A transition from a state to itself is never legal here; same-state operations (such as a
 * credential rotation that preserves status) do not go through this check.
 *
 * @param from - Current lifecycle state.
 * @param to - Proposed next state.
 * @returns Whether the move is permitted.
 */
export function canTransition(from: AgentStatus, to: AgentStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * The states an agent can authorize from. Only `active` qualifies; every other state is
 * fail-closed. Kept as a named predicate so the rule is stated once and reused by the engine,
 * the edge verifier, and the stats counter.
 *
 * @param status - The lifecycle state to test.
 * @returns Whether an agent in this state may ever authorize an action.
 */
export function isAuthorizableStatus(status: AgentStatus): boolean {
  return status === 'active';
}

/**
 * Whether a state is terminal in the sense that no operator transition other than archival (or,
 * for expired, renewal) remains. Used by {@link import('../types.js').Krikos.prune} eligibility
 * checks and dashboards.
 *
 * @param status - The lifecycle state to test.
 * @returns Whether the state is terminal.
 */
export function isTerminalStatus(status: AgentStatus): boolean {
  return status === 'revoked' || status === 'archived';
}
