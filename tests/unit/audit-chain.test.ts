import { describe, expect, it } from 'vitest';
import { GENESIS_HASH, makeEvent, verifyAuditChain } from '../../src/audit/chain.js';
import type { AgentId, AuditEvent } from '../../src/types.js';

function chain(count: number): AuditEvent[] {
  const events: AuditEvent[] = [];
  let prev = GENESIS_HASH;
  for (let index = 1; index <= count; index += 1) {
    const event = makeEvent(
      {
        sequence: index,
        at: 1_000 + index,
        kind: 'agent.issued',
        agentId: `agt_${index}` as AgentId,
        actor: 'test',
        detail: `event ${index}`,
      },
      prev,
    );
    events.push(event);
    prev = event.hash;
  }
  return events;
}

describe('audit chain', () => {
  it('verifies an empty trail', () => {
    expect(verifyAuditChain([])).toBe(true);
  });

  it('links events genesis-first and verifies', () => {
    const events = chain(5);
    expect(events[0]?.prevHash).toBe(GENESIS_HASH);
    expect(verifyAuditChain(events)).toBe(true);
  });

  it('freezes each event', () => {
    const [event] = chain(1);
    expect(Object.isFrozen(event)).toBe(true);
  });

  it('detects a tampered detail', () => {
    const events = chain(4);
    const forged = { ...(events[1] as AuditEvent), detail: 'forged' };
    const tampered = [events[0], forged, events[2], events[3]] as AuditEvent[];
    expect(verifyAuditChain(tampered)).toBe(false);
  });

  it('detects a broken prevHash link', () => {
    const events = chain(3);
    const broken = [
      events[0],
      { ...(events[1] as AuditEvent), prevHash: GENESIS_HASH },
      events[2],
    ] as AuditEvent[];
    expect(verifyAuditChain(broken)).toBe(false);
  });
});
