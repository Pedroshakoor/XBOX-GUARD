# Real-CLI smoke

**Run date:** 2026-12-06 (re-run after `auth status` READ classification)  
**Temp state dir (outside repo):** ephemeral `mktemp -d` path (removed at operator discretion; not committed)  
**Guard build:** `dist/` from the tree at the time of the smoke. The `src/audit.ts` type error noted during that session was fixed before later commits.  
**Shipped inventories:** `0.6.1` (mock tests), `0.7.1` (real CLI)

## CLI discovery and install

| Step | Result | Evidence |
| --- | --- | --- |
| Installed binary (unchanged from prior run) | **PASS** | `$XBOX_EXECUTABLE` (absolute path to installed `xbox`) |
| **CLI version tested** | **PASS** | `0.7.1` (`xbox --version`) |

**Environment for guard commands:**

```bash
export XBOX_EXECUTABLE="/path/to/installed/xbox"
export XBOX_GUARD_STATE_DIR="$(mktemp -d)"
node dist/cli.js --state-dir "$XBOX_GUARD_STATE_DIR" --xbox "$XBOX_EXECUTABLE" <subcommand>
```

Run from the repository root after `npm run build`. After `init`, **policy `cliVersion` was updated to `0.7.1`** in the temp state dir so it matches the installed CLI and shipped inventory (`init` still seeds `0.6.1` for mock compatibility). No `xbox auth login`. No tokens in repo or state dir.

## Step results

| Requirement | Result | Commands run | Notes |
| --- | --- | --- | --- |
| **xbox_doctor** against real CLI | **NOT RE-RUN** | — | Prior run (same day) **PASS** on 0.7.1: signed out, inventory `matches` (276 paths). |
| **Inventory drift** vs installed CLI | **PASS** | `node scripts/check-inventory.mjs "$XBOX_EXECUTABLE" inventory/commands.0.7.1.json` (exit 0) | `Inventory matches xbox 0.7.1 (276 command paths).` |
| **READ calls** (via guard) | **PASS** | `XboxGuard.create` + `read(['auth','status'])` | Guard loaded `commands.0.7.1.json` (`auth status` tier **READ**). **exit 0**; `untrusted_data`: `{"signedIn":false}` (signed out). |
| **READ calls** (direct CLI, read-only) | **NOT RE-RUN** | — | Prior direct `xbox auth status --output json-compact --no-input` returned `{"signedIn":false}`. |
| **Guarded write / verify / delete** | **NOT RUN** | — | Signed out; zero allowlists; no human write consent. |
| **Record CLI version** | **PASS** | `xbox --version` | **0.7.1** |

### Guard READ attempt (detail)

| Step | Outcome |
| --- | --- |
| `XboxGuard.create({ executable, stateDir })` | **PASS** — inventory `0.7.1` loaded; version probe matched |
| `read(['auth','status'])` | **PASS** — exit **0**, payload `{"signedIn":false}` |

## Auth and target posture

- **Authentication (2026-12-08):** Entra sign-in completed. Guard `doctor --include-auth` reports **`signed_in`**. Direct `xbox auth status` reports `"signedIn":true`.
- **Partner Center:** `xbox seller list` returned **HTTP 403** — no Partner Center seller is attached to this account. Saved context has null seller/title/sandbox/PlayFab title.
- **Writes:** **NOT RUN** — no consented non-production title/sandbox exists on this account.

## Blockers (summary)

1. **Partner Center 403:** this Entra account has no seller/title. Title-scoped READs and writes cannot run.
2. **Write cycle:** **NOT RUN**.

## Overall gate

**PARTIAL PASS** — CLI **0.7.1** available; guard doctor **signed_in**; `seller list` **403**; writes **NOT RUN**.