/**
 * Minimal end-to-end example: issue an agent, authorize it, drive its lifecycle, and read the
 * tamper-evident audit trail. Run with `node --import tsx examples/basic.ts`.
 */
import { createKrikos } from '@takk/krikos';

const krikos = createKrikos();

// 1. Issue an identity for an agent and activate it.
const agent = krikos.issue({
  name: 'billing-reconciler',
  issuer: { id: 'platform-team' },
  capabilities: [{ name: 'payments', actions: ['read', 'refund'], resources: ['/invoices/*'] }],
  activate: true,
});
console.log('issued', agent.id, agent.fingerprint);

// 2. Fail-closed authorization at the boundary, recorded in the audit trail.
console.log('can refund /invoices/2026-06 ?', krikos.authorize(agent.id, 'payments', 'refund', '/invoices/2026-06'));
console.log('can refund /ledger     ?', krikos.authorize(agent.id, 'payments', 'refund', '/ledger/1'));

// 3. Lifecycle: suspend, resume, rotate the credential, revoke.
krikos.suspend(agent.id, 'incident review');
console.log('can refund while suspended ?', krikos.can(agent.id, 'payments', 'refund', '/invoices/2026-06'));
krikos.resume(agent.id);
const rotated = krikos.rotate(agent.id);
console.log('rotated to credential v', rotated.credentialVersion);
krikos.revoke(agent.id, 'offboarded');
console.log('can refund after revoke ?', krikos.can(agent.id, 'payments', 'refund', '/invoices/2026-06'));

// 4. The audit trail is append-only and tamper-evident.
console.log('audit chain intact ?', krikos.verifyAuditChain());
console.log('stats', krikos.stats());
