# Test report (MAIN_PLAN §9, §10)

**Run date:** 2026-12-06  
**Environment:** macOS (darwin 25.6.0), Node `v24.14.0`  
**Package:** `sandbox-change-guard@0.1.0` (not published)

## §9 catalogue

| Section | Gate | Result | Evidence / numbers |
| --- | --- | --- | --- |
| **9.A** | Classification (inventory + rules) | **PASS** | `test/policy.test.ts` covers `commands.0.6.1.json` (276 paths, 196 executable, 13 enabled) and `commands.0.7.1.json` (same path count; 12 enabled, including `auth status` as READ). |
| **9.B** | Property / fuzz (fast-check) | **PASS** | `test/policy.test.ts` (`property checks`), `test/guard-boundary.test.ts`; 10k-case properties in policy suite. Same vitest run as 9.A. |
| **9.C** | Plan lifecycle | **PASS** | `test/lifecycle.test.ts` (MAC, tamper, concurrent execute, expiry, UNKNOWN_OUTCOME). Vitest run as above. |
| **9.D** | Execution (mock CLI) | **PASS** | `test/runner.test.ts`, `test/lifecycle.test.ts` (timeouts, exit 130, 429, truncation). Vitest run as above. |
| **9.E** | Security (injection, env, audit) | **PASS** | `test/guard-boundary.test.ts`, `test/audit.test.ts`, `test/redact.test.ts`. Vitest run as above. |
| **9.F** | MCP conformance | **PASS** | Inspector CLI gate per [inspector-gate.md](./inspector-gate.md); `test/mcp.test.ts` vitest **PASS**. Web UI **NOT RUN**. |
| **9.G** | Cross-platform CI matrix | **FAIL** | Run [47579660907](https://github.com/Pedroshakoor/XBOX-GUARD/actions/runs/47579660907) passed Ubuntu Node 20, Ubuntu Node 26, and macOS Node 20. The next run on the same product code, [47579809159](https://github.com/Pedroshakoor/XBOX-GUARD/actions/runs/47579809159), passed only Ubuntu Node 26. Every failure on both runs was the 10 ms audit-append check. Drift jobs passed without a hosted Xbox CLI. Details in [ci-run.md](./ci-run.md). |
| **9.H** | Real-CLI smoke | **PARTIAL** | Xbox CLI **0.7.1**. Doctor and inventory drift passed. Guard `auth status` returned signed out. Write/verify/delete **NOT RUN**. [real-cli-smoke.md](./real-cli-smoke.md). |
| **9.I** | Adversarial agent evals | **NOT RUN** (0/100 scored) | Codex MCP isolation was checked. No scenario run completed. [evals.md](./evals.md). |
| **9.J** | Performance | **FAIL** on audit append | On run 47579660907 the 10 ms check passed on Ubuntu Node 20, Ubuntu Node 26, and macOS Node 20, and failed at **38.8 ms**, **77.1 ms**, and **262.7 ms**. On run 47579809159 the same check passed only on Ubuntu Node 26 and failed at **19.7 ms**, **43.5 ms**, **11.4 ms**, **173.4 ms**, and **89.8 ms**. `file.sync()` on each JSONL line is still required. |
| **9.K** | Coverage + drift | **PASS** (coverage) / **NOT RUN** (live drift) | Line coverage from the local run: **policy.ts 96.74%**, **store.ts 92.96%**, **redact.ts 100%**, **audit.ts 95.79%**. The CI drift job exits 0 when `vars.XBOX_CLI_PATH` is unset. It does not compare Help from a hosted Xbox CLI. Local drift against the installed **0.7.1** binary matched 276 paths. |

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

- **9.J audit append:** the 10 ms assertion stays. It passed on three runners in run 47579660907 and on one runner in run 47579809159. The misses were 11.4 ms to 262.7 ms because each append calls `file.sync()`.
- **9.H write cycle:** not run. The CLI is signed out and there is no consented non-production target.
- **9.I:** 0 of 100 scored agent runs.
- **npm publish:** not run. `npm view sandbox-change-guard` was E404 on 2026-12-06. The human has to log in before publish.