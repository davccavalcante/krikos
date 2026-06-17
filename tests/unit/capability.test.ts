import { describe, expect, it } from 'vitest';
import {
  assertValidCapability,
  capabilitiesAuthorize,
  capabilityAdmits,
  resourceMatches,
} from '../../src/capability/match.js';
import { KrikosError } from '../../src/errors.js';
import type { Capability } from '../../src/types.js';

describe('resourceMatches', () => {
  it('matches the universal wildcard', () => {
    expect(resourceMatches('*', '/anything')).toBe(true);
  });

  it('matches a trailing-star prefix', () => {
    expect(resourceMatches('/data/*', '/data/x')).toBe(true);
    expect(resourceMatches('/data/*', '/data/')).toBe(true);
    expect(resourceMatches('/data/*', '/other')).toBe(false);
  });

  it('matches exactly otherwise', () => {
    expect(resourceMatches('/x', '/x')).toBe(true);
    expect(resourceMatches('/x', '/xy')).toBe(false);
  });
});

describe('capabilityAdmits', () => {
  const cap: Capability = { name: 'fs', actions: ['read', 'write'], resources: ['/data/*'] };

  it('requires the action', () => {
    expect(capabilityAdmits(cap, 'read', '/data/x')).toBe(true);
    expect(capabilityAdmits(cap, 'delete', '/data/x')).toBe(false);
  });

  it('enforces resource scope when given a resource', () => {
    expect(capabilityAdmits(cap, 'read', '/data/x')).toBe(true);
    expect(capabilityAdmits(cap, 'read', '/etc/passwd')).toBe(false);
  });

  it('skips resource scope when no resource is requested', () => {
    expect(capabilityAdmits(cap, 'read', undefined)).toBe(true);
  });

  it('treats an unscoped capability as any-resource', () => {
    const open: Capability = { name: 'http', actions: ['get'] };
    expect(capabilityAdmits(open, 'get', 'https://example.com')).toBe(true);
  });

  it('denies an unscoped capability for a resource-bearing request under requireResourceScope', () => {
    const open: Capability = { name: 'fs', actions: ['read'] };
    // Without the flag, an unscoped capability admits any resource.
    expect(capabilityAdmits(open, 'read', '/etc/shadow')).toBe(true);
    // With least-privilege enforcement, a resource-bearing request needs an explicitly scoped cap.
    expect(capabilityAdmits(open, 'read', '/etc/shadow', true)).toBe(false);
    // A resource-less request is still admitted.
    expect(capabilityAdmits(open, 'read', undefined, true)).toBe(true);
    // An explicitly scoped capability still works under the flag.
    expect(capabilityAdmits(cap, 'read', '/data/x', true)).toBe(true);
  });
});

describe('capabilitiesAuthorize', () => {
  const caps: Capability[] = [
    { name: 'payments', actions: ['refund'], resources: ['/invoices/*'] },
    { name: 'http', actions: ['get'] },
  ];

  it('authorizes a matching name, action, and resource', () => {
    expect(capabilitiesAuthorize(caps, 'payments', 'refund', '/invoices/1')).toBe(true);
  });

  it('denies a wrong name', () => {
    expect(capabilitiesAuthorize(caps, 'secrets', 'refund', '/invoices/1')).toBe(false);
  });

  it('denies a wrong resource', () => {
    expect(capabilitiesAuthorize(caps, 'payments', 'refund', '/ledger/1')).toBe(false);
  });
});

describe('assertValidCapability', () => {
  it('accepts a well-formed capability', () => {
    expect(() => assertValidCapability({ name: 'fs', actions: ['read'] })).not.toThrow();
  });

  it('rejects an empty name', () => {
    expect(() => assertValidCapability({ name: '', actions: ['read'] })).toThrow(KrikosError);
  });

  it('rejects an empty actions list', () => {
    expect(() => assertValidCapability({ name: 'fs', actions: [] })).toThrow(KrikosError);
  });

  it('rejects a non-string action', () => {
    expect(() => assertValidCapability({ name: 'fs', actions: [42 as unknown as string] })).toThrow(
      KrikosError,
    );
  });
});
