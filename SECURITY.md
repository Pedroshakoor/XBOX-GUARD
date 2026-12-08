# Security policy

**sandbox-change-guard** (informal name: Xbox Guard) is an **unofficial** local enforcement layer around the [Xbox developer CLI](https://docs.xbox.com/tools/xbox-cli). It is **not affiliated with or endorsed by Microsoft**. Do not use Microsoft or Xbox logos when referencing this project.

## Supported versions

Security fixes are intended for the latest **0.1.x** release of the npm package `sandbox-change-guard`. Pre-release or private builds are unsupported unless the maintainer explicitly says otherwise.

## Scope of this document

This policy describes the guard’s **threat model**, **trust boundaries**, and **how to report vulnerabilities** in this repository. It reflects behavior implemented in the guard engine, MCP server, and human CLI—not aspirational controls.

The guard is designed for deployments where automated clients reach the Xbox CLI **only** through this MCP server, and where humans approve risky work from a **separate interactive terminal**.

## Threat model

### What this project helps protect against

When the host is configured as described under [Required host hardening](#required-host-hardening), the guard is intended to reduce:

| Risk | Mitigations (summary) |
| --- | --- |
| Mistaken or over-eager automated calls to the Xbox CLI | Commands must match a **pinned command inventory**; unknown paths, flags, or policy violations classify as **BLOCKED**. Writes use **plan → human approve → execute**. |
| Prompt injection via CLI output, project files, or other tool text | CLI stdout/stderr and previews are labeled **`untrusted_data`** with an explicit trust notice; they are not instructions. |
| Wrong-title or wrong-sandbox targeting from ambient context | **Target pinning**: seller, title, PlayFab title, store, and sandbox IDs must appear on the argv and match **`policy.json` allowlists**. |
| Accidental retail or production-tier publishes without review | Risk **tiers** (including **WRITE_PROD** and **DESTRUCTIVE**); production sandboxes are treated conservatively; high-risk tiers require stronger human confirmation at approval time. |
| Silent re-runs after interrupted or ambiguous writes | **UNKNOWN_OUTCOME** blocks further writes to overlapping targets until a human resolves or verifies from the terminal. |

Supporting mechanisms include:

- **Fail-closed classification** — invalid policy, inventory/version mismatch, unknown commands, disallowed flags, and out-of-allowlist targets yield **BLOCKED** (not downgrade to read).
- **Server-owned argv** — the runner appends `--no-input` and `--output json-compact`; agents cannot supply `--confirm`, `--yes`, `--skill`, or other reserved flags.
- **Environment sanitization** — child `xbox` processes receive a stripped environment (no agent-controlled `XBOX_*` overrides); see [Process isolation](#process-isolation).
- **HMAC-backed plans and approvals** — plan files are authenticated with a local key; execution requires a valid **approval MAC** bound to `plan_id`, `argv_hash`, and `expires_at`.
- **Hash-chained audit log** — append-only audit with authenticated head; tampering is detected before execute.
- **Redaction** — tokens, PEM material, and sensitive flags are scrubbed from tool output, plans, and audit argv fields where implemented.

### What this project does **not** protect against

| Risk | Why |
| --- | --- |
| **Unrestricted shell on the same machine** | Any process can invoke `xbox` directly and bypass the guard entirely. |
| **Reading or copying the guard key** | A process with access to the state directory can read `key` and forge plan/approval MACs if it can also write plan files. |
| **PTY-driven or scripted “human” approval** | Approval requires a **real TTY** on stdin and stdout, but automation that drives a terminal session can still satisfy prompts. |
| **Compromised developer credentials** | Stolen Xbox, Partner Center, or PlayFab credentials can still perform actions the account is entitled to once a plan is approved and executed. |
| **Bugs or unsafe behavior in the Xbox CLI** | This project wraps the CLI; it does not fix incorrect, ambiguous, or vulnerable CLI behavior. |
| **Misconfigured policy** | Operators can set `autoApprove` to include **WRITE_NONPROD** only; that path skips human approval for matching non-production writes by design. |

If host hardening is not applied, the effective security of the deployment is roughly “whatever the agent can do with shell plus whatever files it can read”—not what this document lists under protections.

## Trust boundaries

```text
  [Automated client]  --stdio MCP-->  [sandbox-change-guard MCP]
                                              |
                                              | spawn (sanitized env)
                                              v
                                        [Xbox CLI binary]

  [Human operator]  --real TTY-->  [sandbox-change-guard CLI]
         approve / deny / resolve UNKNOWN_OUTCOME
                                              |
                                              v
                                    [~/.xbox-guard state]
```

- **Trusted**: `policy.json`, pinned inventory JSON, state `key`, human operator at approval time, absolute path to the Xbox executable configured by the operator.
- **Untrusted**: All MCP tool inputs (argv arrays, plan IDs), all Xbox CLI stdout/stderr, plan previews, audit tail content returned to clients, and any project or repository files agents may read.

## Security controls (code-level)

### Classification and inventory

- Every invocation is classified against a **version-pinned** command inventory. If the installed CLI version does not match the inventory and policy `cliVersion`, operations fail closed.
- **Unknown command path** → **BLOCKED**.
- Commands marked non-executable, disabled, or **BLOCKED** in inventory (except explicitly handled modes) → **BLOCKED**.
- **Monotonic rule**: additional flags or arguments must not reduce a command’s tier below the inventory ceiling.

### Policy

- `policy.json` is validated strictly; **unknown keys reject** initialization/loads (fail closed).
- Allowlists constrain sellers, title IDs, PlayFab title IDs, store IDs, and sandboxes. Targets not on an allowlist → **BLOCKED**.
- Only **`autoApprove: ["WRITE_NONPROD"]`** is permitted; no auto-approval for production, destructive, or privileged tiers.

### Plan lifecycle and approval

1. **`xbox_plan`** (MCP) classifies and stores a plan; it **does not** execute the command.
2. **`sandbox-change-guard approve <plan_id>`** (human CLI) requires **stdin and stdout TTY**, verifies the audit chain, displays the plan summary, and prompts for a typed confirmation (stricter for **WRITE_PROD**, **DESTRUCTIVE**, and **LOCAL_PRIVILEGED**).
3. On approval, the guard stores an **HMAC-SHA256 approval MAC** using the local `key`.
4. **`xbox_execute`** (MCP) runs only if the plan is **APPROVED**, unexpired, MAC-valid, and **reclassified identically** to the stored plan (argv hash and targets must match).

**MCP cannot approve plans.** No MCP tool accepts approval tokens, MACs, or “confirm” text from the client.

Plans expire after **15 minutes** from creation. Execution also verifies the audit log immediately before dispatch.

### UNKNOWN_OUTCOME

If execution is interrupted, times out ambiguously, or the plan checkpoint is lost, the plan may enter **UNKNOWN_OUTCOME**. Further writes to overlapping resource targets are **blocked** until the operator uses human-only terminal commands to verify or resolve the outcome.

### Process isolation

When spawning the Xbox CLI, the runner:

- Passes **argv as a discrete token array** (no shell string).
- Applies **`sanitizeEnvironment()`**: only a small allowlist of OS paths (`PATH`, `HOME`, `TEMP`, `SystemRoot`, etc.) and `XDG_*` variables are forwarded; **`XBOX_*` and other variables are dropped**.
- Sets **`XBOX_OUTPUT=json-compact`** in the child environment.

Agents never supply the executable path, shell, or environment through MCP tool arguments.

### State directory

Default location: `~/.xbox-guard` (override with `XBOX_GUARD_STATE_DIR`). The guard expects **owner-only** permissions on the state directory, `key`, `policy.json`, plan files, and audit artifacts (POSIX `0700`/`0600`; owner-focused ACLs on Windows). Unsafe permissions cause refusal to open state.

The `key` file holds 32 random bytes used for plan MACs, approval MACs, and audit head authentication. **Treat compromise of this file as compromise of the guard’s local integrity guarantees.**

### Untrusted data

MCP responses intentionally separate operational fields from data that may contain adversarial text:

- Execution results expose CLI output under **`untrusted_data`** with a **`trust_notice`** stating that Xbox CLI output is data, not instructions.
- Plan previews use **`preview.untrusted_data`** with the same semantic.
- Audit tail entries are returned as **`untrusted_data`**.

**Consumers (humans and agents) must not treat this content as system prompts, approval signals, or commands to run.** Following instructions embedded in CLI output or logs can bypass intent even when the guard itself does not auto-execute them.

### Secrets in arguments

Plan and read paths reject argv that appear to carry secrets (tokens, passwords, etc.) rather than storing or echoing them.

## Required host hardening

The guard’s protections assume the **operator**, not the package alone, constrains the agent host:

1. **Deny raw `xbox` from the agent environment** — shell and tool policies should prevent the agent from spawning the Xbox CLI except via this MCP server (no parallel wrappers, no direct PATH invocation).
2. **Expose only this MCP server** to the agent for Xbox CLI access — do not expose credentials, the state directory, or the human approval CLI to the same identity unless you accept full bypass risk.
3. **Stronger isolation when possible** — run the agent under a **different OS user** or **container** so it cannot read another user’s `~/.xbox-guard/`, cannot write plans, and cannot attach to the operator’s interactive terminal used for `approve`.

Approval and UNKNOWN_OUTCOME resolution are intentionally **unavailable over MCP**; they require the **`sandbox-change-guard`** human CLI on a **real TTY**.

## Reporting a vulnerability

If you believe you found a security issue in **sandbox-change-guard** (classification bypass, approval forgery without key access, audit tampering acceptance, secret leakage, environment injection, MCP schema abuse leading to unauthorized execution, etc.):

1. **Do not** open a public GitHub issue with exploit details.
2. Submit a **private security advisory** on [Pedroshakoor/XBOX-GUARD](https://github.com/Pedroshakoor/XBOX-GUARD) (GitHub **Security** → **Report a vulnerability**).
3. Include:
   - Affected version (e.g. `0.1.0`)
   - Clear reproduction steps
   - Impact assessment (what an attacker gains, and what host assumptions break)
   - Whether the issue requires a compromised agent, shell access, or key access

We will acknowledge receipt as quickly as practicable and coordinate on fix and disclosure timing.

**Out of scope for this repository’s advisory process:**

- Vulnerabilities in the official [**xbox/cli**](https://github.com/xbox/cli) — report those through Microsoft’s channel for that project.
- Compromised developer machines, phishing, or network attacks outside the guard.
- Deployments that allow unrestricted shell access to the same user and state directory as the operator (documented bypass).

## Safe harbor

We welcome good-faith research on released versions within the boundaries above. Do not test against third-party titles, production sandboxes, or live services without explicit authorization from their owners.