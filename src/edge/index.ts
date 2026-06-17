/**
 * Edge entry point of Krikos: a stateless identity verifier for the boundary before execution.
 *
 * An edge runtime rarely holds the registry; it holds a request and a presented Signed Agent
 * Card. The edge verifier checks, with no I/O and no registry, that the card was signed by a
 * pinned issuer key (the trust anchor), that the identity is active and unexpired, and that it
 * declares a capability admitting the requested action and resource. Only then does the edge let
 * the request through.
 *
 * Fail-closed: any missing piece (no signature, an untrusted signing key, a bad signature,
 * inactive, expired, capability not granted) denies. The verifier never throws on a bad card; it
 * returns a decision with a reason. Without a pinned trust anchor there is no verifiable identity,
 * so the verifier is constructed with the issuer key(s) it trusts.
 *
 * @packageDocumentation
 */

import type { KrikosAgentCard, TrustedKeys } from '../a2a/index.js';
import { verifyAgentCard } from '../a2a/index.js';
import { capabilitiesAuthorize } from '../capability/match.js';
import type { Signer } from '../identity/signing.js';

export type { KrikosAgentCard, TrustedKeys } from '../a2a/index.js';
export { capabilitiesAuthorize, capabilityAdmits, resourceMatches } from '../capability/match.js';
export type { KeyPair, Signer } from '../identity/signing.js';
export { webSigner } from '../identity/signing.js';

/** The reason an edge decision was reached. */
export type EdgeDecisionReason =
  | 'allowed'
  | 'unsigned'
  | 'untrusted-key'
  | 'bad-signature'
  | 'not-active'
  | 'expired'
  | 'capability-denied';

/** The outcome of an edge verification. */
export interface EdgeDecision {
  /** Whether the request is allowed through. */
  readonly allowed: boolean;
  /** The reason, machine-readable. */
  readonly reason: EdgeDecisionReason;
}

/** What the edge is authorizing: a capability, an action, and an optional resource at an instant. */
export interface EdgeRequest {
  /** The capability name required. */
  readonly capability: string;
  /** The action required. */
  readonly action: string;
  /** The resource, for resource-scoped capabilities. */
  readonly resource?: string;
  /** The current instant (epoch ms). Defaults to `Date.now()` at call time. */
  readonly now?: number;
}

/**
 * Builds a stateless edge verifier bound to an Ed25519 signer and a pinned trust anchor.
 *
 * @param signer - The signer to verify card signatures with (typically {@link webSigner}).
 * @param trustedKeys - The pinned issuer public key(s) (base64url), obtained over a trusted
 *   channel. A card signed by any other key is denied with reason `untrusted-key`.
 * @returns An object with a `verify` method.
 */
export function edgeVerifier(
  signer: Signer,
  trustedKeys: TrustedKeys,
): {
  verify(card: KrikosAgentCard, request: EdgeRequest): Promise<EdgeDecision>;
} {
  const trusted: readonly string[] = typeof trustedKeys === 'string' ? [trustedKeys] : trustedKeys;
  return {
    async verify(card: KrikosAgentCard, request: EdgeRequest): Promise<EdgeDecision> {
      if (card.signature === undefined) {
        return { allowed: false, reason: 'unsigned' };
      }
      if (!trusted.includes(card.signature.publicKey)) {
        return { allowed: false, reason: 'untrusted-key' };
      }
      const valid = await verifyAgentCard(card, signer, trusted);
      if (!valid) {
        return { allowed: false, reason: 'bad-signature' };
      }
      if (card.status !== 'active') {
        return { allowed: false, reason: 'not-active' };
      }
      const now = request.now ?? Date.now();
      if (card.expiresAt !== null && card.expiresAt <= now) {
        return { allowed: false, reason: 'expired' };
      }
      const authorized = capabilitiesAuthorize(
        card.capabilities,
        request.capability,
        request.action,
        request.resource,
      );
      return authorized
        ? { allowed: true, reason: 'allowed' }
        : { allowed: false, reason: 'capability-denied' };
    },
  };
}
