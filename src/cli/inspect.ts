/**
 * The `krikos inspect` command: a compact registry dashboard, refreshed live with `--watch`.
 *
 * Reads the JSON state file and renders agent counts per lifecycle state plus the most recent
 * agents and audit events. With `--watch` it clears the screen and re-renders on an interval until
 * interrupted, useful while agents are issued and retired from another process.
 *
 * @packageDocumentation
 */

import { KrikosError } from '../errors.js';
import type { AgentStatus, Krikos } from '../types.js';
import { flagPresent, type ParsedArgs, readNumber, readString } from './args.js';

/** Signature of the registry factory the CLI passes in, decoupling inspect from file I/O wiring. */
export type OpenRegistry = (path: string) => Promise<Krikos>;

/** ANSI clear-screen-and-home. */
const CLEAR = '[2J[H';

/** Renders one dashboard frame to a string. */
function renderFrame(krikos: Krikos, recent: number): string {
  const stats = krikos.stats();
  const lines: string[] = [];
  lines.push('krikos inspect');
  lines.push('');
  const counts = (Object.keys(stats.byStatus) as AgentStatus[])
    .map((status) => `${status} ${stats.byStatus[status]}`)
    .join('  ');
  lines.push(`total ${stats.total}  authorizable ${stats.authorizable}  issuers ${stats.issuers}`);
  lines.push(counts);
  lines.push(
    `audit events ${stats.auditEvents}  chain ${krikos.verifyAuditChain() ? 'intact' : 'BROKEN'}`,
  );
  lines.push('');
  lines.push(`most recent ${recent} agent(s):`);
  const agents = krikos.list().slice(-recent);
  if (agents.length === 0) lines.push('  (none)');
  for (const agent of agents) {
    const caps = agent.capabilities.map((capability) => capability.name).join(',') || '(none)';
    lines.push(`  ${agent.id}  ${agent.name}  [${agent.status}]  caps=${caps}`);
  }
  const events = krikos.auditTrail({ limit: recent });
  if (events.length > 0) {
    lines.push('');
    lines.push('recent audit:');
    for (const event of events) {
      lines.push(`  #${event.sequence} ${event.kind} ${event.agentId} by ${event.actor}`);
    }
  }
  return lines.join('\n');
}

/**
 * Runs the inspect command.
 *
 * @param args - Parsed CLI arguments.
 * @param openRegistry - Factory that opens a hydrated registry from a state path.
 * @returns The intended exit code.
 */
export async function runInspect(args: ParsedArgs, openRegistry: OpenRegistry): Promise<number> {
  const path = readString(args, 'state');
  if (path === undefined) throw KrikosError.invalid('inspect requires --state <path>.');
  const recent = readNumber(args, 'recent', 10) ?? 10;

  if (!flagPresent(args, 'watch')) {
    const krikos = await openRegistry(path);
    process.stdout.write(`${renderFrame(krikos, recent)}\n`);
    return 0;
  }

  const everyMs = readNumber(args, 'interval', 1000) ?? 1000;
  return await new Promise<number>((resolve) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = (): void => {
      if (timer) clearInterval(timer);
      resolve(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const tick = async (): Promise<void> => {
      const krikos = await openRegistry(path);
      process.stdout.write(`${CLEAR}${renderFrame(krikos, recent)}\n`);
    };
    void tick();
    timer = setInterval(() => void tick(), Math.max(100, everyMs));
  });
}
