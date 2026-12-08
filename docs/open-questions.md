# Open questions

## Real-CLI and runtime

1. **Disposable target:** CLI **0.7.1** write smoke **PASS** (2026-12-08) on seller **97908180** / store **9P4CLTT00MK9**. No development sandbox was created (`sandbox create` is irreversible). `playtest create` still has no sandbox flag, so that write is classified **WRITE_PROD**.

2. **`playtest create` sandbox scope:** The shipped **0.7.1** inventory lists seller, store, and title selectors for `playtest create` and **no sandbox flag**. Non-production playtest writes cannot be scoped from that command alone. See [xbox-cli-draft.md](./xbox-cli-draft.md).

## Agent evals and release

3. **Adversarial agent evals:** **0 / 100** matrix cells scored. Grok CLI 403 (team credits/spend). Codex ChatGPT catalog has no usable model. Harness `--runtime agent` / `--runtime codex` ready. See [evals.md](./evals.md).

4. **npm publish:** **`sandbox-change-guard@0.1.0`** is on the public registry (`latest`) as of 2026-12-08. Placeholder `0.0.0-stage` was the first-publish staging artifact.

## Legal / service terms (unchanged from recon)

5. Review the Xbox/Partner Center/PlayFab service terms applicable to the operator account and target before any real service operation. CLI repository MIT license does not resolve service terms or trademark use. No blanket third-party wrapper restriction was found in reviewed CLI materials; this is not a legal guarantee.

6. Review final product name, compatibility phrasing, disclaimer, and marketing copy against Microsoft's current trademark guidance before publication.