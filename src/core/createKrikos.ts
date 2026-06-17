/**
 * The Krikos engine: an identity registry with an enforced lifecycle state machine, declarative
 * capability authorization, and a hash-chained audit trail, over a pluggable state backend.
 *
 * Design invariants, all load-bearing:
 * - Deterministic: the engine never reads the wall clock or the global random generator. Time
 *   comes from an injected `clock`, ids from a seeded counter. Two registries with the same seed,
 *   clock, and operations produce byte-identical snapshots.
 * - Immutable records: an agent is never mutated in place. Every transition builds a fresh frozen
 *   record and swaps it in, so a snapshot taken at any instant is a stable view.
 * - Fail-closed authorization: {@link Krikos.can} returns true only for an `active` agent that is
 *   not past its expiry and declares an admitting capability. Expiry is enforced on the read even
 *   before an explicit sweep, regardless of the `autoExpire` option.
 * - Append-only audit: every operation appends one frozen, hash-chained event. The trail is never
 *   rewritten or pruned.
 * - Non-fatal persistence: a save fault never crashes the host or aborts an in-memory operation.
 *
 * @packageDocumentation
 */

import { makeEvent, verifyAuditChain as verifyChain } from '../audit/chain.js';
import { assertValidCapability, capabilitiesAuthorize } from '../capability/match.js';
import { KrikosError } from '../errors.js';
import { computeFingerprint } from '../identity/fingerprint.js';
import { canTransition, isAuthorizableStatus } from '../lifecycle/transitions.js';
import { memoryState } from '../state/memory.js';
import { shortId } from '../stats/hash.js';
import type {
  Agent,
  AgentFilter,
  AgentId,
  AgentInput,
  AgentSignature,
  AgentStatus,
  AuditEvent,
  AuditKind,
  AuditOptions,
  Capability,
  Issuer,
  Krikos,
  KrikosOptions,
  RegistryStats,
  StateSnapshot,
  TelemetryEvent,
  TelemetryListener,
} from '../types.js';

const DEFAULT_SEED = 0x6b72; // "kr"

/** Internal mutable engine state, never exposed; reads return frozen copies or views. */
interface EngineState {
  readonly agents: Map<AgentId, Agent>;
  order: AgentId[];
  audit: AuditEvent[];
  counter: number;
  sequence: number;
  headHash: string;
}

/** Freezes an agent record and its nested capability array deeply enough to be tamper-resistant. */
function freezeAgent(agent: Agent): Agent {
  for (const capability of agent.capabilities) {
    Object.freeze(capability.actions);
    if (capability.resources !== undefined) {
      Object.freeze(capability.resources);
    }
    Object.freeze(capability);
  }
  Object.freeze(agent.capabilities);
  Object.freeze(agent.metadata);
  Object.freeze(agent.issuer);
  if (agent.signature !== undefined) {
    Object.freeze(agent.signature);
  }
  return Object.freeze(agent);
}

/**
 * Creates a Krikos registry.
 *
 * With the default in-memory backend the registry is immediately usable and synchronous. With a
 * persistent backend ({@link import('../state/file.js').fileState} or
 * {@link import('../state/kv.js').kvState}), call {@link Krikos.flush} once before the first read
 * or write to guarantee the prior snapshot has been restored.
 *
 * @param options - See {@link KrikosOptions}.
 * @returns A {@link Krikos} registry.
 */
export function createKrikos(options: KrikosOptions = {}): Krikos {
  const clock = options.clock ?? ((): number => Date.now());
  const seed = options.seed ?? DEFAULT_SEED;
  const salt = String(seed);
  const idPrefix = options.idPrefix ?? 'agt';
  const backend = options.state ?? memoryState();
  const maxAgents = options.maxAgents;
  const defaultTtlMs = options.defaultTtlMs;
  const autoExpire = options.autoExpire ?? true;
  const requireResourceScope = options.requireResourceScope ?? false;

  const state: EngineState = {
    agents: new Map(),
    order: [],
    audit: [],
    counter: 0,
    sequence: 0,
    headHash: '0000000000000000',
  };

  const listeners = new Set<TelemetryListener>();
  if (options.telemetry !== undefined) {
    listeners.add(options.telemetry);
  }

  let restored = false;
  let saveChain: Promise<void> = Promise.resolve();

  const restorePromise: Promise<void> = Promise.resolve(backend.load())
    .then((snapshot) => {
      if (snapshot !== undefined && !restored && state.order.length === 0) {
        hydrate(snapshot);
      }
      restored = true;
    })
    .catch(() => {
      // A load fault must not crash the host; the registry degrades to empty. The fault surfaces
      // again on the next flush, which awaits a real save.
      restored = true;
    });

  function hydrate(snapshot: StateSnapshot): void {
    state.agents.clear();
    state.order = [];
    for (const agent of snapshot.agents) {
      const frozen = freezeAgent({ ...agent });
      state.agents.set(frozen.id, frozen);
      state.order.push(frozen.id);
    }
    state.audit = snapshot.audit.map((event) => Object.freeze({ ...event }));
    state.counter = snapshot.counter;
    state.sequence = snapshot.sequence;
    const last = state.audit[state.audit.length - 1];
    state.headHash = last !== undefined ? last.hash : '0000000000000000';
  }

  function emit(event: TelemetryEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Telemetry is best-effort; a listener fault never reaches a caller.
      }
    }
  }

  function buildSnapshot(): StateSnapshot {
    return Object.freeze({
      version: 1,
      agents: state.order.map((id) => {
        const agent = state.agents.get(id);
        if (agent === undefined) {
          throw new KrikosError('internal: order references a missing agent.', 'ERR_INTERNAL');
        }
        return agent;
      }),
      audit: [...state.audit],
      counter: state.counter,
      sequence: state.sequence,
    }) as StateSnapshot;
  }

  function scheduleSave(): void {
    const snapshot = buildSnapshot();
    saveChain = saveChain
      .then(() => Promise.resolve(backend.save(snapshot)).then(() => undefined))
      .catch(() => {
        // Non-fatal: a transient save fault never crashes the host. flush() re-attempts and can
        // surface the error to a caller that wants durability confirmation.
      });
  }

  function record(
    kind: AuditKind,
    agentId: AgentId,
    actor: string,
    detail: string,
    at: number,
  ): void {
    state.sequence += 1;
    const event = makeEvent(
      { sequence: state.sequence, at, kind, agentId, actor, detail },
      state.headHash,
    );
    state.audit.push(event);
    state.headHash = event.hash;
    emit({
      kind,
      agentId,
      at,
      detail: { actor, info: detail },
    });
  }

  function nextId(): AgentId {
    state.counter += 1;
    return `${idPrefix}_${shortId(state.counter, salt)}` as AgentId;
  }

  /** The status an agent presents on a read, applying auto-expiry without mutating the record. */
  function viewStatus(agent: Agent, now: number): AgentStatus {
    if (
      autoExpire &&
      agent.expiresAt !== null &&
      agent.expiresAt <= now &&
      (agent.status === 'provisioned' || agent.status === 'active' || agent.status === 'suspended')
    ) {
      return 'expired';
    }
    return agent.status;
  }

  /** Returns a read view of an agent, reflecting auto-expiry. */
  function viewAgent(agent: Agent, now: number): Agent {
    const status = viewStatus(agent, now);
    return status === agent.status ? agent : freezeAgent({ ...agent, status });
  }

  function mustGet(id: string): Agent {
    const agent = state.agents.get(id as AgentId);
    if (agent === undefined) {
      throw KrikosError.notFound(`no agent with id '${id}'.`);
    }
    return agent;
  }

  function replace(agent: Agent): Agent {
    const frozen = freezeAgent(agent);
    state.agents.set(frozen.id, frozen);
    scheduleSave();
    return frozen;
  }

  function issue(input: AgentInput): Agent {
    if (typeof input.name !== 'string' || input.name.length === 0) {
      throw KrikosError.invalid('issue requires a non-empty name.');
    }
    if (
      input.issuer === undefined ||
      typeof input.issuer.id !== 'string' ||
      input.issuer.id.length === 0
    ) {
      throw KrikosError.invalid('issue requires an issuer with a non-empty id.');
    }
    const capabilities = input.capabilities ?? [];
    for (const capability of capabilities) {
      assertValidCapability(capability);
    }
    if (
      input.expiresAt !== undefined &&
      input.expiresAt !== null &&
      !Number.isFinite(input.expiresAt)
    ) {
      throw KrikosError.invalid('expiresAt must be a finite epoch-ms number or null.');
    }
    if (maxAgents !== undefined && state.agents.size >= maxAgents) {
      throw KrikosError.limit(`registry is at its maxAgents limit of ${maxAgents}.`);
    }

    const now = clock();
    let id: AgentId;
    if (input.id !== undefined) {
      if (input.id.length === 0) {
        throw KrikosError.invalid('an explicit id must be non-empty.');
      }
      if (state.agents.has(input.id as AgentId)) {
        throw KrikosError.conflict(`an agent with id '${input.id}' already exists.`);
      }
      id = input.id as AgentId;
    } else {
      id = nextId();
    }

    const issuer: Issuer =
      input.issuer.name !== undefined
        ? { id: input.issuer.id, name: input.issuer.name }
        : { id: input.issuer.id };
    const expiresAt =
      input.expiresAt !== undefined
        ? input.expiresAt
        : defaultTtlMs !== undefined
          ? now + defaultTtlMs
          : null;
    const fingerprint = computeFingerprint(input.name, issuer, capabilities, 1);
    const activate = input.activate === true;

    const agent: Agent = {
      id,
      name: input.name,
      status: activate ? 'active' : 'provisioned',
      capabilities: capabilities.map((capability) => ({ ...capability })),
      issuer,
      ...(input.framework !== undefined ? { framework: input.framework } : {}),
      fingerprint,
      credentialVersion: 1,
      metadata: { ...(input.metadata ?? {}) },
      issuedAt: now,
      activatedAt: activate ? now : null,
      expiresAt,
      revokedAt: null,
      archivedAt: null,
      updatedAt: now,
    };

    const frozen = freezeAgent(agent);
    state.agents.set(id, frozen);
    state.order.push(id);
    record('agent.issued', id, input.issuer.id, `name=${input.name}`, now);
    if (activate) {
      record('agent.activated', id, input.issuer.id, 'issued active', now);
    }
    scheduleSave();
    return frozen;
  }

  function transition(
    id: string,
    to: AgentStatus,
    kind: AuditKind,
    actor: string,
    detail: string,
    patch: (agent: Agent, now: number) => Agent,
  ): Agent {
    const agent = mustGet(id);
    if (!canTransition(agent.status, to)) {
      throw KrikosError.transition(`agent '${id}' cannot move from '${agent.status}' to '${to}'.`);
    }
    const now = clock();
    const next = replace(patch(agent, now));
    record(kind, agent.id, actor, detail, now);
    return next;
  }

  function activate(id: string, actor = 'system'): Agent {
    const agent = mustGet(id);
    if (agent.status !== 'provisioned') {
      throw KrikosError.transition(
        `activate expects a provisioned agent; '${id}' is '${agent.status}'. Use resume for a suspended agent.`,
      );
    }
    return transition(id, 'active', 'agent.activated', actor, 'activated', (current, now) => ({
      ...current,
      status: 'active',
      activatedAt: current.activatedAt ?? now,
      updatedAt: now,
    }));
  }

  function suspend(id: string, reason = '', actor = 'system'): Agent {
    return transition(
      id,
      'suspended',
      'agent.suspended',
      actor,
      reason || 'suspended',
      (current, now) => ({
        ...current,
        status: 'suspended',
        updatedAt: now,
      }),
    );
  }

  function resume(id: string, actor = 'system'): Agent {
    const agent = mustGet(id);
    if (agent.status !== 'suspended') {
      throw KrikosError.transition(
        `resume expects a suspended agent; '${id}' is '${agent.status}'.`,
      );
    }
    return transition(id, 'active', 'agent.resumed', actor, 'resumed', (current, now) => ({
      ...current,
      status: 'active',
      updatedAt: now,
    }));
  }

  function revoke(id: string, reason = '', actor = 'system'): Agent {
    return transition(
      id,
      'revoked',
      'agent.revoked',
      actor,
      reason || 'revoked',
      (current, now) => ({
        ...current,
        status: 'revoked',
        revokedAt: now,
        updatedAt: now,
      }),
    );
  }

  function archive(id: string, actor = 'system'): Agent {
    return transition(id, 'archived', 'agent.archived', actor, 'archived', (current, now) => ({
      ...current,
      status: 'archived',
      archivedAt: now,
      updatedAt: now,
    }));
  }

  function rotate(id: string, actor = 'system'): Agent {
    const agent = mustGet(id);
    if (
      agent.status !== 'provisioned' &&
      agent.status !== 'active' &&
      agent.status !== 'suspended'
    ) {
      throw KrikosError.transition(
        `rotate is only allowed for a usable agent (provisioned, active, suspended); '${id}' is '${agent.status}'.`,
      );
    }
    const now = clock();
    const credentialVersion = agent.credentialVersion + 1;
    const fingerprint = computeFingerprint(
      agent.name,
      agent.issuer,
      agent.capabilities,
      credentialVersion,
    );
    const { signature: _dropped, ...rest } = agent;
    void _dropped;
    const next = replace({ ...rest, credentialVersion, fingerprint, updatedAt: now });
    record('agent.rotated', agent.id, actor, `credentialVersion=${credentialVersion}`, now);
    return next;
  }

  function renew(id: string, expiresAt: number | null, actor = 'system'): Agent {
    if (expiresAt !== null && !Number.isFinite(expiresAt)) {
      throw KrikosError.invalid('renew expiresAt must be a finite epoch-ms number or null.');
    }
    const agent = mustGet(id);
    if (agent.status === 'revoked' || agent.status === 'archived') {
      throw KrikosError.transition(`renew is not allowed for a '${agent.status}' agent.`);
    }
    const now = clock();
    const reactivate = agent.status === 'expired';
    const next = replace({
      ...agent,
      status: reactivate ? 'active' : agent.status,
      activatedAt: reactivate ? (agent.activatedAt ?? now) : agent.activatedAt,
      expiresAt,
      updatedAt: now,
    });
    record(
      'agent.renewed',
      agent.id,
      actor,
      expiresAt === null ? 'expiresAt=never' : `expiresAt=${expiresAt}`,
      now,
    );
    return next;
  }

  function grant(id: string, capability: Capability, actor = 'system'): Agent {
    assertValidCapability(capability);
    const agent = mustGet(id);
    if (agent.status === 'revoked' || agent.status === 'archived') {
      throw KrikosError.transition(`grant is not allowed for a '${agent.status}' agent.`);
    }
    const now = clock();
    const capabilities = [
      ...agent.capabilities.filter((existing) => existing.name !== capability.name),
      { ...capability },
    ];
    const fingerprint = computeFingerprint(
      agent.name,
      agent.issuer,
      capabilities,
      agent.credentialVersion,
    );
    const { signature: _dropped, ...rest } = agent;
    void _dropped;
    const next = replace({ ...rest, capabilities, fingerprint, updatedAt: now });
    record('capability.granted', agent.id, actor, capability.name, now);
    return next;
  }

  function ungrant(id: string, capabilityName: string, actor = 'system'): Agent {
    const agent = mustGet(id);
    if (agent.status === 'revoked' || agent.status === 'archived') {
      throw KrikosError.transition(`ungrant is not allowed for a '${agent.status}' agent.`);
    }
    const now = clock();
    const capabilities = agent.capabilities.filter((existing) => existing.name !== capabilityName);
    const fingerprint = computeFingerprint(
      agent.name,
      agent.issuer,
      capabilities,
      agent.credentialVersion,
    );
    const { signature: _dropped, ...rest } = agent;
    void _dropped;
    const next = replace({ ...rest, capabilities, fingerprint, updatedAt: now });
    record('capability.revoked', agent.id, actor, capabilityName, now);
    return next;
  }

  function attachSignature(id: string, signature: AgentSignature, actor = 'system'): Agent {
    const agent = mustGet(id);
    if (agent.status === 'archived') {
      throw KrikosError.transition('cannot attach a signature to an archived agent.');
    }
    if (signature.algorithm !== 'ed25519') {
      throw KrikosError.invalid(`unsupported signature algorithm '${signature.algorithm}'.`);
    }
    if (signature.signedFingerprint !== agent.fingerprint) {
      throw KrikosError.invalid(
        'signature does not attest to the current fingerprint; re-sign after the last change.',
      );
    }
    if (signature.signedCredentialVersion !== agent.credentialVersion) {
      throw KrikosError.invalid(
        'signature does not attest to the current credential version; re-sign after rotation.',
      );
    }
    const now = clock();
    const next = replace({ ...agent, signature: { ...signature }, updatedAt: now });
    record('agent.signed', agent.id, actor, signature.publicKey, now);
    return next;
  }

  function can(id: string, capability: string, action: string, resource?: string): boolean {
    const agent = state.agents.get(id as AgentId);
    if (agent === undefined) {
      return false;
    }
    if (!isAuthorizableStatus(agent.status)) {
      return false;
    }
    const now = clock();
    if (agent.expiresAt !== null && agent.expiresAt <= now) {
      return false;
    }
    return capabilitiesAuthorize(
      agent.capabilities,
      capability,
      action,
      resource,
      requireResourceScope,
    );
  }

  function authorize(
    id: string,
    capability: string,
    action: string,
    resource?: string,
    actor = 'system',
  ): boolean {
    const allowed = can(id, capability, action, resource);
    const agent = state.agents.get(id as AgentId);
    if (agent === undefined) {
      // Record the denial against a placeholder so audit shows the attempt on an unknown id.
      record(
        'access.denied',
        id as AgentId,
        actor,
        `${capability}:${action}${resource !== undefined ? `@${resource}` : ''} (unknown agent)`,
        clock(),
      );
      return false;
    }
    const detail = `${capability}:${action}${resource !== undefined ? `@${resource}` : ''}`;
    record(allowed ? 'access.allowed' : 'access.denied', agent.id, actor, detail, clock());
    return allowed;
  }

  function sweepExpired(now = clock()): readonly Agent[] {
    const swept: Agent[] = [];
    for (const id of state.order) {
      const agent = state.agents.get(id);
      if (agent === undefined) {
        continue;
      }
      if (
        agent.expiresAt !== null &&
        agent.expiresAt <= now &&
        (agent.status === 'provisioned' ||
          agent.status === 'active' ||
          agent.status === 'suspended')
      ) {
        const next = replace({ ...agent, status: 'expired', updatedAt: now });
        record('agent.expired', agent.id, 'system', `expiresAt=${agent.expiresAt}`, now);
        swept.push(next);
      }
    }
    if (swept.length > 0) {
      emit({ kind: 'registry.swept', at: now, detail: { count: swept.length } });
    }
    return swept;
  }

  function get(id: string): Agent | undefined {
    const agent = state.agents.get(id as AgentId);
    if (agent === undefined) {
      return undefined;
    }
    return viewAgent(agent, clock());
  }

  function list(filter: AgentFilter = {}): readonly Agent[] {
    const now = clock();
    const statuses =
      filter.status === undefined
        ? undefined
        : new Set<AgentStatus>(Array.isArray(filter.status) ? filter.status : [filter.status]);
    const result: Agent[] = [];
    for (const id of state.order) {
      const stored = state.agents.get(id);
      if (stored === undefined) {
        continue;
      }
      const agent = viewAgent(stored, now);
      if (statuses !== undefined && !statuses.has(agent.status)) {
        continue;
      }
      if (filter.issuer !== undefined && agent.issuer.id !== filter.issuer) {
        continue;
      }
      if (filter.framework !== undefined && agent.framework !== filter.framework) {
        continue;
      }
      if (
        filter.capability !== undefined &&
        !agent.capabilities.some((capability) => capability.name === filter.capability)
      ) {
        continue;
      }
      if (
        filter.expiringBefore !== undefined &&
        (agent.expiresAt === null || agent.expiresAt > filter.expiringBefore)
      ) {
        continue;
      }
      result.push(agent);
    }
    return result;
  }

  function auditTrail(opts: AuditOptions = {}): readonly AuditEvent[] {
    let events: readonly AuditEvent[] = state.audit;
    if (opts.agentId !== undefined) {
      events = events.filter((event) => event.agentId === opts.agentId);
    }
    if (opts.kind !== undefined) {
      events = events.filter((event) => event.kind === opts.kind);
    }
    if (opts.limit !== undefined && Number.isFinite(opts.limit) && opts.limit >= 0) {
      events = events.slice(Math.max(0, events.length - opts.limit));
    }
    return [...events];
  }

  function verifyAuditChain(): boolean {
    return verifyChain(state.audit);
  }

  function stats(): RegistryStats {
    const now = clock();
    const byStatus: Record<AgentStatus, number> = {
      provisioned: 0,
      active: 0,
      suspended: 0,
      revoked: 0,
      expired: 0,
      archived: 0,
    };
    const issuers = new Set<string>();
    let authorizable = 0;
    for (const id of state.order) {
      const stored = state.agents.get(id);
      if (stored === undefined) {
        continue;
      }
      const status = viewStatus(stored, now);
      byStatus[status] += 1;
      issuers.add(stored.issuer.id);
      if (
        isAuthorizableStatus(stored.status) &&
        (stored.expiresAt === null || stored.expiresAt > now)
      ) {
        authorizable += 1;
      }
    }
    return {
      total: state.order.length,
      byStatus,
      authorizable,
      issuers: issuers.size,
      auditEvents: state.audit.length,
    };
  }

  function prune(beforeArchivedAt: number): number {
    const keep: AgentId[] = [];
    let pruned = 0;
    for (const id of state.order) {
      const agent = state.agents.get(id);
      if (
        agent !== undefined &&
        agent.status === 'archived' &&
        agent.archivedAt !== null &&
        agent.archivedAt <= beforeArchivedAt
      ) {
        state.agents.delete(id);
        pruned += 1;
      } else {
        keep.push(id);
      }
    }
    state.order = keep;
    if (pruned > 0) {
      emit({ kind: 'registry.pruned', at: clock(), detail: { count: pruned } });
      scheduleSave();
    }
    return pruned;
  }

  async function flush(): Promise<void> {
    await restorePromise;
    await saveChain;
    await backend.save(buildSnapshot());
  }

  function snapshot(): StateSnapshot {
    return buildSnapshot();
  }

  function on(listener: TelemetryListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    issue,
    get,
    list,
    activate,
    suspend,
    resume,
    revoke,
    rotate,
    renew,
    archive,
    grant,
    ungrant,
    can,
    authorize,
    attachSignature,
    sweepExpired,
    auditTrail,
    verifyAuditChain,
    stats,
    prune,
    flush,
    snapshot,
    on,
  };
}
