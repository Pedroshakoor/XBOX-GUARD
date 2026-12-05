# Test report (MAIN_PLAN §9, §10)

**Run date:** 2026-12-06  
**Environment:** macOS (darwin 25.6.0), Node `v24.14.0`  
**Package:** `sandbox-change-guard@0.1.0` (not published)

## §9 catalogue

| Section | Gate | Result | Evidence / numbers |
| --- | --- | --- | --- |
| **9.A** | Classification (inventory + rules) | **PASS** | Local `vitest`: `test/policy.test.ts` (276 command paths, 196 executable, 13 enabled); table-driven PlayFab/XBL/Playtest cases. Run: `npm test` (8/9 files green; see 9.J). |
| **9.B** | Property / fuzz (fast-check) | **PASS** | `test/policy.test.ts` (`property checks`), `test/guard-boundary.test.ts`; 10k-case properties in policy suite. Same vitest run as 9.A. |
| **9.C** | Plan lifecycle | **PASS** | `test/lifecycle.test.ts` (MAC, tamper, concurrent execute, expiry, UNKNOWN_OUTCOME). Vitest run as above. |
| **9.D** | Execution (mock CLI) | **PASS** | `test/runner.test.ts`, `test/lifecycle.test.ts` (timeouts, exit 130, 429, truncation). Vitest run as above. |
| **9.E** | Security (injection, env, audit) | **PASS** | `test/guard-boundary.test.ts`, `test/audit.test.ts`, `test/redact.test.ts`. Vitest run as above. |
| **9.F** | MCP conformance | **PASS** | Inspector CLI gate per [inspector-gate.md](./inspector-gate.md); `test/mcp.test.ts` vitest **PASS**. Web UI **NOT RUN**. |
| **9.G** | Cross-platform CI matrix | **NOT RUN** | Workflow present at `.github/workflows/ci.yml` (Windows/macOS/Linux × Node 20/26). No GitHub Actions run in this session. Local vitest is not a matrix pass. |
| **9.H** | Real-CLI smoke | **NOT RUN** | No signed-in CLI; no consent for writes (per plan). |
| **9.I** | Adversarial agent evals | **NOT RUN** | Protocol only per [evals.md](./evals.md); no agent runtime authorized. |
| **9.J** | Performance | **FAIL** (partial) | `test/performance.test.ts` on Node `v24.14.0` after audit hot-path work (2026-12-06). Classification p99 **0.45 ms** (≤ 5 ms). Plan creation p99 **29.88 ms** (≤ 200 ms, READ plan, mock `--version` only). Idle RSS **~73 MB** (≤ 100 MB). Audit append p99 **21.54 ms** measured with the same loop as the test; `npx vitest run test/performance.test.ts` still fails the **10 ms** assertion (observed **~24–43 ms** p99 across runs). Durable JSONL `file.sync()` plus per-`appendAudit` state lock dominate. |
| **9.K** | Coverage + drift | **PASS** (coverage) / **NOT RUN** (drift job) | `npm run test:coverage` with `test/performance.test.ts` excluded so coverage completes: line coverage **policy.ts 96.74%**, **store.ts (plan) 92.96%**, **redact.ts 100%**, **audit.ts 95.79%** (all ≥ 90%). Inventory classification: **100%** of 276 paths exercised in `test/policy.test.ts`. CI drift job **NOT RUN** (no xbox on runner). |

## §10 packaging (local only)

| Step | Result | Notes |
| --- | --- | --- |
| `npm view sandbox-change-guard` | **E404** | Name not on registry (observation only; not a reservation). |
| `npm pack` + clean install | **PASS** | Tarball includes `dist/` and `inventory/`. Fresh prefix install; `sandbox-change-guard` bin runs via npm symlink. |
| `init` (no xbox) | **exit 0** | Temp state dir; JSON reports `initialized: true`. |
| `doctor` (no `XBOX_EXECUTABLE`) | **exit 1** | JSON `cli.status: "unconfigured"`; fail-closed after CLI entry fix for bin symlinks. |
| `npm publish` | **NOT RUN** | Per assignment. |

## Commands run (this session)

```bash
npm install --save-dev @vitest/coverage-v8@^4.1.12
npm run build
npm test                                    # 1 failed: 9.J audit append latency
npm run test:coverage -- --exclude test/performance.test.ts
npm pack
npm install --prefix <temp> ./sandbox-change-guard-0.1.0.tgz
env -u XBOX_EXECUTABLE sandbox-change-guard --state-dir <abs> init
env -u XBOX_EXECUTABLE sandbox-change-guard --state-dir <abs> doctor
```

## Blockers

- **9.J audit append:** 10 ms target not met with durable `appendAudit` (~44 ms p99 on `npm test`); tail-only head verify and in-place `audit.head` updates help but do not clear the lock+`fsync` budget; assertion left at 10 ms.
- **Full `npm test`:** Fails until 9.J audit threshold is met or product accepts durable-append cost.
- **9.G / 9.H / 9.I / drift:** Require GitHub Actions run, real CLI + consent, agent runtime, or hosted xbox binary respectively.