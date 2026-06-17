import { describe, expect, it } from 'vitest';
import {
  ALLOWED_TRANSITIONS,
  canTransition,
  isAuthorizableStatus,
  isTerminalStatus,
} from '../../src/lifecycle/transitions.js';
import type { AgentStatus } from '../../src/types.js';

describe('lifecycle transitions', () => {
  it('permits the canonical lifecycle path', () => {
    expect(canTransition('provisioned', 'active')).toBe(true);
    expect(canTransition('active', 'suspended')).toBe(true);
    expect(canTransition('suspended', 'active')).toBe(true);
    expect(canTransition('active', 'revoked')).toBe(true);
    expect(canTransition('revoked', 'archived')).toBe(true);
    expect(canTransition('expired', 'archived')).toBe(true);
  });

  it('forbids resurrecting a revoked agent to active', () => {
    expect(canTransition('revoked', 'active')).toBe(false);
  });

  it('forbids any transition out of archived', () => {
    expect(ALLOWED_TRANSITIONS.archived).toHaveLength(0);
    for (const target of ['active', 'revoked', 'expired'] as AgentStatus[]) {
      expect(canTransition('archived', target)).toBe(false);
    }
  });

  it('marks only active as authorizable', () => {
    expect(isAuthorizableStatus('active')).toBe(true);
    for (const status of [
      'provisioned',
      'suspended',
      'revoked',
      'expired',
      'archived',
    ] as AgentStatus[]) {
      expect(isAuthorizableStatus(status)).toBe(false);
    }
  });

  it('marks revoked and archived as terminal', () => {
    expect(isTerminalStatus('revoked')).toBe(true);
    expect(isTerminalStatus('archived')).toBe(true);
    expect(isTerminalStatus('active')).toBe(false);
  });
});
