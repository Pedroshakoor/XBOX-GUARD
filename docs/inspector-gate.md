# MCP Inspector gate (MAIN_PLAN Gate 3 / §9.F)

**Date:** 2026-12-06  
**Agent:** agency-worker (API Tester role)

## Official Inspector package (verified this session)

| Source | Finding |
| --- | --- |
| `npm view @modelcontextprotocol/inspector version` | `2.18.0` |
| [npm](https://www.npmjs.com/package/@modelcontextprotocol/inspector) | `@modelcontextprotocol/inspector` |
| [modelcontextprotocol.io — MCP Inspector](https://modelcontextprotocol.io/docs/draft/tools/inspector) | Same package; CLI via `npx @modelcontextprotocol/inspector --cli` |

**Pinned for run:** `@modelcontextprotocol/inspector@2.18.0`

**NOT RUN:** Web UI (`npx @modelcontextprotocol/inspector` without `--cli`). Gate exercised the documented **CLI** client only.

## Environment

- **Node:** `v24.14.0` (inspector declares `^22.23.4 \|\| ^24.22.1 \|\| >=26.12.1`; `npm` emitted `EBADENGINE` but CLI completed successfully)
- **Server entry:** `node dist/mcp.js` (stdio)
- **Mock CLI:** absolute path to `test/fixtures/mcp-xbox.mjs` via `XBOX_EXECUTABLE`
- **State:** temp dir initialized with `node dist/cli.js --state-dir <abs> init` → `XBOX_GUARD_STATE_DIR=<same abs>`

## Commands run

### 1. State init

```bash
STATE_DIR="$(mktemp -d /tmp/xbox-guard-inspector-XXXXXX)"
node dist/cli.js --state-dir "$STATE_DIR" init
```

Evidence (truncated): `{"initialized":true,"state_dir":"...","policy":{"schemaVersion":1,...}}`

### 2. MCP Inspector — `tools/list`

```bash
npx -y @modelcontextprotocol/inspector@2.18.0 --cli \
  -e "XBOX_EXECUTABLE=/Users/pedro/Desktop/xbox/test/fixtures/mcp-xbox.mjs" \
  -e "XBOX_GUARD_STATE_DIR=$STATE_DIR" \
  node /Users/pedro/Desktop/xbox/dist/mcp.js \
  --method tools/list \
  --format json
```

**Exit code:** 0

**Tools reported (6/6):**

1. `xbox_doctor`
2. `xbox_read`
3. `xbox_plan`
4. `xbox_execute`
5. `xbox_plan_status`
6. `xbox_audit_tail`

No `approve` / `deny` tools.

### 3. Inspector schema portability (`--strict`)

Same command as §2 with `--strict` appended (no `--format json`).

**Result:** `0 errors, 6 warnings across 6 tools` (exit 0). Warnings: `outputSchema.properties.result` has no validation keywords (accept-any); advisory only.

### 4. §9.F automated conformance

```bash
npx vitest run test/mcp.test.ts
```

**Result:** 1 file, **6 tests passed** (stdio protocol hygiene, six tools, hostile inputs, cancellation, concurrent reads, etc.).

## Input schema notes (Inspector vs `test/mcp.test.ts` expectations)

| Tool | `inputSchema` highlights |
| --- | --- |
| `xbox_doctor` | `object`; optional booleans `includeAuth`, `includeContext`, `checkInventory`; `additionalProperties: false` |
| `xbox_read` | `argv` required array (max 128 items, string items max 4096 chars) |
| `xbox_plan` | same `argv` shape as `xbox_read` |
| `xbox_execute` | required `plan_id` string, pattern `^[a-f0-9]{32}$` |
| `xbox_plan_status` | same `plan_id` as `xbox_execute` |
| `xbox_audit_tail` | optional `limit` integer 1–100 |

All six tools expose `outputSchema` with required `result` property; annotations (`readOnlyHint`, `destructiveHint`, etc.) match registered hints in server code.

## Outcomes

| Check | Status |
| --- | --- |
| Official package name/version verified | **PASS** |
| Inspector CLI `tools/list` — six named tools | **PASS** |
| Input schemas align with conformance tests | **PASS** |
| Inspector `--strict` | **PASS** (0 errors; 6 output-schema warnings) |
| `vitest run test/mcp.test.ts` (§9.F) | **PASS** |
| Inspector Web UI | **NOT RUN** |

**Gate 3 inspector listing:** **PASS**  
**§9.F vitest suite:** **PASS**

## Blockers / caveats

- Host Node `24.14.0` is below inspector’s documented floor for the 24.x line (`24.22.1+`); upgrade Node for a clean `engines` match. Inspector still listed tools in this run.
- Temp state dirs under `/tmp` were not preserved after the session.