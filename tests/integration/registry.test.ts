import { describe, expect, it } from 'vitest';
import { createKrikos } from '../../src/core/createKrikos.js';
import { KrikosError } from '../../src/errors.js';
import { memoryState } from '../../src/state/memory.js';
import type { Krikos } from '../../src/types.js';

function fixedClock(start = 1_000_000): { now: number; clock: () => number } {
  const holder = { now: start, clock: (): number => holder.now };
  return holder;
}

function newRegistry(clock?: () => number): Krikos {
  return createKrikos({ seed: 7, ...(clock !== undefined ? { clock } : {}) });
}

describe('issue', () => {
  it('issues a provisioned agent with a deterministic id and fingerprint', () => {
    const a = newRegistry().issue({ name: 'bot', issuer: { id: 'team' } });
    const b = newRegistry().issue({ name: 'bot', issuer: { id: 'team' } });
    expect(a.id).toBe(b.id);
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.status).toBe('provisioned');
    expect(a.credentialVersion).toBe(1);
  });

  it('can issue directly active', () => {
    const agent = newRegistry().issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    expect(agent.status).toBe('active');
    expect(agent.activatedAt).not.toBeNull();
  });

  it('rejects a missing name or issuer', () => {
    const k = newRegistry();
    expect(() => k.issue({ name: '', issuer: { id: 'team' } })).toThrow(KrikosError);
    expect(() => k.issue({ name: 'x', issuer: { id: '' } })).toThrow(KrikosError);
  });

  it('rejects a duplicate explicit id', () => {
    const k = newRegistry();
    k.issue({ name: 'a', issuer: { id: 'team' }, id: 'agt_fixed' });
    expect(() => k.issue({ name: 'b', issuer: { id: 'team' }, id: 'agt_fixed' })).toThrow(
      /already exists/,
    );
  });

  it('enforces maxAgents', () => {
    const k = createKrikos({ seed: 7, maxAgents: 1 });
    k.issue({ name: 'a', issuer: { id: 'team' } });
    expect(() => k.issue({ name: 'b', issuer: { id: 'team' } })).toThrow(/maxAgents/);
  });

  it('rejects a malformed capability', () => {
    const k = newRegistry();
    expect(() =>
      k.issue({ name: 'a', issuer: { id: 'team' }, capabilities: [{ name: 'fs', actions: [] }] }),
    ).toThrow(KrikosError);
  });
});

describe('lifecycle', () => {
  it('drives the canonical path and audits each step', () => {
    const k = newRegistry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' } });
    k.activate(a.id);
    k.suspend(a.id, 'review');
    k.resume(a.id);
    k.revoke(a.id, 'offboarded');
    const kinds = k.auditTrail({ agentId: a.id }).map((event) => event.kind);
    expect(kinds).toEqual([
      'agent.issued',
      'agent.activated',
      'agent.suspended',
      'agent.resumed',
      'agent.revoked',
    ]);
    expect(k.get(a.id)?.status).toBe('revoked');
  });

  it('rejects illegal transitions', () => {
    const k = newRegistry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' } });
    k.activate(a.id);
    k.revoke(a.id);
    expect(() => k.resume(a.id)).toThrow(KrikosError);
    expect(() => k.activate(a.id)).toThrow(KrikosError);
  });

  it('activate refuses a suspended agent (resume is the move)', () => {
    const k = newRegistry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    k.suspend(a.id);
    expect(() => k.activate(a.id)).toThrow(/resume/);
  });

  it('archives a revoked agent', () => {
    const k = newRegistry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' } });
    k.revoke(a.id);
    expect(k.archive(a.id).status).toBe('archived');
  });
});

describe('authorization', () => {
  it('is fail-closed except for an active, unexpired, capable agent', () => {
    const clock = fixedClock();
    const k = newRegistry(clock.clock);
    const a = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'payments', actions: ['refund'], resources: ['/invoices/*'] }],
    });
    expect(k.can(a.id, 'payments', 'refund', '/invoices/1')).toBe(false); // provisioned
    k.activate(a.id);
    expect(k.can(a.id, 'payments', 'refund', '/invoices/1')).toBe(true);
    expect(k.can(a.id, 'payments', 'refund', '/ledger/1')).toBe(false); // resource scope
    expect(k.can(a.id, 'payments', 'delete', '/invoices/1')).toBe(false); // action
    expect(k.can(a.id, 'secrets', 'read')).toBe(false); // capability
    k.suspend(a.id);
    expect(k.can(a.id, 'payments', 'refund', '/invoices/1')).toBe(false);
  });

  it('denies an unknown agent', () => {
    expect(newRegistry().can('agt_nope', 'x', 'y')).toBe(false);
  });

  it('enforces least privilege when requireResourceScope is set', () => {
    const scoped = createKrikos({ seed: 7, requireResourceScope: true });
    const a = scoped.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'fs', actions: ['read'] }], // no resource scope
      activate: true,
    });
    // A resource-bearing request is denied because the capability declares no scope.
    expect(scoped.can(a.id, 'fs', 'read', '/etc/shadow')).toBe(false);
    // A resource-less request is still allowed.
    expect(scoped.can(a.id, 'fs', 'read')).toBe(true);
    // Default registry (flag off) admits the unscoped capability for any resource.
    const lax = newRegistry();
    const b = lax.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'fs', actions: ['read'] }],
      activate: true,
    });
    expect(lax.can(b.id, 'fs', 'read', '/etc/shadow')).toBe(true);
  });

  it('records authorize decisions in the audit trail', () => {
    const k = newRegistry();
    const a = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'http', actions: ['get'] }],
      activate: true,
    });
    expect(k.authorize(a.id, 'http', 'get')).toBe(true);
    expect(k.authorize(a.id, 'http', 'post')).toBe(false);
    const kinds = k.auditTrail({ agentId: a.id }).map((event) => event.kind);
    expect(kinds).toContain('access.allowed');
    expect(kinds).toContain('access.denied');
  });

  it('records a denial against an unknown agent id', () => {
    const k = newRegistry();
    expect(k.authorize('agt_ghost', 'x', 'y')).toBe(false);
    expect(k.auditTrail().some((event) => event.kind === 'access.denied')).toBe(true);
  });
});

describe('expiry', () => {
  it('fails closed past expiry even before a sweep', () => {
    const clock = fixedClock(1000);
    const k = newRegistry(clock.clock);
    const a = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      activate: true,
      capabilities: [{ name: 'x', actions: ['y'] }],
      expiresAt: 2000,
    });
    expect(k.can(a.id, 'x', 'y')).toBe(true);
    clock.now = 2001;
    expect(k.can(a.id, 'x', 'y')).toBe(false);
    // Read view reflects expiry without an explicit sweep.
    expect(k.get(a.id)?.status).toBe('expired');
    // The stored record is unchanged until sweep.
    expect(k.snapshot().agents[0]?.status).toBe('active');
  });

  it('sweepExpired transitions and records', () => {
    const clock = fixedClock(1000);
    const k = newRegistry(clock.clock);
    const a = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true, expiresAt: 2000 });
    clock.now = 3000;
    const swept = k.sweepExpired();
    expect(swept.map((agent) => agent.id)).toEqual([a.id]);
    expect(k.snapshot().agents[0]?.status).toBe('expired');
    expect(k.auditTrail({ kind: 'agent.expired' })).toHaveLength(1);
  });

  it('renew brings an expired agent back to active', () => {
    const clock = fixedClock(1000);
    const k = newRegistry(clock.clock);
    const a = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true, expiresAt: 2000 });
    clock.now = 3000;
    k.sweepExpired();
    const renewed = k.renew(a.id, 9000);
    expect(renewed.status).toBe('active');
    expect(renewed.expiresAt).toBe(9000);
  });
});

describe('rotation and capabilities', () => {
  it('rotate bumps the credential version and changes the fingerprint', () => {
    const k = newRegistry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    const rotated = k.rotate(a.id);
    expect(rotated.credentialVersion).toBe(2);
    expect(rotated.fingerprint).not.toBe(a.fingerprint);
  });

  it('grant and ungrant change capabilities and the fingerprint', () => {
    const k = newRegistry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    const granted = k.grant(a.id, { name: 'fs', actions: ['read'] });
    expect(granted.capabilities).toHaveLength(1);
    expect(granted.fingerprint).not.toBe(a.fingerprint);
    expect(k.can(a.id, 'fs', 'read')).toBe(true);
    const ungranted = k.ungrant(a.id, 'fs');
    expect(ungranted.capabilities).toHaveLength(0);
    expect(k.can(a.id, 'fs', 'read')).toBe(false);
  });

  it('grant replaces a same-named capability rather than duplicating', () => {
    const k = newRegistry();
    const a = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'fs', actions: ['read'] }],
      activate: true,
    });
    k.grant(a.id, { name: 'fs', actions: ['read', 'write'] });
    const agent = k.get(a.id);
    expect(agent?.capabilities).toHaveLength(1);
    expect(k.can(a.id, 'fs', 'write')).toBe(true);
  });
});

describe('queries and stats', () => {
  it('filters by status, issuer, framework, and capability', () => {
    const k = newRegistry();
    const a = k.issue({
      name: 'a',
      issuer: { id: 'team-1' },
      framework: 'hermes',
      capabilities: [{ name: 'fs', actions: ['read'] }],
      activate: true,
    });
    k.issue({ name: 'b', issuer: { id: 'team-2' } });
    expect(k.list({ status: 'active' }).map((x) => x.id)).toEqual([a.id]);
    expect(k.list({ issuer: 'team-2' })).toHaveLength(1);
    expect(k.list({ framework: 'hermes' }).map((x) => x.id)).toEqual([a.id]);
    expect(k.list({ capability: 'fs' }).map((x) => x.id)).toEqual([a.id]);
  });

  it('counts by status and authorizable', () => {
    const k = newRegistry();
    k.issue({ name: 'a', issuer: { id: 'team' }, activate: true });
    k.issue({ name: 'b', issuer: { id: 'team' } });
    const stats = k.stats();
    expect(stats.total).toBe(2);
    expect(stats.byStatus.active).toBe(1);
    expect(stats.byStatus.provisioned).toBe(1);
    expect(stats.authorizable).toBe(1);
    expect(stats.issuers).toBe(1);
  });
});

describe('audit integrity and prune', () => {
  it('keeps the audit hash chain intact across many operations', () => {
    const k = newRegistry();
    const a = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    k.suspend(a.id);
    k.resume(a.id);
    k.rotate(a.id);
    k.revoke(a.id);
    expect(k.verifyAuditChain()).toBe(true);
  });

  it('prune drops archived agents but never the audit trail', () => {
    const clock = fixedClock(1000);
    const k = newRegistry(clock.clock);
    const a = k.issue({ name: 'bot', issuer: { id: 'team' } });
    k.revoke(a.id);
    clock.now = 2000;
    k.archive(a.id);
    const auditBefore = k.auditTrail().length;
    clock.now = 3000;
    const pruned = k.prune(2500);
    expect(pruned).toBe(1);
    expect(k.get(a.id)).toBeUndefined();
    expect(k.auditTrail()).toHaveLength(auditBefore);
    expect(k.verifyAuditChain()).toBe(true);
  });
});

describe('persistence', () => {
  it('round-trips a snapshot through a backend', async () => {
    const backend = memoryState();
    const clock = fixedClock();
    const first = createKrikos({ seed: 7, state: backend, clock: clock.clock });
    const a = first.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'fs', actions: ['read'] }],
      activate: true,
    });
    await first.flush();

    const second = createKrikos({ seed: 7, state: backend, clock: clock.clock });
    await second.flush();
    expect(second.get(a.id)?.name).toBe('bot');
    expect(second.can(a.id, 'fs', 'read')).toBe(true);
    expect(second.verifyAuditChain()).toBe(true);
  });

  it('emits telemetry for lifecycle events', () => {
    const events: string[] = [];
    const k = createKrikos({ seed: 7, telemetry: (event) => events.push(event.kind) });
    const a = k.issue({ name: 'bot', issuer: { id: 'team' } });
    k.activate(a.id);
    expect(events).toContain('agent.issued');
    expect(events).toContain('agent.activated');
  });
});
