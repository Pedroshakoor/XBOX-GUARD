# CI run log (section 9.G execution)

## Latest completed run

| Field | Value |
| --- | --- |
| Commit | `a6789c3` (init pins the probed Xbox CLI version) |
| Run | https://github.com/Pedroshakoor/XBOX-GUARD/actions/runs/47579452896 |
| Conclusion | **failure** |
| inventory drift | **success** (hosted runner has no Xbox CLI; the job exits 0 with a notice when `vars.XBOX_CLI_PATH` is empty) |
| `test (ubuntu-latest, Node 26)` | **success** |
| `test (ubuntu-latest, Node 20)` | **failure** — audit append p99 **17.8 ms** (limit 10 ms) |
| `test (macos-latest, Node 20)` | **failure** — audit append p99 **17.2 ms** |
| `test (macos-latest, Node 26)` | **failure** — audit append p99 **40.8 ms** |
| `test (windows-latest, Node 20)` | **failure** — audit append p99 **77.2 ms** |
| `test (windows-latest, Node 26)` | **failure** — audit append p99 **85.6 ms** |

Those five failures were the 10 ms audit-append assertion only. `file.sync()` on each JSONL line stayed in place. Windows `.cmd` quoting, the state ACL check, and the 50-read MCP test did not fail on this run. A live drift check against an installed Xbox CLI on the hosted runner was **not run**.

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