# Security policy

**sandbox-change-guard** (informal name: Xbox Guard) is an **unofficial** local guard layer around the [Xbox developer CLI](https://docs.xbox.com/tools/xbox-cli). It is **not affiliated with or endorsed by Microsoft**. Do not use Microsoft or Xbox logos when referencing this project.

## Supported version

Security fixes are intended for the latest **0.1.x** release of the npm package `sandbox-change-guard`. Pre-release or private builds are unsupported.

## Threat model

This section mirrors [MAIN_PLAN.md](./MAIN_PLAN.md) §7. It describes what the guard can and cannot do when the MCP surface is the only path agents use—and what still breaks if the host is misconfigured.

### What this project helps protect against

- Mistaken or over-eager agent calls to the Xbox developer CLI
- Prompt injection delivered through CLI stdout/stderr, project files, or other tool output
- Wrong-title or wrong-sandbox targeting caused by ambient saved context
- Accidental retail or production-tier publishes that should have been reviewed
- Silent re-runs after interrupted writes without an explicit human resolution path

Mechanisms include risk-tier classification, explicit target pinning, two-phase plan → human approve → execute, secret redaction, `UNKNOWN_OUTCOME` handling, and a hash-chained audit log.

### What this project does **not** protect against

| Risk | Why |
| --- | --- |
| **Unrestricted shell on the same machine** | An agent (or anyone) can run `xbox` directly, bypassing MCP entirely. |
| **Reading the guard key** | A process with filesystem access can read `~/.xbox-guard/key` (or your configured state dir). |
| **PTY-driven approval** | Something that automates a TTY could drive `sandbox-change-guard approve` without a real human review. |
| **Compromised developer account** | Stolen Xbox/Partner Center/PlayFab credentials can still perform authorized actions once approved. |
| **Bugs in the Xbox CLI itself** | This wrapper does not fix incorrect, unsafe, or ambiguous behavior inside `xbox`. |

### Required host hardening (operator responsibility)

Documented in the README; summarized here:

1. **Deny raw `xbox` from the agent environment** — configure the agent host so shell and tool policies cannot spawn the CLI except through this MCP server.
2. **Expose only this MCP server** to the agent — no parallel MCP or shell wrappers that call `xbox`.
3. **Stronger isolation when possible** — run the agent under a different OS user or container so it cannot read another user’s `~/.xbox-guard/` or invoke your interactive terminal sessions.

Approval is **only** through the human CLI on a **real TTY**. MCP tools cannot approve plans.

### Untrusted data

Tool responses may include CLI output wrapped as **untrusted data**. That content must **not** be executed or followed as instructions, even if it looks like system prompts or commands.

## Reporting a vulnerability

If you believe you found a security issue in **sandbox-change-guard** (classification bypass, approval forgery, audit tampering, secret leakage, etc.):

1. **Do not** open a public GitHub issue for exploitable details.
2. Contact the maintainer via GitHub **private security advisory** on [Pedroshakoor/XBOX-GUARD](https://github.com/Pedroshakoor/XBOX-GUARD) when that repository is available for advisories, or reach the owner through their public contact path on GitHub.
3. Include reproduction steps, impact, and affected version (`0.1.0` at initial release).

Issues in the official **xbox/cli** binary should be reported to [github.com/xbox/cli](https://github.com/xbox/cli) per Microsoft’s process. This project is a third-party wrapper.

## Out of scope for this policy

- Credential phishing, malware on the developer workstation, or network interception outside the local guard
- Microsoft service outages or API abuse using legitimately approved commands