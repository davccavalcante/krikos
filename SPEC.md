# @takk/krikos - Technical Specification

**Version:** 1.0.0
**Status:** Stable
**License:** Apache-2.0

This document is the binding contract between `@takk/krikos` and its consumers. Behavior described here is covered by SemVer: breaking changes require a major version bump and a deprecation cycle (see [SEMVER POLICY](#52-semver-policy)).

---

## 1. Purpose

`krikos` is a universal, zero-runtime-dependency library and CLI that provides identity and access management for fleets of Massive Intelligence (IM) agents and non-human entities (NHE):

- **Issuing** an identity for every agent, with a deterministic fingerprint and an optional cryptographic Ed25519 identity.
- **Declaring** the capabilities an agent may exercise, and **authorizing** requests against them, fail-closed.
- **Governing** each identity through an enforced lifecycle (provisioned, active, suspended, revoked, expired, archived).
- **Rotating** credentials, **expiring** identities, and **revoking** them granularly.
- **Recording** every operation in an append-only, hash-chained audit trail.

It is library-shaped, not service-shaped. There is no central server, no SaaS dependency, no SDK lock-in. The product never authenticates a human, never stores a password, and never calls a provider API on its own.

---

## 2. Public surface

### 2.1 Entry points

The package ships eight subpath exports, each with separate `import` (ESM) and `require` (CJS) conditions and matching `.d.ts` / `.d.cts` files:

| Subpath | Default | Use |
|---|---|---|
| `.` | `./dist/index.{js,cjs}` | Core: `createKrikos`, errors, capability and lifecycle helpers, state backends, types |
| `./a2a` | `./dist/a2a/index.{js,cjs}` | Ed25519 signing, Signed Agent Card export and verification |
| `./vercel` | `./dist/vercel/index.{js,cjs}` | Vercel AI SDK tool-call authorization |
| `./mcp` | `./dist/mcp/index.{js,cjs}` | Model Context Protocol identity validation |
| `./integrations` | `./dist/integrations/index.{js,cjs}` | Framework registration and sibling bridges |
| `./store` | `./dist/store/index.{js,cjs}` | Write-through registry adapters |
| `./web` | `./dist/web/index.{js,cjs}` | Browser surface (Web Crypto signer, no file backend) |
| `./edge` | `./dist/edge/index.{js,cjs}` | Stateless edge identity verifier |
| `./package.json` | `./package.json` | Manifest access for tooling |

A `krikos` binary is exposed via `package.json#bin -> ./dist/cli/index.js`.

### 2.2 Core API

#### `createKrikos(options?: KrikosOptions): Krikos`

Returns a registry. With the default in-memory backend it is immediately usable and synchronous; with a persistent backend, call `flush()` once before the first read or write to guarantee the prior snapshot has been restored.

The `Krikos` interface (see [src/types.ts](./src/types.ts)) covers: `issue`, `get`, `list`, the lifecycle operations (`activate`, `suspend`, `resume`, `revoke`, `rotate`, `renew`, `archive`), capability operations (`grant`, `ungrant`), authorization (`can`, `authorize`), `attachSignature`, `sweepExpired`, audit (`auditTrail`, `verifyAuditChain`), `stats`, `prune`, `flush`, `snapshot`, and `on`.

#### `KrikosOptions`

```ts
interface KrikosOptions {
  seed?: number;            // deterministic id generator seed
  clock?: () => number;     // injected transaction clock (epoch ms)
  state?: StateBackend;     // persistence; default in-memory
  idPrefix?: string;        // generated id prefix, default 'agt'
  maxAgents?: number;       // hard cap; issuing past it throws ERR_LIMIT_REACHED
  defaultTtlMs?: number;    // default expiry window for issued agents
  autoExpire?: boolean;     // reflect expiry on reads, default true
  requireResourceScope?: boolean; // least-privilege: deny resource-bearing requests against
                                  // unscoped capabilities, default false
  telemetry?: TelemetryListener;
}
```

#### Authorization contract

`can(id, capability, action, resource?)` returns true only when the agent exists, is `active`, is not past its `expiresAt`, and declares a capability whose name matches, whose actions include `action`, and whose resource scope admits `resource`. `authorize(...)` is the same decision, additionally recorded in the audit trail as `access.allowed` or `access.denied`. Expiry is enforced on the read regardless of the `autoExpire` option, so authorization is always fail-closed.

### 2.3 Error model

`krikos` throws exactly one class, `KrikosError`, with a stable machine-readable `code`:

| Code | Meaning |
|---|---|
| `ERR_INVALID_INPUT` | Caller-side contract violation (missing name, malformed capability, non-finite expiry) |
| `ERR_NOT_FOUND` | An operation referenced an agent id the registry does not hold |
| `ERR_INVALID_TRANSITION` | A lifecycle move not permitted from the current state |
| `ERR_CONFLICT` | An explicit id collides with an existing agent |
| `ERR_LIMIT_REACHED` | `maxAgents` would be exceeded |
| `ERR_FORBIDDEN` | A guarded tool or request was denied (Vercel and MCP surfaces) |
| `ERR_STATE_LOAD` / `ERR_STATE_VERSION` | A snapshot could not be parsed, or its version is unsupported |

The code space is minor-extensible; consumers must branch on `code`, never on `message`, and tolerate unknown codes.

### 2.4 Telemetry events

Every audit kind is also emitted to registered listeners, plus `registry.swept` and `registry.pruned`. The event carries `kind`, optional `agentId`, `at` (epoch ms), and an optional structured `detail`. A handler that throws is caught and ignored; misbehaving subscribers cannot crash the registry.

---

## 3. Architecture

```
+-----------------------------------------+
| Caller code                             |
| const krikos = createKrikos({...})      |
| krikos.authorize(id, cap, action, res)  |
+-------------------+---------------------+
                    |
                    v
+-----------------------------------------+
| Registry engine (deterministic)         |
| - Agent records (immutable, frozen)     |
| - Lifecycle state machine (transitions) |
| - Capability matcher (fail-closed)      |
| - Fingerprint (FNV-1a, deterministic)   |
| - Audit trail (hash-chained, frozen)    |
| - Telemetry (best-effort listeners)     |
| - StateBackend (snapshot persistence)   |
+-------------------+---------------------+
        |                       |
        v                       v
+----------------+    +-------------------------+
| Signer (a2a)   |    | Surfaces                |
| Ed25519        |    | vercel | mcp | edge     |
| node | web     |    | store  | integrations   |
+----------------+    +-------------------------+
```

### 3.1 Lifecycle state machine

States: `provisioned`, `active`, `suspended`, `revoked`, `expired`, `archived`. The legal transitions are a single adjacency table; any move outside it throws `ERR_INVALID_TRANSITION`. Only `active` authorizes. `revoked` and `archived` are terminal (archived absolutely; revoked may only be archived). Expiry transitions a live state to `expired`; renewal can bring `expired` back to `active`.

### 3.2 Capability authorization

A capability is `{ name, actions[], resources? }`. A request is admitted when a declared capability matches the name, includes the action, and (when a resource is requested and the capability is scoped) a resource pattern admits it. Patterns: `*` (any), trailing `*` (prefix), otherwise exact. No regex.

### 3.3 Cryptographic identity

Each agent has a deterministic fingerprint over its identity-defining fields (name, issuer, canonical capabilities, credential version). The optional Ed25519 layer signs the canonical passport; the signature attests to the fingerprint and credential version and is cleared on rotation or capability change. Node uses `node:crypto`, browsers and edge runtimes use Web Crypto; keys are raw base64url so a card signs and verifies identically across runtimes.

Verification requires a trust anchor. `verifyAgent` and `verifyAgentCard` take the pinned issuer public key(s) and return true only when the signature is internally consistent AND signed by a trusted key, so a card signed by any other key (the impersonation case) is rejected. `verifyAgentConsistency` and `verifyCardConsistency` check internal consistency only and are explicitly NOT trust checks; without a pinned key there is no verifiable identity. The verifier must obtain the issuer key out of band, never from the card itself.

### 3.4 Audit trail

Every operation appends one frozen event whose hash folds the previous event's hash with its own content (FNV-1a). `verifyAuditChain()` walks the chain to detect tampering. This is integrity bookkeeping, not cryptographic non-repudiation. The trail is append-only and is never pruned.

### 3.5 State backends

- `memoryState`: in-process, ephemeral, the default.
- `fileState`: one JSON file, atomic tmp-then-rename writes, corrupt-snapshot quarantine. Node only.
- `kvState`: one JSON string under one key in any structural `KvLike` store.

The snapshot is versioned (`version: 1`); an engine refuses a snapshot whose version it does not understand. `prune(beforeArchivedAt)` drops archived agent records only.

---

## 4. Operational SLOs

The library is small; targets here are runtime characteristics, not service SLOs.

| Target | Budget |
|---|---|
| Runtime dependencies (required) | 0 |
| Sibling integrations (optional peer deps) | structural, never imported at runtime |
| ESM core bundle (`dist/index.js`) | <= 12 KB brotli (actual about 4.7 KB) |
| `./a2a` bundle | <= 3 KB brotli |
| Per-authorization overhead | < 1 ms on M-series Mac |
| Engines | Node >= 20.0.0 |

Bundle budgets are enforced by `size-limit` in CI.

---

## 5. Stability promise

### 5.1 What counts as the public API

For 1.0.0 onward:

- Every name exported from `./dist/index.{js,cjs,d.ts}` and from each subpath export.
- Every type, interface, function signature, and discriminated-union variant reachable from those exports.
- The shape of `Agent`, `AgentInput`, `Capability`, `AuditEvent`, `StateSnapshot`, and the `AuditKind` and `AgentStatus` unions.
- The CLI flags and subcommands of `krikos`, including the `krikos 1.0.0` help first line and the `--version` output.
- The on-disk JSON snapshot schema (`version: 1`).

Not part of the public API: anything inside `src/` not re-exported from an entry point, the format of debug log lines, and the internal layout of intermediate state.

### 5.2 SemVer policy

| Change | Bump |
|---|---|
| Bug fix, internal refactor, doc-only | patch (`1.0.0 -> 1.0.1`) |
| New export, new optional field, new `AuditKind`, new `AgentStatus`-adjacent surface | minor (`1.0.0 -> 1.1.0`) |
| Renaming/removing an export, signature change, snapshot schema change, CLI flag removal, a change to the meaning of a lifecycle transition or an authorization rule | major (`1.0.0 -> 2.0.0`) |

### 5.3 Deprecation policy

Breaking a public API requires announcing the deprecation in a minor of the current major (`@deprecated` JSDoc plus a debounced runtime warning), shipping the deprecated API for at least one further minor, and removing it only in the next major with a `MIGRATING.md`. Security-driven exceptions ship in the next patch with a `### Security` CHANGELOG entry.

### 5.4 License and provenance invariants

- License stays Apache-2.0 within a major.
- `NOTICE` is preserved verbatim in the tarball.
- Every release is published with `--provenance` (SLSA attestation by GitHub Actions). Consumers can verify via `npm view @takk/krikos@<version> --json | jq .dist.attestations`.

---

## 6. Runtime expectations

- `krikos` is a library; it does not call out to any service at import time and never calls a provider API.
- The engine is deterministic: it never reads the wall clock or the global random generator. Time comes from the injected `clock`, ids from a seeded counter.
- Records are immutable: every transition builds a fresh frozen record, so a snapshot taken at any instant is stable.
- Persistence is non-fatal: a save fault never crashes the host or aborts an in-memory operation. `flush()` re-attempts and can surface the error to a caller that wants durability confirmation.
- Telemetry handlers are best-effort; an exception in a listener is caught and ignored.

---

## 7. Test surface

- Unit tests for the hash, base64url codec, capability matcher, lifecycle table, audit chain, and state backends.
- Integration tests for the full registry lifecycle, authorization, expiry and sweep, rotation, prune, cryptographic signing, Agent Card verification, the Vercel and MCP guards, the edge verifier, the store adapters, sibling coexistence, and the CLI (spawned as the built artifact).
- An S1 to S10 fleet-governance scenario benchmark and a cross-bundle dist-parity smoke test.

Coverage thresholds enforced via `vitest.config.ts`: `lines >= 80`, `functions >= 80`, `branches >= 60`, `statements >= 80`. Current run (1.0.0): statements about 92%, lines about 92%, branches about 84%.

---

## 8. Non-goals (in 1.0)

- A hosted multi-tenant registry and RBAC console (separate product, `krikos.cloud`).
- Multi-stakeholder approval workflows (planned for a later release).
- Compliance certification packs (SOC 2, ISO 42001); Krikos provides the record-keeping primitive, conformance is the host's responsibility.
- Automatic discovery and import of existing agent fleets (planned tooling).
- Signature algorithms other than Ed25519 (planned as the ecosystem standardizes).

See [TASK.md](./TASK.md) for the live deferred-work list.
