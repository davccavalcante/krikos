import { describe, expect, it } from 'vitest';
import { createKrikos } from '../../src/core/createKrikos.js';
import {
  behavioralaiBridge,
  gaptimeBridge,
  keymeshBridge,
  registerHermesAgent,
  registerLangChainAgent,
  registerMastraAgent,
} from '../../src/integrations/index.js';

function registry() {
  return createKrikos({ seed: 7, clock: () => 1_000_000 });
}

describe('framework registration', () => {
  it('registers a Hermes agent with tools mapped to a capability', () => {
    const k = registry();
    const agent = registerHermesAgent(
      k,
      { name: 'ops-hermes', tools: ['shell', 'web'] },
      { issuer: { id: 'platform' }, activate: true },
    );
    expect(agent.framework).toBe('hermes');
    expect(k.can(agent.id, 'hermes', 'shell')).toBe(true);
    expect(k.can(agent.id, 'hermes', 'web')).toBe(true);
    expect(k.can(agent.id, 'hermes', 'unknown')).toBe(false);
  });

  it('registers Mastra and LangChain agents under their framework tags', () => {
    const k = registry();
    const mastra = registerMastraAgent(k, { name: 'm' }, { issuer: { id: 'p' } });
    const langchain = registerLangChainAgent(k, { name: 'l' }, { issuer: { id: 'p' } });
    expect(mastra.framework).toBe('mastra');
    expect(langchain.framework).toBe('langchain');
  });
});

describe('sibling bridges', () => {
  it('keymeshBridge revokes credentials on revoke and expire', () => {
    const clock = { now: 1000 };
    const k = createKrikos({ seed: 7, clock: () => clock.now });
    const revoked: string[] = [];
    keymeshBridge(k, { revoke: (id) => revoked.push(id) });

    const a = k.issue({ name: 'a', issuer: { id: 'p' }, activate: true });
    const b = k.issue({ name: 'b', issuer: { id: 'p' }, activate: true, expiresAt: 2000 });
    k.revoke(a.id);
    clock.now = 3000;
    k.sweepExpired();
    expect(revoked).toContain(a.id);
    expect(revoked).toContain(b.id);
  });

  it('gaptimeBridge records lifecycle as facts', () => {
    const k = registry();
    const facts: { predicate: string; object: string }[] = [];
    gaptimeBridge(k, {
      assert: (input) => {
        facts.push({ predicate: input.predicate, object: input.object });
      },
    });
    const a = k.issue({ name: 'a', issuer: { id: 'p' } });
    k.activate(a.id);
    expect(facts.some((fact) => fact.object === 'agent.issued')).toBe(true);
    expect(facts.some((fact) => fact.object === 'agent.activated')).toBe(true);
  });

  it('behavioralaiBridge forwards namespaced events', () => {
    const k = registry();
    const observed: string[] = [];
    behavioralaiBridge(k, { observe: (event) => observed.push(event.kind) });
    k.issue({ name: 'a', issuer: { id: 'p' } });
    expect(observed).toContain('krikos.agent.issued');
  });

  it('unsubscribe stops the bridge', () => {
    const k = registry();
    const revoked: string[] = [];
    const off = keymeshBridge(k, { revoke: (id) => revoked.push(id) });
    off();
    const a = k.issue({ name: 'a', issuer: { id: 'p' }, activate: true });
    k.revoke(a.id);
    expect(revoked).toHaveLength(0);
  });
});
