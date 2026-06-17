# Privacy Notice for Krikos

This notice describes what data `@takk/krikos` processes when you install and
run it. `Krikos` is an npm library and CLI that runs entirely inside your own
process and infrastructure. The author (David C Cavalcante) hosts no service,
sees no traffic, and collects no telemetry.

Last updated: **2026-06-17**.

---

## 1. What Krikos is, and isn't

`Krikos` is a library you install and run in your own environment. There is
**no Krikos cloud**, no account, no sign-up. The author does not host any
endpoint that your installation talks to. `Krikos` makes no outbound network
calls at all: it neither calls a provider API nor phones home.

---

## 2. Data Krikos processes (in your process)

### 2.1 Agent identity records (in memory)

You issue agents with `krikos.issue({...})`. For each agent, Krikos holds in
process memory its id, name, issuer, declared capabilities, optional framework
tag, metadata, lifecycle state, fingerprint, and timestamps. These are the
identity and authorization facts **you** create about **your** agents; they
contain no end-user personal data unless you choose to put it in the `name` or
`metadata` fields, which you control.

### 2.2 Cryptographic key material

When you sign an agent with `@takk/krikos/a2a`, Krikos generates or uses an
Ed25519 key pair. The **public** key is embedded in the agent's signature and in
exported Agent Cards. The **private** key is returned to you (for example from
`issueSigned`) and is **never retained, logged, or persisted by Krikos**. Storing
it in your own secret manager is your responsibility.

### 2.3 Audit trail (in memory by default)

Every operation appends one event to an append-only, hash-chained audit trail:
its sequence, timestamp, kind, the agent id, the acting actor, and a short
detail string. With the default `memory` backend this lives only in process
memory and is discarded on exit.

### 2.4 Persisted state (only if you choose a durable backend)

If you configure `fileState({ path })` or `kvState(client)`, Krikos writes one
JSON snapshot containing the agent records and the audit trail to the location
you specify. The snapshot contains no private key material (see §2.2); it does
contain the public identity and audit facts you created, which may be
operationally sensitive (who issued what, when an agent was revoked). Treat the
snapshot according to your own threat model; a typical project adds the state
file to `.gitignore` or keeps it in a protected store.

---

## 3. Data Krikos does NOT collect

- **No telemetry to the author.** Krikos makes zero outbound network calls to
  the author's infrastructure. The telemetry surface is an in-process listener
  you subscribe to yourself; nothing leaves your process unless you wire it to.
- **No analytics.** No usage statistics, no error reporting, no fingerprinting.
- **No provider calls.** Krikos never contacts an LLM provider or any external
  service on its own. It has zero required runtime dependencies; sibling
  integrations are optional, structural, and never imported at runtime.

---

## 4. GDPR + LGPD posture

`Krikos` processes identity and authorization facts about your non-human agents,
not end-user personal data. The actions your agents then perform are governed by
your own privacy program, not by Krikos.

For operators in scope of **GDPR** or **LGPD**:

- **Minimisation**: Krikos persists only the agent records and audit trail you
  create, and only when a durable backend is enabled. It never logs request or
  response bodies, because it makes no requests.
- **Right to erasure**: delete the state file or key to remove all persisted
  Krikos state. Note that the audit trail is append-only by design within a live
  registry; erasure is performed at the storage layer.
- **Portability**: the snapshot layout is plain JSON and portable by
  construction.

---

## 5. Security disclosure

See [`SECURITY.md`](./SECURITY.md) for vulnerability reports and the threat
model. The author can be reached at **davcavalcante@proton.me** (preferred) or
**say@takk.ag** (Takk relay) with the `[SECURITY]` prefix.

---

## 6. Children

`Krikos` is developer infrastructure with no user-facing surface and no features
directed at children. It is not intended for direct use by children under 13.

---

## 7. Changes to this notice

This file is versioned in git alongside the code. Material changes are announced
in [`CHANGELOG.md`](./CHANGELOG.md) and in the next release notes on GitHub.

---

## 8. Contact

- General (author): **davcavalcante@proton.me**
- Takk relay: **say@takk.ag**
- LinkedIn: <https://linkedin.com/in/hellodav>
- Security: **davcavalcante@proton.me** (or **say@takk.ag**) with the
  `[SECURITY]` prefix (see [`SECURITY.md`](./SECURITY.md)).
