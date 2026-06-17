import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const requireCjs = createRequire(import.meta.url);

/**
 * Cross-bundle contract: the shipped ESM and CJS artifacts interoperate. The global setup builds
 * dist/ before this suite runs, so the bundles exist.
 */
describe('dist parity', () => {
  it('ESM core and CJS integrations bundles interoperate', async () => {
    const { createKrikos } = await import(pathToFileURL(join(ROOT, 'dist', 'index.js')).href);
    const { keymeshBridge } = requireCjs(join(ROOT, 'dist', 'integrations', 'index.cjs')) as {
      keymeshBridge: (k: unknown, m: { revoke: (id: string) => void }) => () => void;
    };
    const krikos = createKrikos({ seed: 7, clock: () => 1_000_000 });
    const revoked: string[] = [];
    keymeshBridge(krikos, { revoke: (id) => revoked.push(id) });
    const agent = krikos.issue({ name: 'bot', issuer: { id: 'team' }, activate: true });
    krikos.revoke(agent.id);
    expect(revoked).toEqual([agent.id]);
    expect(krikos.verifyAuditChain()).toBe(true);
  });

  it('CJS a2a bundle signs and verifies across the boundary', async () => {
    const { createKrikos } = await import(pathToFileURL(join(ROOT, 'dist', 'index.js')).href);
    const { nodeSigner, signAgent, verifyAgent } = requireCjs(
      join(ROOT, 'dist', 'a2a', 'index.cjs'),
    ) as {
      nodeSigner: () => {
        algorithm: string;
        generateKeyPair: () => Promise<{ publicKey: string; privateKey: string }>;
      };
      signAgent: (a: unknown, s: unknown, k: unknown) => Promise<unknown>;
      verifyAgent: (a: unknown, s: unknown, t: unknown) => Promise<boolean>;
    };
    const krikos = createKrikos({ seed: 7, clock: () => 1_000_000 });
    const agent = krikos.issue({ name: 'bot', issuer: { id: 'team' } });
    const signer = nodeSigner();
    const keyPair = await signer.generateKeyPair();
    const signature = await signAgent(agent, signer, keyPair);
    const signed = krikos.attachSignature(agent.id, signature);
    expect(await verifyAgent(signed, signer, keyPair.publicKey)).toBe(true);
    // A signature from an untrusted key is rejected even when self-consistent.
    expect(await verifyAgent(signed, signer, 'not-the-issuer-key')).toBe(false);
  });

  it('a foreign object where the registry is expected fails loudly', async () => {
    const { createKrikos } = await import(pathToFileURL(join(ROOT, 'dist', 'index.js')).href);
    const krikos = createKrikos({ seed: 7 });
    expect(() => krikos.revoke.call({ notAn: 'engine' }, 'x')).toThrow();
  });
});
