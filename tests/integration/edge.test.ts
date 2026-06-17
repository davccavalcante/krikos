import { describe, expect, it } from 'vitest';
import { issueSigned, nodeSigner, signAgent, toAgentCard } from '../../src/a2a/index.js';
import { createKrikos } from '../../src/core/createKrikos.js';
import { edgeVerifier } from '../../src/edge/index.js';

function registry() {
  return createKrikos({ seed: 7, clock: () => 1_000_000 });
}

describe('edgeVerifier', () => {
  it('allows a signed, trusted, active, capable card', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      {
        name: 'bot',
        issuer: { id: 'team' },
        capabilities: [{ name: 'fs', actions: ['read'], resources: ['/data/*'] }],
        activate: true,
      },
      signer,
    );
    const decision = await edgeVerifier(signer, keyPair.publicKey).verify(toAgentCard(agent), {
      capability: 'fs',
      action: 'read',
      resource: '/data/x',
      now: 1_000_000,
    });
    expect(decision).toEqual({ allowed: true, reason: 'allowed' });
  });

  it('denies a card signed by an untrusted key (impersonation)', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      {
        name: 'bot',
        issuer: { id: 'team' },
        capabilities: [{ name: 'x', actions: ['y'] }],
        activate: true,
      },
      signer,
    );
    const attackerKey = await signer.generateKeyPair();
    const forged = {
      ...toAgentCard(agent),
      signature: await signAgent(agent, signer, attackerKey),
    };
    // Verifier pins the real issuer key; the forged card was signed with the attacker key.
    const decision = await edgeVerifier(signer, keyPair.publicKey).verify(forged, {
      capability: 'x',
      action: 'y',
      now: 1_000_000,
    });
    expect(decision.reason).toBe('untrusted-key');
  });

  it('denies an unsigned card', async () => {
    const k = registry();
    const agent = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    const decision = await edgeVerifier(nodeSigner(), 'any-key').verify(toAgentCard(agent), {
      capability: 'fs',
      action: 'read',
    });
    expect(decision.reason).toBe('unsigned');
  });

  it('denies a tampered card as a bad signature', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      { name: 'bot', issuer: { id: 'team' }, activate: true },
      signer,
    );
    const card = { ...toAgentCard(agent), name: 'evil' };
    const decision = await edgeVerifier(signer, keyPair.publicKey).verify(card, {
      capability: 'x',
      action: 'y',
    });
    expect(decision.reason).toBe('bad-signature');
  });

  it('denies an expired card', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      {
        name: 'bot',
        issuer: { id: 'team' },
        capabilities: [{ name: 'x', actions: ['y'] }],
        activate: true,
        expiresAt: 2000,
      },
      signer,
    );
    const decision = await edgeVerifier(signer, keyPair.publicKey).verify(toAgentCard(agent), {
      capability: 'x',
      action: 'y',
      now: 3000,
    });
    expect(decision.reason).toBe('expired');
  });

  it('denies when the capability is not granted', async () => {
    const k = registry();
    const signer = nodeSigner();
    const { agent, keyPair } = await issueSigned(
      k,
      {
        name: 'bot',
        issuer: { id: 'team' },
        capabilities: [{ name: 'fs', actions: ['read'] }],
        activate: true,
      },
      signer,
    );
    const decision = await edgeVerifier(signer, keyPair.publicKey).verify(toAgentCard(agent), {
      capability: 'payments',
      action: 'refund',
      now: 1_000_000,
    });
    expect(decision.reason).toBe('capability-denied');
  });

  it('denies a non-active card', async () => {
    const k = registry();
    const signer = nodeSigner();
    // Sign while provisioned, then present the provisioned card.
    const { agent, keyPair } = await issueSigned(
      k,
      { name: 'bot', issuer: { id: 'team' }, capabilities: [{ name: 'x', actions: ['y'] }] },
      signer,
    );
    const decision = await edgeVerifier(signer, keyPair.publicKey).verify(toAgentCard(agent), {
      capability: 'x',
      action: 'y',
      now: 1_000_000,
    });
    expect(decision.reason).toBe('not-active');
  });
});
