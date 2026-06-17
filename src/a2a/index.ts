/**
 * A2A-aligned cryptographic agent identity for Krikos.
 *
 * The Agent2Agent (A2A) protocol, hosted by the Linux Foundation, uses Agent Cards to advertise
 * an agent's identity and capabilities, and Signed Agent Cards to let a receiving party verify
 * that a card was issued by who it claims, before any interaction. A2A does not mandate how those
 * cards are produced or verified. Krikos fills that gap: it exports a registered agent as a card,
 * signs the agent's canonical passport with Ed25519, and verifies a presented card's signature
 * anywhere, in Node, the browser, or an edge runtime, with byte-identical key encoding.
 *
 * This module is the cryptographic surface. The core registry never requires it; an agent always
 * has a deterministic fingerprint and authorization keys off lifecycle state and capabilities.
 *
 * @packageDocumentation
 */

import { KrikosError } from '../errors.js';
import {
  buildPassport,
  canonicalCapabilities,
  canonicalIssuer,
  canonicalPassportString,
} from '../identity/fingerprint.js';
import type { KeyPair, Signer } from '../identity/signing.js';
import { nodeSigner, webSigner } from '../identity/signing.js';
import type {
  Agent,
  AgentInput,
  AgentSignature,
  AgentStatus,
  Capability,
  Issuer,
  Krikos,
} from '../types.js';

export type { AgentPassport } from '../identity/fingerprint.js';
export { buildPassport, canonicalPassportString } from '../identity/fingerprint.js';
export type { KeyPair, Signer } from '../identity/signing.js';
export { nodeSigner, webSigner } from '../identity/signing.js';

/**
 * A Krikos Agent Card: an A2A-aligned, self-describing identity document for one agent, suitable
 * for cross-boundary discovery and trust. When `signature` is present, a verifier can confirm the
 * card was issued by the holder of the corresponding key without contacting Krikos.
 */
export interface KrikosAgentCard {
  /** Card schema version. */
  readonly protocolVersion: 'krikos/1.0';
  /** Opaque agent id. */
  readonly id: string;
  /** Human-readable agent name. */
  readonly name: string;
  /** The issuing principal. */
  readonly issuer: Issuer;
  /** Declared capabilities. */
  readonly capabilities: readonly Capability[];
  /** Optional framework tag. */
  readonly framework?: string;
  /** Credential epoch. */
  readonly credentialVersion: number;
  /** Deterministic identity fingerprint. */
  readonly fingerprint: string;
  /** Lifecycle state at the time the card was produced. */
  readonly status: AgentStatus;
  /** Issue instant (epoch ms). */
  readonly issuedAt: number;
  /** Expiration instant (epoch ms) or null. */
  readonly expiresAt: number | null;
  /** Detached Ed25519 signature over the canonical passport, when signed. */
  readonly signature?: AgentSignature;
}

/**
 * Maps a registered agent to its Agent Card. Carries the attached signature if present, so the
 * card is independently verifiable.
 *
 * @param agent - The agent to export.
 * @returns A {@link KrikosAgentCard}.
 */
export function toAgentCard(agent: Agent): KrikosAgentCard {
  return {
    protocolVersion: 'krikos/1.0',
    id: agent.id,
    name: agent.name,
    issuer: agent.issuer,
    capabilities: agent.capabilities,
    ...(agent.framework !== undefined ? { framework: agent.framework } : {}),
    credentialVersion: agent.credentialVersion,
    fingerprint: agent.fingerprint,
    status: agent.status,
    issuedAt: agent.issuedAt,
    expiresAt: agent.expiresAt,
    ...(agent.signature !== undefined ? { signature: agent.signature } : {}),
  };
}

/**
 * Signs an agent's canonical passport, producing a detached signature that attests to its
 * fingerprint and credential version. Attach it with {@link Krikos.attachSignature}.
 *
 * @param agent - The agent to sign.
 * @param signer - The Ed25519 signer ({@link nodeSigner} or {@link webSigner}).
 * @param keyPair - The signing key pair; its public key is embedded in the signature.
 * @returns The detached {@link AgentSignature}.
 */
export async function signAgent(
  agent: Agent,
  signer: Signer,
  keyPair: KeyPair,
): Promise<AgentSignature> {
  const message = canonicalPassportString(buildPassport(agent));
  const signature = await signer.sign(message, keyPair.privateKey);
  return {
    algorithm: signer.algorithm,
    publicKey: keyPair.publicKey,
    signature,
    signedFingerprint: agent.fingerprint,
    signedCredentialVersion: agent.credentialVersion,
  };
}

/** A trust anchor: the issuer public key, or the set of keys, the verifier pins out of band. */
export type TrustedKeys = string | readonly string[];

/** Normalizes a trust anchor to a list and tests membership of a presented key. */
function isTrustedKey(publicKey: string, trusted: TrustedKeys): boolean {
  const keys = typeof trusted === 'string' ? [trusted] : trusted;
  return keys.includes(publicKey);
}

/** Rebuilds the canonical passport string a card's signature must cover. */
function cardMessage(card: KrikosAgentCard): string {
  return canonicalPassportString({
    id: card.id,
    name: card.name,
    issuer: canonicalIssuer(card.issuer),
    capabilities: canonicalCapabilities(card.capabilities),
    credentialVersion: card.credentialVersion,
    fingerprint: card.fingerprint,
    expiresAt: card.expiresAt,
  });
}

/**
 * Checks that an agent's attached signature is internally consistent: it covers the agent's current
 * fingerprint and credential version, and the Ed25519 signature verifies against the public key
 * embedded in the signature.
 *
 * This is NOT a trust check. A consistent signature proves only that the holder of the embedded
 * key signed this passport; it says nothing about whether that key belongs to the issuer you
 * trust. An attacker can mint a fully consistent self-signed card for any identity. Use it only
 * when the card already arrived over a trusted channel; otherwise use {@link verifyAgent} with a
 * pinned trust anchor. Returns false, never throws.
 *
 * @param agent - The agent whose signature to check.
 * @param signer - The Ed25519 signer to verify with.
 * @returns Whether the signature is internally consistent.
 */
export async function verifyAgentConsistency(agent: Agent, signer: Signer): Promise<boolean> {
  const signature = agent.signature;
  if (signature === undefined) {
    return false;
  }
  if (
    signature.signedFingerprint !== agent.fingerprint ||
    signature.signedCredentialVersion !== agent.credentialVersion
  ) {
    return false;
  }
  return signer.verify(
    canonicalPassportString(buildPassport(agent)),
    signature.signature,
    signature.publicKey,
  );
}

/** The card-shaped counterpart of {@link verifyAgentConsistency}. Not a trust check. */
export async function verifyCardConsistency(
  card: KrikosAgentCard,
  signer: Signer,
): Promise<boolean> {
  const signature = card.signature;
  if (signature === undefined) {
    return false;
  }
  if (
    signature.signedFingerprint !== card.fingerprint ||
    signature.signedCredentialVersion !== card.credentialVersion
  ) {
    return false;
  }
  return signer.verify(cardMessage(card), signature.signature, signature.publicKey);
}

/**
 * Verifies an agent's identity against a pinned trust anchor: the signature must be internally
 * consistent AND signed by a public key the verifier already trusts (the issuer key, obtained out
 * of band, not the self-asserted key on the card). This is the real trust check; without a trust
 * anchor there is no verifiable identity, only self-consistency.
 *
 * A forged card signed with an attacker's own key fails here because the attacker's public key is
 * not among `trustedKeys`. Returns false, never throws.
 *
 * @param agent - The agent whose identity to verify.
 * @param signer - The Ed25519 signer to verify with.
 * @param trustedKeys - The pinned issuer public key(s) (base64url), obtained over a trusted channel.
 * @returns Whether the identity is verified against the trust anchor.
 */
export async function verifyAgent(
  agent: Agent,
  signer: Signer,
  trustedKeys: TrustedKeys,
): Promise<boolean> {
  const signature = agent.signature;
  if (signature === undefined || !isTrustedKey(signature.publicKey, trustedKeys)) {
    return false;
  }
  return verifyAgentConsistency(agent, signer);
}

/**
 * Verifies a presented Agent Card against a pinned trust anchor, without access to the registry.
 * The card's signature must be internally consistent AND signed by a public key in `trustedKeys`.
 * A card signed with any other key (the impersonation case) is rejected. Returns false, never
 * throws.
 *
 * @param card - The presented Agent Card.
 * @param signer - The Ed25519 signer to verify with.
 * @param trustedKeys - The pinned issuer public key(s) (base64url), obtained over a trusted channel.
 * @returns Whether the card is verified against the trust anchor.
 */
export async function verifyAgentCard(
  card: KrikosAgentCard,
  signer: Signer,
  trustedKeys: TrustedKeys,
): Promise<boolean> {
  const signature = card.signature;
  if (signature === undefined || !isTrustedKey(signature.publicKey, trustedKeys)) {
    return false;
  }
  return verifyCardConsistency(card, signer);
}

/**
 * Convenience: issue an agent, generate a fresh key pair, sign the agent, and attach the
 * signature, in one call. Returns the signed agent and the key pair so the caller can persist the
 * private key in its own secret store, Krikos never retains it.
 *
 * @param krikos - The registry to issue into.
 * @param input - The agent input.
 * @param signer - The Ed25519 signer to use.
 * @returns The signed agent and the generated key pair.
 */
export async function issueSigned(
  krikos: Krikos,
  input: AgentInput,
  signer: Signer,
): Promise<{ readonly agent: Agent; readonly keyPair: KeyPair }> {
  const agent = krikos.issue(input);
  const keyPair = await signer.generateKeyPair();
  const signature = await signAgent(agent, signer, keyPair);
  if (signature.algorithm !== 'ed25519') {
    throw KrikosError.invalid('signer must produce an ed25519 signature.');
  }
  const signed = krikos.attachSignature(agent.id, signature);
  return { agent: signed, keyPair };
}

/**
 * One skill in an A2A-aligned card, mapped from a Krikos capability: the capability name as the
 * skill id, its actions as tags, and any resource scope carried alongside.
 */
export interface A2ASkill {
  readonly id: string;
  readonly name: string;
  readonly tags: readonly string[];
  readonly resources?: readonly string[];
}

/**
 * An A2A-aligned agent card, shaped toward the Agent2Agent protocol's AgentCard so a krikos
 * identity can be advertised to A2A-aware peers. This is a best-effort alignment, not a certified
 * conformance to a specific A2A schema version; fields outside this subset are the host's to add.
 * The signature, when present, is the same Ed25519 detached signature verified by
 * {@link verifyAgentCard} with a pinned trust anchor.
 */
export interface A2AAgentCard {
  readonly protocolVersion: 'a2a-aligned/1.0';
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly provider: { readonly organization: string; readonly url?: string };
  readonly skills: readonly A2ASkill[];
  readonly fingerprint: string;
  readonly signatures?: readonly AgentSignature[];
}

/**
 * Maps a registered agent to an A2A-aligned card, deriving one skill per declared capability.
 *
 * @param agent - The agent to export.
 * @param provider - The advertising organization and optional URL.
 * @returns An {@link A2AAgentCard}.
 */
export function toA2ACard(
  agent: Agent,
  provider: { readonly organization: string; readonly url?: string },
): A2AAgentCard {
  return {
    protocolVersion: 'a2a-aligned/1.0',
    name: agent.name,
    description: `Krikos-governed agent ${agent.id} (${agent.status})`,
    version: String(agent.credentialVersion),
    provider,
    skills: agent.capabilities.map((capability) => ({
      id: capability.name,
      name: capability.name,
      tags: [...capability.actions],
      ...(capability.resources !== undefined ? { resources: [...capability.resources] } : {}),
    })),
    fingerprint: agent.fingerprint,
    ...(agent.signature !== undefined ? { signatures: [agent.signature] } : {}),
  };
}
