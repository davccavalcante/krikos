import { describe, expect, it } from 'vitest';
import {
  issueSigned,
  nodeSigner,
  signAgent,
  toA2ACard,
  toAgentCard,
  verifyAgent,
  verifyAgentCard,
  verifyAgentConsistency,
  webSigner,
} from '../../src/a2a/index.js';
import { createKrikos } from '../../src/core/createKrikos.js';
import { buildPassport, canonicalPassportString } from '../../src/identity/fingerprint.js';

function registry() {
  return createKrikos({ seed: 7, clock: () => 1_000_000 });
}

describe('Ed25519 signing (node signer)', () => {
  it('signs and verifies an agent against its pinned issuer key', async () => {
    const k = registry();
    const agent = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'fs', actions: ['read'] }],
    });
    const signer = nodeSigner();
    const keyPair = await signer.generateKeyPair();
    const signature = await signAgent(agent, signer, keyPair);
    const signed = k.attachSignature(agent.id, signature);
    expect(await verifyAgent(signed, signer, keyPair.publicKey)).toBe(true);
  });

  it('rejects a signature after the fingerprint changes (rotation clears it)', async () => {
    const k = registry();
    const agent = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    const signer = nodeSigner();
    const keyPair = await signer.generateKeyPair();
    const signed = k.attachSignature(agent.id, await signAgent(agent, signer, keyPair));
    expect(signed.signature).toBeDefined();
    const rotated = k.rotate(agent.id);
    expect(rotated.signature).toBeUndefined();
    expect(await verifyAgent(rotated, signer, keyPair.publicKey)).toBe(false);
  });

  it('refuses to attach a stale signature', async () => {
    const k = registry();
    const agent = k.issue({ name: 'bot', issuer: { id: 'team' } });
    const signer = nodeSigner();
    const keyPair = await signer.generateKeyPair();
    const signature = await signAgent(agent, signer, keyPair);
    k.grant(agent.id, { name: 'fs', actions: ['read'] }); // changes the fingerprint
    expect(() => k.attachSignature(agent.id, signature)).toThrow(/fingerprint/);
  });
});

describe('trust anchor (impersonation defense)', () => {
  it('rejects a card forged with an attacker key, even though it is self-consistent', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      {
        name: 'billing',
        issuer: { id: 'platform' },
        capabilities: [{ name: 'payments', actions: ['refund'] }],
      },
      signer,
    );
    const legitCard = toAgentCard(agent);
    // The legit card verifies against the pinned issuer key.
    expect(await verifyAgentCard(legitCard, signer, keyPair.publicKey)).toBe(true);

    // Attacker mints a self-signed card for the SAME identity with their OWN key.
    const attackerKey = await signer.generateKeyPair();
    const forgedSig = await signAgent(agent, signer, attackerKey);
    const forgedCard = { ...legitCard, signature: forgedSig };

    // It is internally consistent (the attacker key signed the passport)...
    const { verifyCardConsistency } = await import('../../src/a2a/index.js');
    expect(await verifyCardConsistency(forgedCard, signer)).toBe(true);
    // ...but it is NOT trusted: the attacker key is not the pinned issuer key.
    expect(await verifyAgentCard(forgedCard, signer, keyPair.publicKey)).toBe(false);
    expect(await verifyAgent({ ...agent, signature: forgedSig }, signer, keyPair.publicKey)).toBe(
      false,
    );
  });

  it('accepts any key in a pinned key set', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      { name: 'bot', issuer: { id: 'team' } },
      signer,
    );
    const other = await signer.generateKeyPair();
    expect(await verifyAgent(agent, signer, [other.publicKey, keyPair.publicKey])).toBe(true);
    expect(await verifyAgent(agent, signer, [other.publicKey])).toBe(false);
  });
});

describe('issueSigned', () => {
  it('issues, signs, and attaches in one call', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      { name: 'bot', issuer: { id: 'team' }, capabilities: [{ name: 'fs', actions: ['read'] }] },
      signer,
    );
    expect(agent.signature).toBeDefined();
    expect(keyPair.privateKey).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await verifyAgent(agent, signer, keyPair.publicKey)).toBe(true);
    expect(await verifyAgentConsistency(agent, signer)).toBe(true);
  });
});

describe('Agent Card', () => {
  it('exports a card and verifies it against the pinned key', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      { name: 'bot', issuer: { id: 'team', name: 'Platform' } },
      signer,
    );
    const card = toAgentCard(agent);
    expect(card.protocolVersion).toBe('krikos/1.0');
    expect(card.fingerprint).toBe(agent.fingerprint);
    expect(await verifyAgentCard(card, signer, keyPair.publicKey)).toBe(true);
  });

  it('rejects a tampered card', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      { name: 'bot', issuer: { id: 'team' } },
      signer,
    );
    const card = { ...toAgentCard(agent), name: 'evil-bot' };
    expect(await verifyAgentCard(card, signer, keyPair.publicKey)).toBe(false);
  });

  it('reports false for an unsigned card', async () => {
    const k = registry();
    const agent = k.issue({ name: 'bot', issuer: { id: 'team' } });
    expect(await verifyAgentCard(toAgentCard(agent), nodeSigner(), 'any-key')).toBe(false);
  });

  it('exports an A2A-aligned card with skills from capabilities', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent } = await issueSigned(
      k,
      {
        name: 'bot',
        issuer: { id: 'team' },
        capabilities: [{ name: 'fs', actions: ['read', 'write'] }],
      },
      signer,
    );
    const card = toA2ACard(agent, { organization: 'Takk Innovate Studio', url: 'https://takk.ag' });
    expect(card.protocolVersion).toBe('a2a-aligned/1.0');
    expect(card.skills[0]?.id).toBe('fs');
    expect(card.skills[0]?.tags).toEqual(['read', 'write']);
    expect(card.signatures).toHaveLength(1);
  });
});

describe('cross-runtime key encoding', () => {
  it('canonical passport string is stable', () => {
    const k = registry();
    const agent = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'fs', actions: ['write', 'read'] }],
    });
    const first = canonicalPassportString(buildPassport(agent));
    const second = canonicalPassportString(buildPassport(agent));
    expect(first).toBe(second);
  });

  it('node-signed card verifies under the web signer when Web Crypto Ed25519 is present', async () => {
    const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle;
    if (subtle === undefined) {
      return; // environment without Web Crypto; node path is covered above
    }
    let supportsEd25519 = true;
    try {
      await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    } catch {
      supportsEd25519 = false;
    }
    if (!supportsEd25519) {
      return;
    }
    const k = registry();
    const node = nodeSigner();
    const { agent, keyPair } = await issueSigned(k, { name: 'bot', issuer: { id: 'team' } }, node);
    const card = toAgentCard(agent);
    expect(await verifyAgentCard(card, webSigner(), keyPair.publicKey)).toBe(true);
  });
});
