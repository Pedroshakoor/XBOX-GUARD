# Architecture

High-level view of **sandbox-change-guard**: how the MCP server, human CLI, and Xbox developer CLI relate, and how plans move through states.

## Two surfaces, one policy engine

```
  ┌─────────────────┐         stdio MCP          ┌──────────────────────┐
  │  Agent / host   │ ◄────────────────────────► │ sandbox-change-guard │
  │  (untrusted)    │   six tools only           │ -mcp                 │
  └─────────────────┘                            └──────────┬───────────┘
                                                              │
                    classify · pin target · plans · audit     │
                                                              ▼
  ┌─────────────────┐   spawn argv[] (no shell)   ┌──────────────────────┐
  │ Human operator  │   approve/deny on TTY only  │ Xbox developer CLI   │
  │ sandbox-change- │ ◄────── state dir ──────────►│ (xbox)               │
  │ guard           │   ~/.xbox-guard/             └──────────────────────┘
  └─────────────────┘
```

| Surface | Who uses it | What it can do |
| --- | --- | --- |
| **MCP** (`sandbox-change-guard-mcp`) | Agents | `xbox_doctor`, `xbox_read`, `xbox_plan`, `xbox_execute` (approved plans only), `xbox_plan_status`, `xbox_audit_tail` |
| **Human CLI** (`sandbox-change-guard`) | You | `init`, `doctor`, `list`, `show`, `approve`, `deny`, `verify`, `verify-audit`, `resolve` |

MCP tools never write approvals, policy, or keys. Approval requires a real TTY and typed confirmation on the human CLI.

## Write path

1. **Plan** — Agent calls `xbox_plan` with `argv`. The guard validates argv against inventory, classifies tier, pins required targets, may run read-only previews (for example `xbl config publish --validate-only`), stores a plan file, returns `plan_id` and human approval instructions.
2. **Approve** — You run `sandbox-change-guard approve <plan_id>`. The CLI shows tier, target, and preview; you type a confirmation phrase. An HMAC ties approval to plan id, argv hash, and expiry.
3. **Execute** — Agent calls `xbox_execute`. The guard checks state, MAC, expiry, and a single-write lock, then spawns `xbox` with sanitized environment (`--no-input`, `--output json-compact`; `--confirm` only when inventory requires it and only after approval).
4. **Audit** — Each step appends a redacted, hash-chained line to `audit.jsonl`.

READ-tier commands skip planning; `xbox_read` runs immediately with the same spawn and redaction rules.

## Plan states

Plans are records under the state directory with a single allowed execution.

| State | Meaning |
| --- | --- |
| `PROPOSED` | Waiting for human approve or deny |
| `APPROVED` | Ready for one `xbox_execute` |
| `DENIED` | Human rejected |
| `EXPIRED` | Past `expires_at` (default 15 minutes) |
| `EXECUTING` | Write in flight |
| `SUCCEEDED` | Completed with a known outcome |
| `FAILED` | Completed with error |
| `UNKNOWN_OUTCOME` | Timeout, interrupt (exit 130), or ambiguous result—blocked from re-execute until verify or human `resolve` |

At most one write executes at a time per state directory (lock). A plan executes at most once.

## Fail closed

The guard blocks rather than guessing when:

- Command path or flag is not in the shipped **inventory** for the configured CLI version
- Installed CLI version does not match policy / inventory
- Required seller, title, or sandbox flags are missing or ambiguous
- Tier is `BLOCKED` or policy disallowlists the target
- Agent supplies forbidden flags (`--confirm`, `--yes`, `--no-input`, `--output`, `--skill`, …)
- Plan is not `APPROVED`, is expired, tampered, or already executed
- Audit verification fails before approval

Unknown sandbox names that are not positively non-production are treated as production-tier where applicable.

## Inventory

Command metadata lives in `inventory/commands.<cliVersion>.json` (and related PlayFab index files). Classification tests and `doctor --check-inventory` compare Help from your installed `xbox` to those files. **0.6.1** supports mock-based CI; **0.7.1** matches recent real-CLI smoke tests.

Anything not in inventory is **BLOCKED**.

## State directory (default `~/.xbox-guard/`)

| Item | Role |
| --- | --- |
| `policy.json` | Allowlists, timeouts, CLI version pin (not writable via MCP) |
| `key` | Secret for approval HMAC (owner-only permissions) |
| `plans/` | Plan records |
| `audit.jsonl` | Append-only tamper-evident log |

Configure with `XBOX_GUARD_STATE_DIR` or `--state-dir` (absolute path).

## Further reading

- [SECURITY.md](../SECURITY.md) — threat model and host hardening
- [README.md](../README.md) — quick start and MCP tool table
- [AGENTS.md](../AGENTS.md) — rules to paste into agent hosts