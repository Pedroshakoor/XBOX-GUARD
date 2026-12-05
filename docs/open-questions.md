# Open questions

## Runtime / authorization

1. Is the Xbox CLI authenticated on this machine, and is a throwaway non-production title/sandbox available? No `auth status` call or account/title inspection was made. Follow MAIN_PLAN §3 default: assume no signed-in CLI and no disposable target until the human says otherwise.
2. Resolve the architecture for independently authenticated human approval before Phase 2: MCP tool annotations are client hints, and a model-supplied `confirm` field is not independent approval.
3. Define target identity pinned into each approved plan (seller/title/sandbox/PlayFab title) and prevent ambient context changes between review and execute.
4. Define audit redaction and fail-closed behavior if durable append or integrity verification fails. Competitor code suppresses audit-write errors; proposed guard should require successful audit persistence before execution.

## Competitor follow-up

5. Re-check `xbox-cli-mcp` source, package and registry at implementation/release time; its package is active and CLI behavior changes rapidly. Current comparison is pinned to commit `ee69ac9474ad960078d68b23a6a67daf2d79bad6`, npm v0.1.2 and registry versions 0.1.0–0.1.2.
6. Maintain the scope already specified in MAIN_PLAN: model-independent approval, target-pinned plans and tamper-evident audit. The competitor changes positioning, but does not require a new user decision under the current §8.3 stop rule.
7. Are `sandbox-change-guard` and the checked alternatives still available when packaging begins? npm E404 checks are only timestamped availability observations; no name was reserved.

## Legal / service terms

8. Review the actual Xbox/Partner Center/PlayFab service terms applicable to the human's account and target before any real service operation. The CLI repository's MIT license allows software use subject to its terms but does not itself resolve service terms or trademark use. No blanket third-party wrapper restriction was found in the reviewed CLI materials; this is not a legal guarantee.
9. Review the final product name, compatibility phrasing, disclaimer and any marketing copy against Microsoft's current trademark guidance before publication. The working name avoids the Xbox mark; no logo use is authorized by this recon.

## Phase 1 / later gates

10. Build a complete inventory from CLI Help and current docs, including additional destructive `playfab` and `xbl` commands, broad title/account scope, and cross-sandbox/global-storage effects. Do not copy forward the plan's static confirmation list as exhaustive.
11. Verify current package metadata, Node LTS, SDK APIs and official registry publication prerequisites again when implementation/publishing begins. Current reports: Node 26.14.0 is LTS; machine has Node 24.14.0; `@modelcontextprotocol/sdk` v1.32.2 was reported current at the Phase 0 check.
12. Do not treat a passing environment/viability recon as a passed test suite, real-CLI write validation, adversarial evaluation, packaging check or publish authorization.
13. The current `playtest create` Help accepts seller selection plus `--store-id` or `--title-id`, but has no sandbox selector. The Phase 4 non-production-sandbox playtest write cycle cannot be scoped as written from this command contract; leave real writes NOT RUN unless a disposable title/package target and its sandbox relationship are independently verified and the user explicitly consents. No sign-in status was checked, so the real write smoke remains NOT RUN; use mocks by default.
