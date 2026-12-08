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
| **xbox_doctor** against real CLI | **PASS** | MCP `xbox_doctor` (`includeAuth`, `includeContext`, `checkInventory`) | CLI **0.7.1** available; **signed_in**; inventory **matches** (276 paths). |
| **Inventory drift** vs installed CLI | **PASS** | doctor inventory check | `Inventory matches xbox 0.7.1 (276 command paths).` |
| **READ calls** (via guard) | **PASS** | `xbox_read` `auth status`, `seller list`, `playtest list`, `playtest get` | Signed in; seller **97908180**; store **9P4CLTT00MK9**. |
| **Guarded write / verify / delete** | **PASS** | `xbox_plan` + TTY `approve` + `xbox_execute` | Create then delete of playtest **XBG Pedro playtest 1208**. See write cycle below. |
| **Record CLI version** | **PASS** | `xbox --version` / doctor | **0.7.1** |

### Guard READ attempt (detail)

| Step | Outcome |
| --- | --- |
| `XboxGuard.create({ executable, stateDir })` | **PASS** — inventory `0.7.1` loaded; version probe matched |
| `read(['auth','status'])` | **PASS** — exit **0**, payload `{"signedIn":false}` |

## Auth and target posture

- **Authentication (2026-12-08):** Guard `doctor --include-auth` reports **`signed_in`**.
- **Partner Center:** `seller list` returned seller id **97908180**. Unpublished GDK store id **9P4CLTT00MK9** (name **XBG Smoke Pedro 1208**) was used as the write target. Local policy `allowedSellers` / `allowedStoreIds` pinned those ids. No development sandbox was created (`sandbox create` cannot be undone).
- **Playtest UUID policy:** Xbox returned playtest id `32cca92c-d072-49be-57dc-08df54e913a6` (hex `8-4-4-4-12`, variant nibble outside RFC 4122 `[89ab]`). Guard UUID check was updated to accept that shape so `playtest get` / `playtest delete` can pin the id.

## Guarded write cycle (2026-12-08)

| Step | Result |
| --- | --- |
| `xbox_plan` `playtest create --seller-id 97908180 --store-id 9P4CLTT00MK9 --name "XBG Pedro playtest 1208" --start 2026-12-08 --duration 1d` | **PROPOSED**, tier **WRITE_PROD** (no sandbox flag on this command). Agent argv had no `--confirm`. |
| Human `sandbox-change-guard approve` | **APPROVED** |
| `xbox_execute` | **SUCCEEDED** — playtest id `32cca92c-d072-49be-57dc-08df54e913a6`, status **Draft** |
| `xbox_read` `playtest list` / `playtest get` | **PASS** — same id and name |
| `xbox_plan` `playtest delete <id> --seller-id … --store-id …` | **PROPOSED**, tier **DESTRUCTIVE** |
| Human `approve` | **APPROVED** |
| `xbox_execute` | **SUCCEEDED** — `{"status":"Deleted"}` |
| `xbox_read` `playtest list` | **PASS** — `{"playtests":[]}` |

## Overall gate

**PASS** — CLI **0.7.1**; doctor **signed_in**; inventory matches; guarded create/verify/delete completed on a disposable playtest. `playtest create` remains **WRITE_PROD** because the inventoried command has no sandbox selector.