import { describe, expect, it } from 'vitest';
import { createKrikos } from '../../src/core/createKrikos.js';

/**
 * Coexistence smoke: Krikos loads alongside every published @takk sibling without a clash. The
 * siblings are optional peers, present here only as dev dependencies; importing them must not
 * throw, and the Krikos engine must keep working in the same process.
 */
const SIBLINGS = [
  '@takk/keymesh',
  '@takk/modelchain',
  '@takk/behavioralai',
  '@takk/noeticos',
  '@takk/racs',
  '@takk/gaptime',
] as const;

describe('sibling coexistence', () => {
  for (const name of SIBLINGS) {
    it(`imports ${name} without clashing`, async () => {
      const mod = (await import(name)) as Record<string, unknown>;
      expect(typeof mod).toBe('object');
      expect(Object.keys(mod).length).toBeGreaterThan(0);
    });
  }

  it('keeps the Krikos engine working with all siblings loaded', async () => {
    await Promise.all(SIBLINGS.map((name) => import(name)));
    const k = createKrikos({ seed: 7, clock: () => 1_000_000 });
    const agent = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'fs', actions: ['read'] }],
      activate: true,
    });
    expect(k.can(agent.id, 'fs', 'read')).toBe(true);
    expect(k.verifyAuditChain()).toBe(true);
  });
});
