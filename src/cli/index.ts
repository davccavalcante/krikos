/**
 * Krikos command-line interface.
 *
 * One Node-only binary over the same engine the library exposes, backed by a JSON state file so
 * agent identities survive between invocations. Commands cover the full lifecycle: issue and list
 * agents, drive each through activate, suspend, resume, revoke, rotate, renew, and archive, grant
 * and revoke capabilities, run a fail-closed authorization check, print and verify the audit
 * trail, run a deterministic demo, inspect a dashboard, and serve a hardened read API.
 *
 * The first line of `help` is exactly `krikos 1.0.0` and `version` prints exactly `1.0.0`; both
 * are part of the package's CI contract and must not drift.
 *
 * @packageDocumentation
 */

import { createKrikos } from '../core/createKrikos.js';
import { KrikosError } from '../errors.js';
import { fileState } from '../state/file.js';
import type { Agent, AgentStatus, Capability, Krikos } from '../types.js';
import { flagPresent, parseArgs, readNumber, readString } from './args.js';
import { runInspect } from './inspect.js';
import { runServe } from './serve.js';

const VERSION = '1.0.0';

const HELP = `krikos ${VERSION}
Identity registry and lifecycle management for Massive Intelligence (IM) agents.

Usage:
  krikos <command> [options]

Commands:
  issue          Issue a new agent identity
  list           List agents, optionally filtered
  show           Print one agent by id
  activate       Activate a provisioned agent
  suspend        Suspend an active agent
  resume         Resume a suspended agent
  revoke         Permanently revoke an agent
  rotate         Rotate an agent's credential (new fingerprint)
  renew          Change an agent's expiration
  archive        Archive a revoked or expired agent
  grant          Grant a capability to an agent
  ungrant        Remove a capability from an agent
  can            Check authorization (exit 0 allow, 3 deny), no audit
  authorize      Check authorization and record it in the audit trail
  sweep          Expire agents past their expiration instant
  audit          Print the audit trail
  verify         Verify the audit hash chain (exit 0 intact, 4 broken)
  stats          Print registry statistics
  demo           Run a deterministic lifecycle walkthrough (no state file)
  inspect        Print a registry dashboard, optionally --watch
  serve          Start a hardened read-only HTTP API
  version        Print the version
  help           Print this help

Common options:
  --state <path>     JSON state file (required for all stateful commands)
  --json             Emit machine-readable JSON instead of text

A capability is written "name:action1,action2" with optional "@res1,res2" scope,
for example "filesystem:read,write@/data/*". Timestamps are epoch milliseconds;
ISO-8601 strings are accepted for --expires.

Examples:
  krikos issue --state fleet.json --name billing-bot --issuer platform-team \\
    --cap payments:read,refund --activate
  krikos can --state fleet.json --id <id> --capability payments --action refund
  krikos revoke --state fleet.json --id <id> --reason "offboarded"
  krikos demo
`;

/** Writes a line to stdout. */
function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** Writes a line to stderr. */
function err(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** Parses a timestamp flag: epoch-milliseconds number or ISO-8601 string. */
function parseInstant(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && value.trim() !== '') return asNumber;
  const asDate = Date.parse(value);
  if (!Number.isNaN(asDate)) return asDate;
  throw KrikosError.invalid(`'${value}' is not an epoch-milliseconds number or ISO-8601 string.`);
}

/** Parses a capability flag of the form "name:action1,action2[@res1,res2]". */
function parseCapability(value: string): Capability {
  const at = value.indexOf('@');
  const head = at === -1 ? value : value.slice(0, at);
  const resourcesPart = at === -1 ? undefined : value.slice(at + 1);
  const colon = head.indexOf(':');
  if (colon <= 0) {
    throw KrikosError.invalid(`--cap must be "name:action1,action2", received '${value}'.`);
  }
  const name = head.slice(0, colon);
  const actions = head
    .slice(colon + 1)
    .split(',')
    .map((action) => action.trim())
    .filter((action) => action.length > 0);
  if (actions.length === 0) {
    throw KrikosError.invalid(`--cap '${value}' lists no actions.`);
  }
  const resources =
    resourcesPart !== undefined
      ? resourcesPart
          .split(',')
          .map((resource) => resource.trim())
          .filter((resource) => resource.length > 0)
      : undefined;
  return resources !== undefined ? { name, actions, resources } : { name, actions };
}

/** Renders one agent as a single human line. */
function fmtAgent(agent: Agent): string {
  const caps = agent.capabilities.map((capability) => capability.name).join(',') || '(none)';
  const expires = agent.expiresAt === null ? 'never' : new Date(agent.expiresAt).toISOString();
  return `${agent.id}  ${agent.name}  [${agent.status}]  issuer=${agent.issuer.id}  caps=${caps}  fp=${agent.fingerprint}  cv=${agent.credentialVersion}  expires=${expires}`;
}

/** Builds an engine bound to a state file and awaits its restore. */
async function openRegistry(path: string): Promise<Krikos> {
  const krikos = createKrikos({ state: fileState({ path }) });
  await krikos.flush();
  return krikos;
}

/** Requires the --state flag, throwing a usage error otherwise. */
function requireState(args: ReturnType<typeof parseArgs>): string {
  const path = readString(args, 'state');
  if (path === undefined) throw KrikosError.invalid('this command requires --state <path>.');
  return path;
}

/** Requires the --id flag. */
function requireId(args: ReturnType<typeof parseArgs>): string {
  const id = readString(args, 'id');
  if (id === undefined) throw KrikosError.invalid('this command requires --id <agent-id>.');
  return id;
}

function emitAgent(args: ReturnType<typeof parseArgs>, agent: Agent): void {
  if (flagPresent(args, 'json')) out(JSON.stringify(agent));
  else out(fmtAgent(agent));
}

async function cmdIssue(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const name = readString(args, 'name');
  const issuer = readString(args, 'issuer');
  if (!name || !issuer) {
    throw KrikosError.invalid('issue requires --name and --issuer.');
  }
  const capValue = readString(args, 'cap');
  const ttl = readNumber(args, 'ttl', Number.NaN);
  const krikos = await openRegistry(path);
  const agent = krikos.issue({
    name,
    issuer: { id: issuer },
    ...(capValue !== undefined ? { capabilities: [parseCapability(capValue)] } : {}),
    ...(flagPresent(args, 'activate') ? { activate: true } : {}),
    ...(ttl !== undefined && Number.isFinite(ttl) ? { expiresAt: Date.now() + ttl } : {}),
  });
  await krikos.flush();
  emitAgent(args, agent);
  return 0;
}

async function cmdList(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const krikos = await openRegistry(path);
  const status = readString(args, 'status') as AgentStatus | undefined;
  const issuer = readString(args, 'issuer');
  const framework = readString(args, 'framework');
  const capability = readString(args, 'capability');
  const agents = krikos.list({
    ...(status !== undefined ? { status } : {}),
    ...(issuer !== undefined ? { issuer } : {}),
    ...(framework !== undefined ? { framework } : {}),
    ...(capability !== undefined ? { capability } : {}),
  });
  if (flagPresent(args, 'json')) out(JSON.stringify(agents));
  else {
    if (agents.length === 0) out('(no matching agents)');
    for (const agent of agents) out(fmtAgent(agent));
  }
  return 0;
}

async function cmdShow(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const id = requireId(args);
  const krikos = await openRegistry(path);
  const agent = krikos.get(id);
  if (agent === undefined) throw KrikosError.notFound(`no agent with id '${id}'.`);
  emitAgent(args, agent);
  return 0;
}

type SimpleOp = (krikos: Krikos, id: string, reason: string | undefined, actor: string) => Agent;

async function runOp(args: ReturnType<typeof parseArgs>, op: SimpleOp): Promise<number> {
  const path = requireState(args);
  const id = requireId(args);
  const reason = readString(args, 'reason');
  const actor = readString(args, 'actor') ?? 'cli';
  const krikos = await openRegistry(path);
  const agent = op(krikos, id, reason, actor);
  await krikos.flush();
  emitAgent(args, agent);
  return 0;
}

async function cmdRenew(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const id = requireId(args);
  const actor = readString(args, 'actor') ?? 'cli';
  const expiresRaw = readString(args, 'expires');
  if (expiresRaw === undefined)
    throw KrikosError.invalid('renew requires --expires <instant|never>.');
  const expiresAt = expiresRaw === 'never' ? null : (parseInstant(expiresRaw) ?? null);
  const krikos = await openRegistry(path);
  const agent = krikos.renew(id, expiresAt, actor);
  await krikos.flush();
  emitAgent(args, agent);
  return 0;
}

async function cmdGrant(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const id = requireId(args);
  const capValue = readString(args, 'cap');
  if (capValue === undefined)
    throw KrikosError.invalid('grant requires --cap "name:action1,action2".');
  const actor = readString(args, 'actor') ?? 'cli';
  const krikos = await openRegistry(path);
  const agent = krikos.grant(id, parseCapability(capValue), actor);
  await krikos.flush();
  emitAgent(args, agent);
  return 0;
}

async function cmdUngrant(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const id = requireId(args);
  const capability = readString(args, 'capability');
  if (capability === undefined) throw KrikosError.invalid('ungrant requires --capability <name>.');
  const actor = readString(args, 'actor') ?? 'cli';
  const krikos = await openRegistry(path);
  const agent = krikos.ungrant(id, capability, actor);
  await krikos.flush();
  emitAgent(args, agent);
  return 0;
}

async function cmdCan(args: ReturnType<typeof parseArgs>, record: boolean): Promise<number> {
  const path = requireState(args);
  const id = requireId(args);
  const capability = readString(args, 'capability');
  const action = readString(args, 'action');
  if (!capability || !action) {
    throw KrikosError.invalid(
      `${record ? 'authorize' : 'can'} requires --capability and --action.`,
    );
  }
  const resource = readString(args, 'resource');
  const krikos = await openRegistry(path);
  const allowed = record
    ? krikos.authorize(id, capability, action, resource, readString(args, 'actor') ?? 'cli')
    : krikos.can(id, capability, action, resource);
  if (record) await krikos.flush();
  if (flagPresent(args, 'json')) out(JSON.stringify({ allowed }));
  else out(allowed ? 'allow' : 'deny');
  return allowed ? 0 : 3;
}

async function cmdSweep(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const krikos = await openRegistry(path);
  const swept = krikos.sweepExpired();
  await krikos.flush();
  if (flagPresent(args, 'json')) out(JSON.stringify(swept));
  else {
    out(`expired ${swept.length} agent(s)`);
    for (const agent of swept) out(`  ${fmtAgent(agent)}`);
  }
  return 0;
}

async function cmdAudit(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const krikos = await openRegistry(path);
  const limit = readNumber(args, 'limit', Number.POSITIVE_INFINITY);
  const agentId = readString(args, 'agent');
  const events = krikos.auditTrail({
    ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
    ...(agentId !== undefined ? { agentId } : {}),
  });
  if (flagPresent(args, 'json')) out(JSON.stringify(events));
  else {
    for (const event of events) {
      out(
        `#${event.sequence} ${new Date(event.at).toISOString()} ${event.kind} ${event.agentId} by ${event.actor} ${event.detail}`,
      );
    }
  }
  return 0;
}

async function cmdVerify(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const krikos = await openRegistry(path);
  const intact = krikos.verifyAuditChain();
  if (flagPresent(args, 'json')) out(JSON.stringify({ intact }));
  else out(intact ? 'audit chain intact' : 'audit chain BROKEN');
  return intact ? 0 : 4;
}

async function cmdStats(args: ReturnType<typeof parseArgs>): Promise<number> {
  const path = requireState(args);
  const krikos = await openRegistry(path);
  const stats = krikos.stats();
  if (flagPresent(args, 'json')) out(JSON.stringify(stats));
  else {
    out(`total          ${stats.total}`);
    out(`authorizable   ${stats.authorizable}`);
    out(`issuers        ${stats.issuers}`);
    out(`audit events   ${stats.auditEvents}`);
    for (const status of Object.keys(stats.byStatus) as AgentStatus[]) {
      out(`  ${status.padEnd(13)}${stats.byStatus[status]}`);
    }
  }
  return 0;
}

/**
 * Runs a deterministic, self-contained walkthrough: issue an agent, activate it, check that it
 * can act, suspend and confirm it cannot, resume, rotate the credential, then revoke it. Needs no
 * state file. The output is byte-stable for documentation.
 */
async function cmdDemo(args: ReturnType<typeof parseArgs>): Promise<number> {
  let tick = Date.parse('2026-01-01T00:00:00Z');
  const krikos = createKrikos({ seed: 7, clock: () => tick });
  const issuer = { id: 'platform-team' };

  const agent = krikos.issue({
    name: 'billing-reconciler',
    issuer,
    capabilities: [{ name: 'payments', actions: ['read', 'refund'], resources: ['/invoices/*'] }],
  });
  krikos.activate(agent.id, 'cli');
  const allowedActive = krikos.can(agent.id, 'payments', 'refund', '/invoices/2026-06');
  tick += 1000;
  krikos.suspend(agent.id, 'review', 'cli');
  const allowedSuspended = krikos.can(agent.id, 'payments', 'refund', '/invoices/2026-06');
  tick += 1000;
  krikos.resume(agent.id, 'cli');
  const rotated = krikos.rotate(agent.id, 'cli');
  tick += 1000;
  krikos.revoke(agent.id, 'offboarded', 'cli');
  const allowedRevoked = krikos.can(agent.id, 'payments', 'refund', '/invoices/2026-06');

  if (flagPresent(args, 'json')) {
    out(
      JSON.stringify({
        agent: krikos.get(agent.id),
        allowedActive,
        allowedSuspended,
        allowedRevoked,
        auditChainIntact: krikos.verifyAuditChain(),
        stats: krikos.stats(),
      }),
    );
    return 0;
  }

  out(`krikos ${VERSION} demo: the life of one agent identity`);
  out('');
  out(`issued + activated: ${agent.name} (${agent.id})`);
  out(`  fingerprint ${agent.fingerprint}, credential v${agent.credentialVersion}`);
  out(`  can refund /invoices/2026-06 while active?    ${allowedActive}`);
  out(`  can refund while suspended?                   ${allowedSuspended}`);
  out(
    `  rotated credential to v${rotated.credentialVersion}, new fingerprint ${rotated.fingerprint}`,
  );
  out(`  can refund after revoke?                      ${allowedRevoked}`);
  out('');
  out(`audit hash chain intact: ${krikos.verifyAuditChain()}`);
  const stats = krikos.stats();
  out(`audit events recorded: ${stats.auditEvents}, agents: ${stats.total}`);
  return 0;
}

/**
 * Dispatches one CLI invocation.
 *
 * @param argv - Process argv (full array). Tokens are read from index 2 onward.
 * @returns The intended process exit code.
 */
export async function run(argv: readonly string[]): Promise<number> {
  const command = argv[2] ?? 'help';
  const args = parseArgs(argv.slice(3));
  try {
    switch (command) {
      case 'help':
      case '--help':
      case '-h':
        out(HELP);
        return 0;
      case 'version':
      case '--version':
      case '-v':
        out(VERSION);
        return 0;
      case 'issue':
        return await cmdIssue(args);
      case 'list':
        return await cmdList(args);
      case 'show':
        return await cmdShow(args);
      case 'activate':
        return await runOp(args, (k, id, _r, actor) => k.activate(id, actor));
      case 'suspend':
        return await runOp(args, (k, id, reason, actor) => k.suspend(id, reason ?? '', actor));
      case 'resume':
        return await runOp(args, (k, id, _r, actor) => k.resume(id, actor));
      case 'revoke':
        return await runOp(args, (k, id, reason, actor) => k.revoke(id, reason ?? '', actor));
      case 'rotate':
        return await runOp(args, (k, id, _r, actor) => k.rotate(id, actor));
      case 'archive':
        return await runOp(args, (k, id, _r, actor) => k.archive(id, actor));
      case 'renew':
        return await cmdRenew(args);
      case 'grant':
        return await cmdGrant(args);
      case 'ungrant':
        return await cmdUngrant(args);
      case 'can':
        return await cmdCan(args, false);
      case 'authorize':
        return await cmdCan(args, true);
      case 'sweep':
        return await cmdSweep(args);
      case 'audit':
        return await cmdAudit(args);
      case 'verify':
        return await cmdVerify(args);
      case 'stats':
        return await cmdStats(args);
      case 'demo':
        return await cmdDemo(args);
      case 'inspect':
        return await runInspect(args, openRegistry);
      case 'serve':
        return await runServe(args, openRegistry);
      default:
        err(`unknown command '${command}'. Run 'krikos help' for usage.`);
        return 2;
    }
  } catch (error: unknown) {
    if (error instanceof KrikosError) {
      err(`error (${error.code}): ${error.message}`);
      return 1;
    }
    err(`error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const exitCode = await run(process.argv);
if (exitCode !== 0) process.exitCode = exitCode;
