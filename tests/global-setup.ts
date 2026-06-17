import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * Builds dist/ exactly once before any worker spawns. The CLI and dist-parity suites run the
 * compiled artifact; building here (not in a per-file beforeAll) means two parallel workers can
 * never race two concurrent tsup writes into the same dist directory.
 */
export default async function setup(): Promise<void> {
  await execFileAsync(join(ROOT, 'node_modules', '.bin', 'tsup'), [], { cwd: ROOT });
}
