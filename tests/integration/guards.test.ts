import { describe, expect, it } from 'vitest';
import { createKrikos } from '../../src/core/createKrikos.js';
import { mcpIdentityGuard } from '../../src/mcp/index.js';
import { guardVercelTools } from '../../src/vercel/index.js';

function registry() {
  return createKrikos({ seed: 7, clock: () => 1_000_000 });
}

describe('guardVercelTools', () => {
  it('runs an authorized tool and blocks an unauthorized one', async () => {
    const k = registry();
    const agent = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'tools', actions: ['lookup'] }],
      activate: true,
    });
    const ran: string[] = [];
    const tools = {
      lookup: {
        execute: (args: { q: string }) => {
          ran.push(`lookup:${args.q}`);
          return 'ok';
        },
      },
      deploy: {
        execute: (_args: { target: string }) => {
          ran.push('deploy');
          return 'deployed';
        },
      },
    };
    const guarded = guardVercelTools(k, agent.id, tools, {
      lookup: { capability: 'tools', action: 'lookup' },
      deploy: { capability: 'tools', action: 'deploy' },
    });
    expect(await guarded.lookup.execute?.({ q: 'x' })).toBe('ok');
    await expect(async () => guarded.deploy.execute?.({ target: 'prod' })).rejects.toThrow(
      /not authorized/,
    );
    expect(ran).toEqual(['lookup:x']);
    expect(k.auditTrail({ kind: 'access.denied' }).length).toBeGreaterThan(0);
  });

  it('leaves unmapped tools untouched', () => {
    const k = registry();
    const agent = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    const original = { ping: { execute: () => 'pong' } };
    const guarded = guardVercelTools(k, agent.id, original, {});
    expect(guarded.ping.execute?.()).toBe('pong');
  });

  it('derives a resource from the arguments', async () => {
    const k = registry();
    const agent = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'fs', actions: ['read'], resources: ['/data/*'] }],
      activate: true,
    });
    const tools = { read: { execute: (args: { path: string }) => `read ${args.path}` } };
    const guarded = guardVercelTools(k, agent.id, tools, {
      read: { capability: 'fs', action: 'read', resource: (args: { path: string }) => args.path },
    });
    expect(await guarded.read.execute?.({ path: '/data/x' })).toBe('read /data/x');
    await expect(async () => guarded.read.execute?.({ path: '/etc/passwd' })).rejects.toThrow();
  });
});

describe('mcpIdentityGuard', () => {
  it('authorizes a mapped tools/call route and denies the rest fail-closed', () => {
    const k = registry();
    const agent = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'mcp', actions: ['deploy'] }],
      activate: true,
    });
    const guard = mcpIdentityGuard(k, {
      'tools/call:deploy': { capability: 'mcp', action: 'deploy' },
    });
    expect(guard(agent.id, { method: 'tools/call', params: { name: 'deploy' } })).toBe(true);
    expect(guard(agent.id, { method: 'tools/call', params: { name: 'erase' } })).toBe(false);
    expect(guard(agent.id, { method: 'resources/read' })).toBe(false); // unmapped, fail-closed
  });

  it('allows unmapped routes when denyUnmapped is false', () => {
    const k = registry();
    const agent = k.issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    const guard = mcpIdentityGuard(k, {}, { denyUnmapped: false });
    expect(guard(agent.id, { method: 'resources/read' })).toBe(true);
  });

  it('falls back to a bare method route', () => {
    const k = registry();
    const agent = k.issue({
      name: 'bot',
      issuer: { id: 'team' },
      capabilities: [{ name: 'mcp', actions: ['resources/read'] }],
      activate: true,
    });
    const guard = mcpIdentityGuard(k, { 'resources/read': { capability: 'mcp' } });
    expect(guard(agent.id, { method: 'resources/read' })).toBe(true);
  });
});
