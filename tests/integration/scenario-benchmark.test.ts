import { describe, expect, it } from 'vitest';
import { issueSigned, nodeSigner, toAgentCard, verifyAgentCard } from '../../src/a2a/index.js';
import { createKrikos } from '../../src/core/createKrikos.js';
import { edgeVerifier } from '../../src/edge/index.js';
import { keymeshBridge } from '../../src/integrations/index.js';
import type { Krikos } from '../../src/types.js';

/**
 * The S1-S10 fleet-governance benchmark: a permanent quality contract that walks one enterprise
 * fleet through its full lifecycle. The bounds are exact, not approximate; a regression on any of
 * them must fail and must never be re-calibrated to pass.
 */
describe('fleet governance benchmark S1-S10', () => {
  it('governs a fleet end to end with an intact audit chain', async () => {
    const clock = { now: Date.parse('2026-06-01T00:00:00Z') };
    const k: Krikos = createKrikos({ seed: 42, clock: () => clock.now });
    const signer = nodeSigner();
    const revoked: string[] = [];
    keymeshBridge(k, { revoke: (id) => revoked.push(id) });

    // S1: issue a fleet of ten agents under two issuers, half active, half provisioned.
    const ids: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const agent = k.issue({
        name: `agent-${index}`,
        issuer: { id: index % 2 === 0 ? 'platform' : 'data-team' },
        capabilities: [{ name: 'data', actions: ['read'], resources: ['/warehouse/*'] }],
        framework: 'hermes',
        activate: index < 5,
      });
      ids.push(agent.id);
    }
    expect(k.stats().total).toBe(10);
    expect(k.stats().byStatus.active).toBe(5);
    expect(k.stats().byStatus.provisioned).toBe(5);
    expect(k.stats().issuers).toBe(2);

    // S2: an active agent reads within scope, but not outside it.
    const first = ids[0] as string;
    expect(k.can(first, 'data', 'read', '/warehouse/orders')).toBe(true);
    expect(k.can(first, 'data', 'read', '/secrets/keys')).toBe(false);

    // S3: a provisioned agent cannot act until activated.
    const sixth = ids[5] as string;
    expect(k.can(sixth, 'data', 'read', '/warehouse/orders')).toBe(false);
    k.activate(sixth);
    expect(k.can(sixth, 'data', 'read', '/warehouse/orders')).toBe(true);

    // S4: suspend halts authorization, resume restores it.
    k.suspend(first, 'incident review');
    expect(k.can(first, 'data', 'read', '/warehouse/orders')).toBe(false);
    k.resume(first);
    expect(k.can(first, 'data', 'read', '/warehouse/orders')).toBe(true);

    // S5: rotate the credential; the fingerprint changes, authorization is unaffected.
    const beforeFp = k.get(first)?.fingerprint;
    const rotated = k.rotate(first);
    expect(rotated.credentialVersion).toBe(2);
    expect(rotated.fingerprint).not.toBe(beforeFp);
    expect(k.can(first, 'data', 'read', '/warehouse/orders')).toBe(true);

    // S6: grant then revoke a capability.
    k.grant(first, { name: 'admin', actions: ['configure'] });
    expect(k.can(first, 'admin', 'configure')).toBe(true);
    k.ungrant(first, 'admin');
    expect(k.can(first, 'admin', 'configure')).toBe(false);

    // S7: cryptographic identity verified against a pinned issuer key.
    const { agent: signed, keyPair } = await issueSigned(
      k,
      {
        name: 'signed-agent',
        issuer: { id: 'platform' },
        capabilities: [{ name: 'data', actions: ['read'] }],
        activate: true,
      },
      signer,
    );
    const card = toAgentCard(signed);
    expect(await verifyAgentCard(card, signer, keyPair.publicKey)).toBe(true);
    const edge = await edgeVerifier(signer, keyPair.publicKey).verify(card, {
      capability: 'data',
      action: 'read',
      now: clock.now,
    });
    expect(edge.allowed).toBe(true);

    // S8: expiry. Issue a short-lived agent, advance the clock, sweep.
    const ephemeral = k.issue({
      name: 'ephemeral',
      issuer: { id: 'platform' },
      activate: true,
      expiresAt: clock.now + 60_000,
    });
    expect(k.can(ephemeral.id, 'data', 'read')).toBe(false); // no data capability anyway
    clock.now += 120_000;
    const swept = k.sweepExpired();
    expect(swept.map((agent) => agent.id)).toContain(ephemeral.id);
    expect(k.get(ephemeral.id)?.status).toBe('expired');

    // S9: revoke cascades to the keymesh bridge; archive then prune the archived record.
    k.revoke(sixth, 'offboarded');
    expect(revoked).toContain(sixth);
    k.archive(sixth);
    const totalBeforePrune = k.stats().total;
    const auditBeforePrune = k.auditTrail().length;
    const pruned = k.prune(clock.now + 1);
    expect(pruned).toBe(1);
    expect(k.stats().total).toBe(totalBeforePrune - 1);
    // S10: the audit trail is never pruned and the hash chain stays intact.
    expect(k.auditTrail().length).toBe(auditBeforePrune);
    expect(k.verifyAuditChain()).toBe(true);
  });
});
