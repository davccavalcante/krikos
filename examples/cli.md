# Krikos CLI examples

The `krikos` binary governs an agent fleet over a JSON state file. Every stateful command takes
`--state <path>`; pass `--json` for machine-readable output.

## Issue and activate an agent

```bash
krikos issue --state fleet.json \
  --name billing-bot \
  --issuer platform-team \
  --cap payments:read,refund@/invoices/* \
  --activate
```

A capability is `name:action1,action2` with an optional `@res1,res2` resource scope.

## Authorize (fail-closed)

```bash
# Pure check: exit 0 allow, exit 3 deny. Records nothing.
krikos can --state fleet.json --id <id> --capability payments --action refund --resource /invoices/2026

# Enforcement-point check: same decision, recorded in the audit trail.
krikos authorize --state fleet.json --id <id> --capability payments --action refund
```

## Drive the lifecycle

```bash
krikos suspend  --state fleet.json --id <id> --reason "incident review"
krikos resume   --state fleet.json --id <id>
krikos rotate   --state fleet.json --id <id>          # new fingerprint, signature cleared
krikos renew    --state fleet.json --id <id> --expires 2026-12-31T00:00:00Z
krikos revoke   --state fleet.json --id <id> --reason "offboarded"
krikos archive  --state fleet.json --id <id>
```

## Capabilities

```bash
krikos grant   --state fleet.json --id <id> --cap http:get,post
krikos ungrant --state fleet.json --id <id> --capability http
```

## Expire, inspect, audit

```bash
krikos sweep   --state fleet.json                     # expire agents past their expiry
krikos list    --state fleet.json --status active
krikos stats   --state fleet.json
krikos audit   --state fleet.json --limit 20
krikos verify  --state fleet.json                     # exit 0 intact, 4 broken
krikos inspect --state fleet.json                     # live dashboard with --watch
```

## Deterministic demo (no state file)

```bash
krikos demo
```

## Hardened read-only HTTP bridge

```bash
krikos serve --state fleet.json --port 4385 --token "$KRIKOS_TOKEN"

# from another terminal:
curl -H "Authorization: Bearer $KRIKOS_TOKEN" http://127.0.0.1:4385/stats
curl -H "Authorization: Bearer $KRIKOS_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"id":"<id>","capability":"payments","action":"refund"}' \
  http://127.0.0.1:4385/can
```

The bridge is read-only: it lists agents, reads the audit trail, and runs the pure `can` check.
Every lifecycle mutation belongs in the owning process, never on an open port.
