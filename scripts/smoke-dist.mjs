#!/usr/bin/env node
/**
 * Standalone dist smoke check, the dependency-free mirror of tests/integration/dist-parity.test.ts.
 * Run after `pnpm build` (wired as `pnpm smoke:dist`). Node built-ins only, no test framework, no
 * dev dependency.
 *
 * Proves the cross-bundle contract of the shipped package:
 * - `createKrikos` imported from the ESM bundle (dist/index.js) creates a working registry.
 * - `keymeshBridge` required from the CJS integrations bundle (dist/integrations/index.cjs via
 *   createRequire) observes that ESM registry, and a revocation drives a keymesh revoke across
 *   the bundle boundary.
 * - The lifecycle and authorization invariants hold: an active agent can act, a revoked one
 *   cannot, the audit chain stays intact.
 * - An Ed25519 round trip from the CJS a2a bundle signs and verifies an agent's card.
 *
 * Prints exactly one ok line on success, exits 1 with the failure on stderr otherwise.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const esmEntry = join(root, 'dist', 'index.js');
const cjsIntegrations = join(root, 'dist', 'integrations', 'index.cjs');
const cjsA2a = join(root, 'dist', 'a2a', 'index.cjs');

try {
  if (!existsSync(esmEntry) || !existsSync(cjsIntegrations) || !existsSync(cjsA2a)) {
    throw new Error('dist/ is missing or incomplete, run `pnpm build` first.');
  }

  const { createKrikos } = await import(pathToFileURL(esmEntry).href);
  const requireCjs = createRequire(import.meta.url);
  const { keymeshBridge } = requireCjs(cjsIntegrations);
  const { nodeSigner, signAgent, verifyAgent } = requireCjs(cjsA2a);
  assert.equal(typeof createKrikos, 'function', 'ESM bundle must export createKrikos');
  assert.equal(typeof keymeshBridge, 'function', 'CJS bundle must export keymeshBridge');

  let now = Date.parse('2026-06-01T00:00:00Z');
  const krikos = createKrikos({ seed: 7, clock: () => now });

  const revoked = [];
  const off = keymeshBridge(krikos, { revoke: (id) => revoked.push(id) });

  const agent = krikos.issue({
    name: 'billing-bot',
    issuer: { id: 'platform-team' },
    capabilities: [{ name: 'payments', actions: ['refund'] }],
    activate: true,
  });
  assert.equal(krikos.can(agent.id, 'payments', 'refund'), true, 'active agent must authorize');

  // Ed25519 round trip across the CJS a2a bundle boundary, verified against a pinned issuer key.
  const signer = nodeSigner();
  const keyPair = await signer.generateKeyPair();
  const signature = await signAgent(agent, signer, keyPair);
  const signed = krikos.attachSignature(agent.id, signature);
  assert.equal(
    await verifyAgent(signed, signer, keyPair.publicKey),
    true,
    'signed agent must verify against the pinned issuer key',
  );
  assert.equal(
    await verifyAgent(signed, signer, 'untrusted-key'),
    false,
    'an untrusted key must not verify (trust anchor)',
  );

  krikos.revoke(agent.id, 'offboarded');
  off();
  assert.equal(krikos.can(agent.id, 'payments', 'refund'), false, 'revoked agent must not authorize');
  assert.deepEqual(revoked, [agent.id], 'the CJS keymesh bridge must observe the ESM revoke');
  assert.equal(krikos.verifyAuditChain(), true, 'audit chain must stay intact');

  assert.throws(
    () => krikos.revoke.call({ notAn: 'engine' }, 'x'),
    'a foreign object where the registry is expected must throw at first method use',
  );

  console.log(
    'ok smoke-dist: ESM core and CJS integrations/a2a bundles interoperate, lifecycle and ' +
      'authorization hold, Ed25519 sign/verify round-trips, audit chain intact',
  );
} catch (error) {
  console.error(`smoke-dist: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
