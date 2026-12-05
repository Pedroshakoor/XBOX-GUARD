# Real-CLI smoke (MAIN_PLAN §9.H)

**Run date:** 2026-12-06 (re-run after `auth status` READ classification)  
**Agent:** agency-worker (Composer 2.5)  
**Temp state dir (outside repo):** `/var/folders/_f/7kws_nf97d5d4dns8j_ppbq80000gn/T/tmp.NCqlvS6SGp` (removed at operator discretion; not committed)  
**Guard build:** `dist/` from the tree at the time of the smoke. The `src/audit.ts` type error noted during that session was fixed before later commits.  
**Shipped inventories:** `0.6.1` (mock tests), `0.7.1` (real CLI)

## CLI discovery and install

| Step | Result | Evidence |
| --- | --- | --- |
| Installed binary (unchanged from prior run) | **PASS** | `/Users/pedro/.local/opt/xboxdevcli/xbox` |
| **CLI version tested** | **PASS** | `0.7.1` (`xbox --version`) |

**Environment for guard commands:**

```bash
export XBOX_EXECUTABLE="/Users/pedro/.local/opt/xboxdevcli/xbox"
export XBOX_GUARD_STATE_DIR="$(mktemp -d)"
node /Users/pedro/Desktop/xbox/dist/cli.js --state-dir "$XBOX_GUARD_STATE_DIR" --xbox "$XBOX_EXECUTABLE" <subcommand>
```

After `init`, **policy `cliVersion` was updated to `0.7.1`** in the temp state dir so it matches the installed CLI and shipped inventory (`init` still seeds `0.6.1` for mock compatibility). No `xbox auth login`. No tokens in repo or state dir.

## §9.H step results

| §9.H requirement | Result | Commands run | Notes |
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

- **Authentication:** **Signed out** (guard read payload and prior doctor).
- **`xbox auth login`:** **NOT RUN**

## Blockers (summary)

1. **Title-scoped READ** while signed out: other READ tiers still need pinned seller/title/sandbox and sign-in for service data.
2. **Write cycle:** **NOT RUN** (unchanged).

## Overall §9.H gate

**PARTIAL PASS** (unchanged for writes) — inventory drift **PASS**; guard **READ** via `auth status` **PASS** on **0.7.1** while signed out; doctor and title-scoped reads not re-run this pass; writes **NOT RUN**.