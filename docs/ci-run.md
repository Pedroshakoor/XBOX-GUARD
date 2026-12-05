# CI run log (section 9.G execution)

## Latest completed run

Same product code as `2ea4501`. The commit only changed the test report. The 10 ms check is not stable: Ubuntu Node 20 and macOS Node 20 passed the previous run and failed this one.

| Field | Value |
| --- | --- |
| Commit | `5997717` (test-report update only) |
| Run | https://github.com/Pedroshakoor/XBOX-GUARD/actions/runs/47579809159 |
| Conclusion | **failure** |
| inventory drift | **success** |
| `test (ubuntu-latest, Node 26)` | **success** |
| `test (ubuntu-latest, Node 20)` | **failure** — audit append p99 **19.7 ms** (limit 10 ms) |
| `test (macos-latest, Node 20)` | **failure** — audit append p99 **43.5 ms** |
| `test (macos-latest, Node 26)` | **failure** — audit append p99 **11.4 ms** |
| `test (windows-latest, Node 20)` | **failure** — audit append p99 **173.4 ms** |
| `test (windows-latest, Node 26)` | **failure** — audit append p99 **89.8 ms** |

Every test failure on this run was the 10 ms audit-append assertion. `file.sync()` stayed in place.

## Previous run (three full-suite passes)

| Field | Value |
| --- | --- |
| Commit | `2ea4501` (audit lock wait raised to 60 seconds) |
| Run | https://github.com/Pedroshakoor/XBOX-GUARD/actions/runs/47579660907 |
| Conclusion | **failure** |
| inventory drift | **success** (hosted runner has no Xbox CLI; the job exits 0 with a notice when `vars.XBOX_CLI_PATH` is empty) |
| `test (ubuntu-latest, Node 20)` | **success** |
| `test (ubuntu-latest, Node 26)` | **success** |
| `test (macos-latest, Node 20)` | **success** |
| `test (macos-latest, Node 26)` | **failure** — audit append p99 **38.8 ms** (limit 10 ms) |
| `test (windows-latest, Node 20)` | **failure** — audit append p99 **262.7 ms** |
| `test (windows-latest, Node 26)` | **failure** — audit append p99 **77.1 ms** |

Those three failures were the 10 ms audit-append assertion only. `file.sync()` on each JSONL line stayed in place. Ubuntu on both Node versions and macOS Node 20 passed the full suite, including that check. A live drift check against an installed Xbox CLI on the hosted runner was **not run**.

The first run is below and is not the current result.

## Push

| Field | Value |
| --- | --- |
| Commit | `16527ec90d7cd7b43b0ffa9a1687e10e4824cb6d` |
| Branch | `main` |
| Remote | `https://github.com/Pedroshakoor/XBOX-GUARD.git` |
| Push result | **Success** (`main` → `origin/main`, new branch) |
| Trigger commit message | Initial Xbox Guard source with GitHub Actions CI matrix. |

## GitHub Actions run

| Field | Value |
| --- | --- |
| Workflow | `CI` (`.github/workflows/ci.yml`) |
| Run URL | https://github.com/Pedroshakoor/XBOX-GUARD/actions/runs/47574819954 |
| Trigger | `push` to `main` |
| Started | 2026-12-05T22:04:59Z |
| Workflow conclusion | **failure** |

## Job results

| Job | Conclusion | Typecheck | Test / drift step | Notes |
| --- | --- | --- | --- | --- |
| `inventory drift` | **failure** | n/a | **failure** — Check inventory drift | No `vars.XBOX_CLI_PATH`; drift checker cannot run on default hosted runners. |
| `test (ubuntu-latest, Node 20)` | **failure** | pass | **failure** — Test | Performance budget: audit append p99 over 50 iterations exceeded 10 ms. |
| `test (ubuntu-latest, Node 26)` | **failure** | pass | **failure** — Test | Same performance failure (`test/performance.test.ts:84`). |
| `test (macos-latest, Node 20)` | **failure** | pass | **failure** — Test | Same performance failure (`test/performance.test.ts:84`, ~10.28 ms p99). |
| `test (macos-latest, Node 26)` | **failure** | pass | **failure** — Test | Same performance failure. |
| `test (windows-latest, Node 20)` | **failure** | pass | **failure** — Test (Git Bash, MSYS_NO_PATHCONV=1) | Windows state storage guard + mock runner assertions (see logs below). Regular `Test` step skipped on Windows. |
| `test (windows-latest, Node 26)` | **failure** | pass | **failure** — Test (Git Bash, MSYS_NO_PATHCONV=1) | Same as Windows Node 20. |

**Lint:** No `npm run lint` script in `package.json` (not a separate CI job; typecheck via `npx tsc -p tsconfig.json`).

## Failing job log excerpts

### `inventory drift`

```
##[error]Drift check requires an absolute path to the installed xbox executable (repository variable XBOX_CLI_PATH on a runner that has the CLI). Cannot run on default GitHub-hosted runners without that setup.
##[error]Process completed with exit code 1.
```

### `test (ubuntu-latest, Node 26)` — Test

```
FAIL test/performance.test.ts > MAIN_PLAN §9.J performance > appends an audit event in under 10 ms (p99 over 50 iterations)
AssertionError: expected 10.997124999999983 to be less than 10
 ❯ test/performance.test.ts:84:17
```

### `test (ubuntu-latest, Node 20)` — Test

```
AssertionError: expected 20.231859000000043 to be less than 10
 ❯ test/performance.test.ts:84:17
```

### `test (macos-latest, Node 26)` — Test

```
AssertionError: expected 10.279749999999979 to be less than 10
 ❯ test/performance.test.ts:84:17
```

### `test (windows-latest, Node 20)` — Test (Git Bash, MSYS_NO_PATHCONV=1)

Representative failures (full log: job URL above):

```
Error: State storage is disabled on Windows until owner-only ACL and directory durability checks are available.
 ❯ assertPrivateDirectory src/store.ts:65:43
 ❯ test/audit.test.ts (multiple cases)

AssertionError: expected { exitCode: null, stdout: '', … } to match object { exitCode: 0, outcome: 'SUCCEEDED', … }
 ❯ test/runner.test.ts:16:20 (and additional runner.test.ts cases)
```

## Section 9.G matrix — NOT RUN (no in-repo fixtures / workflow scope)

Per comments in `.github/workflows/ci.yml` and MAIN_PLAN §9.G:

| Case | Status |
| --- | --- |
| Windows `.cmd` argument quoting regression tests | **NOT RUN** (not implemented in workflow) |
| Checkout or tests from a path containing spaces | **NOT RUN** (not implemented in workflow) |
| Drift against installed Xbox CLI on hosted runners | **NOT RUN** (requires self-hosted runner + `XBOX_CLI_PATH`) |

## Section 9.G / §10 CI evidence

- **Matrix executed on GitHub:** Windows, macOS, Linux × Node 20 and 26 — **yes** (all jobs started).
- **MSYS_NO_PATHCONV on Windows Git Bash:** **yes** (Windows jobs ran `npm test` under `shell: bash` with `MSYS_NO_PATHCONV=1`).
- **Green matrix:** **no** — workflow conclusion `failure` (see table above).