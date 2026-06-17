/**
 * `krikos serve`: a hardened local HTTP bridge around one Krikos registry, the family posture for
 * sidecar processes.
 *
 * The bridge exposes the registry's READ surface as JSON so non-JavaScript hosts can list agents,
 * read the audit trail, and run pure authorization checks. It is intentionally read-only: every
 * lifecycle mutation belongs in the owning process, never on an open port, so a reachable bridge
 * can never alter an agent's identity or lifecycle. The one POST endpoint, `/can`, is the pure,
 * side-effect-free authorization check; it records nothing.
 *
 * Endpoints:
 * - `GET /healthz` (no bearer required): `{ok:true}`, host-checked like every route.
 * - `GET /stats`, `GET /agents` (with optional `?status=`, `?issuer=`, `?framework=`,
 *   `?capability=`), `GET /agent?id=`, `GET /audit?limit=n`, `GET /verify`.
 * - `POST /can` body `{id, capability, action, resource?}` returns `{allowed}`.
 *
 * Security posture (identical to the rest of the family):
 * - Bearer auth on everything but `/healthz` when `--token` is set, compared in constant time
 *   via `timingSafeEqual` over sha256 digests so neither length nor prefix leaks.
 * - Refuses to bind a non-loopback host without `--token`; `--insecure-no-token` overrides with a
 *   loud warning.
 * - Tokenless instances validate the Host header: a non-loopback hostname is answered 403,
 *   closing the DNS-rebinding vector. With `--token` the bearer is the gate.
 * - POST bodies must be `application/json` (415) and at most 1 MB (413).
 * - CORS preflight is answered only when `--token` AND `--cors-origin` are both set.
 *
 * @packageDocumentation
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { createKrikos } from '../core/createKrikos.js';
import type { AgentFilter, AgentStatus, Krikos } from '../types.js';
import { flagPresent, type ParsedArgs, readBoolean, readNumber, readString } from './args.js';
import type { OpenRegistry } from './inspect.js';

/** Default TCP port, fixed for the family so sidecar configs stay copy-pasteable. */
const DEFAULT_PORT = 4385;

/** Default bind host, loopback only, never the open network by default. */
const DEFAULT_HOST = '127.0.0.1';

/** POST body cap in bytes. */
const MAX_BODY_BYTES = 1_048_576;

/** Milliseconds between periodic state flushes when `--state` is set. */
const FLUSH_INTERVAL_MS = 30_000;

/** Hosts that resolve to the local machine only. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

/** The POST endpoints the bridge serves. */
const POST_PATHS: ReadonlySet<string> = new Set(['/can']);

/** Everything one request handler invocation needs. */
interface ServeContext {
  readonly registry: Krikos;
  readonly token?: string;
  readonly corsOrigin?: string;
}

/** Human-readable rendering of an unknown thrown value. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** True for any non-null object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** SHA-256 digest of a string. */
function sha256(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}

/** Extracts the lowercased hostname from a Host header value. */
function hostHeaderName(header: string): string {
  const value = header.trim().toLowerCase();
  if (value.startsWith('[')) {
    const closing = value.indexOf(']');
    return closing === -1 ? value : value.slice(1, closing);
  }
  const colon = value.indexOf(':');
  return colon === -1 ? value : value.slice(0, colon);
}

/** True when the request's Host header names the local machine. A missing header fails closed. */
function isLoopbackHostHeader(header: string | undefined): boolean {
  return header !== undefined && LOOPBACK_HOSTS.has(hostHeaderName(header));
}

/** Constant-time bearer check. */
function bearerMatches(header: string | undefined, token: string): boolean {
  if (header === undefined || !header.startsWith('Bearer ')) return false;
  return timingSafeEqual(sha256(header.slice('Bearer '.length)), sha256(token));
}

/** Writes one JSON response, attaching the CORS origin header when configured. */
function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  corsOrigin: string | undefined,
): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...(corsOrigin !== undefined ? { 'access-control-allow-origin': corsOrigin } : {}),
  });
  res.end(JSON.stringify(body));
}

/** Reads the request body up to {@link MAX_BODY_BYTES}. */
function readBody(req: IncomingMessage): Promise<Buffer | 'too-large'> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(tooLarge ? 'too-large' : Buffer.concat(chunks)));
    req.on('error', (error) => reject(error));
  });
}

/** Builds an agent filter from query parameters. */
function filterFromQuery(url: URL): AgentFilter {
  const status = url.searchParams.get('status');
  const issuer = url.searchParams.get('issuer');
  const framework = url.searchParams.get('framework');
  const capability = url.searchParams.get('capability');
  return {
    ...(status !== null ? { status: status as AgentStatus } : {}),
    ...(issuer !== null ? { issuer } : {}),
    ...(framework !== null ? { framework } : {}),
    ...(capability !== null ? { capability } : {}),
  };
}

/** Routes one authenticated, parsed POST body to the registry's pure read surface. */
function handlePost(path: string, parsed: unknown, res: ServerResponse, ctx: ServeContext): void {
  const body = isRecord(parsed) ? parsed : {};
  if (path === '/can') {
    if (
      typeof body.id !== 'string' ||
      typeof body.capability !== 'string' ||
      typeof body.action !== 'string'
    ) {
      sendJson(
        res,
        400,
        { error: 'body must carry id, capability, and action strings' },
        ctx.corsOrigin,
      );
      return;
    }
    const resource = typeof body.resource === 'string' ? body.resource : undefined;
    const allowed = ctx.registry.can(body.id, body.capability, body.action, resource);
    sendJson(res, 200, { allowed }, ctx.corsOrigin);
    return;
  }
  sendJson(res, 404, { error: 'not found' }, ctx.corsOrigin);
}

/** Full request pipeline. */
async function handle(req: IncomingMessage, res: ServerResponse, ctx: ServeContext): Promise<void> {
  const method = req.method ?? 'GET';
  const path = (req.url ?? '/').split('?')[0] ?? '/';

  if (ctx.token === undefined && !isLoopbackHostHeader(req.headers.host)) {
    req.resume();
    sendJson(res, 403, { error: 'forbidden host' }, ctx.corsOrigin);
    return;
  }

  if (method === 'GET' && path === '/healthz') {
    sendJson(res, 200, { ok: true }, ctx.corsOrigin);
    return;
  }

  if (method === 'OPTIONS') {
    if (ctx.corsOrigin !== undefined) {
      res.writeHead(204, {
        'access-control-allow-origin': ctx.corsOrigin,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-max-age': '600',
      });
      res.end();
      return;
    }
    sendJson(res, 404, { error: 'not found' }, undefined);
    return;
  }

  if (ctx.token !== undefined && !bearerMatches(req.headers.authorization, ctx.token)) {
    req.resume();
    sendJson(res, 401, { error: 'unauthorized' }, ctx.corsOrigin);
    return;
  }

  if (method === 'GET') {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (path === '/stats') return sendJson(res, 200, ctx.registry.stats(), ctx.corsOrigin);
    if (path === '/agents') {
      return sendJson(res, 200, ctx.registry.list(filterFromQuery(url)), ctx.corsOrigin);
    }
    if (path === '/agent') {
      const id = url.searchParams.get('id');
      if (id === null) return sendJson(res, 400, { error: 'agent requires ?id=' }, ctx.corsOrigin);
      const agent = ctx.registry.get(id);
      if (agent === undefined) return sendJson(res, 404, { error: 'not found' }, ctx.corsOrigin);
      return sendJson(res, 200, agent, ctx.corsOrigin);
    }
    if (path === '/verify') {
      return sendJson(res, 200, { intact: ctx.registry.verifyAuditChain() }, ctx.corsOrigin);
    }
    if (path === '/audit') {
      const limitRaw = url.searchParams.get('limit');
      const limit = limitRaw !== null ? Number(limitRaw) : undefined;
      const options = limit !== undefined && Number.isFinite(limit) ? { limit } : {};
      return sendJson(res, 200, ctx.registry.auditTrail(options), ctx.corsOrigin);
    }
    return sendJson(res, 404, { error: 'not found' }, ctx.corsOrigin);
  }

  if (method !== 'POST' || !POST_PATHS.has(path)) {
    req.resume();
    sendJson(res, 404, { error: 'not found' }, ctx.corsOrigin);
    return;
  }

  const contentType = req.headers['content-type'];
  if (contentType === undefined || !contentType.toLowerCase().startsWith('application/json')) {
    req.resume();
    sendJson(res, 415, { error: 'content-type must be application/json' }, ctx.corsOrigin);
    return;
  }

  const body = await readBody(req);
  if (body === 'too-large') {
    sendJson(
      res,
      413,
      { error: `request body exceeds the ${MAX_BODY_BYTES}-byte cap` },
      ctx.corsOrigin,
    );
    return;
  }

  let parsed: unknown;
  try {
    parsed = body.length === 0 ? {} : (JSON.parse(body.toString('utf8')) as unknown);
  } catch {
    sendJson(res, 400, { error: 'request body is not valid JSON' }, ctx.corsOrigin);
    return;
  }

  handlePost(path, parsed, res, ctx);
}

/**
 * Runs the serve command.
 *
 * @param args - Parsed CLI arguments.
 * @param openRegistry - Factory that opens a hydrated registry from a state path.
 * @returns Process exit code: 0 once listening, 1 on refused startup, 2 on usage errors.
 */
export async function runServe(args: ParsedArgs, openRegistry: OpenRegistry): Promise<number> {
  const port = readNumber(args, 'port', DEFAULT_PORT);
  if (port === undefined || !Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write('krikos serve: --port must be an integer between 0 and 65535.\n');
    return 2;
  }
  const host = readString(args, 'host') ?? DEFAULT_HOST;
  const token = readString(args, 'token');
  if (flagPresent(args, 'token') && (token === undefined || token === '')) {
    process.stderr.write('krikos serve: --token requires a non-empty secret value.\n');
    return 2;
  }
  const statePath = readString(args, 'state');
  const insecure = readBoolean(args, 'insecure-no-token');
  const corsOriginFlag = readString(args, 'cors-origin');

  if (token === undefined && !LOOPBACK_HOSTS.has(host)) {
    if (!insecure) {
      process.stderr.write(
        `krikos serve: refusing to bind non-loopback host '${host}' without --token. ` +
          'Pass --token <secret>, or accept unauthenticated network access explicitly with ' +
          '--insecure-no-token.\n',
      );
      return 1;
    }
    process.stderr.write(
      `krikos serve: WARNING: binding non-loopback host '${host}' WITHOUT authentication ` +
        '(--insecure-no-token). Anyone who can reach this port can read the registry.\n',
    );
  }
  const corsOrigin =
    token !== undefined && corsOriginFlag !== undefined && corsOriginFlag !== ''
      ? corsOriginFlag
      : undefined;

  let registry: Krikos;
  try {
    registry = statePath !== undefined ? await openRegistry(statePath) : createKrikos();
  } catch (error: unknown) {
    process.stderr.write(
      `krikos serve: cannot initialize state at '${statePath}': ${describe(error)}\n`,
    );
    return 1;
  }

  const ctx: ServeContext = {
    registry,
    ...(token !== undefined ? { token } : {}),
    ...(corsOrigin !== undefined ? { corsOrigin } : {}),
  };

  const server = createServer((req, res) => {
    void handle(req, res, ctx).catch((error: unknown) => {
      process.stderr.write(`krikos serve: request failed: ${describe(error)}\n`);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' }, ctx.corsOrigin);
      else res.destroy();
    });
  });

  let flushTimer: NodeJS.Timeout | undefined;
  if (statePath !== undefined) {
    flushTimer = setInterval(() => {
      void registry.flush().catch((error: unknown) => {
        process.stderr.write(`krikos serve: periodic state flush failed: ${describe(error)}\n`);
      });
    }, FLUSH_INTERVAL_MS);
    flushTimer.unref();
  }

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (flushTimer !== undefined) clearInterval(flushTimer);
    server.closeIdleConnections();
    server.close();
    void registry
      .flush()
      .catch((error: unknown) => {
        process.stderr.write(`krikos serve: state flush on shutdown failed: ${describe(error)}\n`);
      })
      .finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  return await new Promise<number>((resolve) => {
    server.once('error', (error: unknown) => {
      process.stderr.write(`krikos serve: ${describe(error)}\n`);
      resolve(1);
    });
    server.listen(port, host, () => {
      process.stdout.write(`krikos serve listening on http://${host}:${port}\n`);
      resolve(0);
    });
  });
}
