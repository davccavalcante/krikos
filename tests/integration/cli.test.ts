import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = join(ROOT, 'dist', 'cli', 'index.js');

/**
 * Runs the built CLI as a single Node process (never the tsx wrapper, whose SIGINT relay masks
 * real exit codes). Returns stdout, stderr, and the exit code.
 */
async function run(args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const { stdout, stderr } = await execFileAsync('node', [CLI, ...args], { cwd: ROOT });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: err.stdout ?? '', stderr: err.stderr ?? '', code: err.code ?? 1 };
  }
}

describe('krikos CLI', () => {
  let dir: string;
  let state: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'krikos-cli-'));
    state = join(dir, 'fleet.json');
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('prints the version contract', async () => {
    const help = await run(['help']);
    expect(help.stdout.split('\n')[0]).toBe('krikos 1.0.0');
    const version = await run(['version']);
    expect(version.stdout.trim()).toBe('1.0.0');
  });

  it('runs the deterministic demo', async () => {
    const demo = await run(['demo']);
    expect(demo.code).toBe(0);
    expect(demo.stdout).toContain('audit hash chain intact: true');
  });

  it('issues, authorizes, and audits over a state file', async () => {
    const issue = await run([
      'issue',
      '--state',
      state,
      '--name',
      'billing-bot',
      '--issuer',
      'platform-team',
      '--cap',
      'payments:read,refund@/invoices/*',
      '--activate',
      '--json',
    ]);
    expect(issue.code).toBe(0);
    const agent = JSON.parse(issue.stdout) as { id: string; status: string };
    expect(agent.status).toBe('active');

    const allow = await run([
      'can',
      '--state',
      state,
      '--id',
      agent.id,
      '--capability',
      'payments',
      '--action',
      'refund',
      '--resource',
      '/invoices/2026',
    ]);
    expect(allow.stdout.trim()).toBe('allow');
    expect(allow.code).toBe(0);

    const deny = await run([
      'can',
      '--state',
      state,
      '--id',
      agent.id,
      '--capability',
      'payments',
      '--action',
      'refund',
      '--resource',
      '/ledger/2026',
    ]);
    expect(deny.stdout.trim()).toBe('deny');
    expect(deny.code).toBe(3);

    const revoke = await run([
      'revoke',
      '--state',
      state,
      '--id',
      agent.id,
      '--reason',
      'offboarded',
    ]);
    expect(revoke.code).toBe(0);

    const verify = await run(['verify', '--state', state]);
    expect(verify.stdout).toContain('intact');
    expect(verify.code).toBe(0);
  });

  it('rejects an unknown command with exit 2', async () => {
    const result = await run(['frobnicate']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('unknown command');
  });

  it('reports a usage error for a missing state', async () => {
    const result = await run(['list']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('--state');
  });
});
