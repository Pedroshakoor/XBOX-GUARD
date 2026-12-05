# Phase 0 recon and viability

**Date:** 2026-12-03  
**Result:** Phase 0 / Gate 0 is complete: all three reports have been installed and validated. A directly relevant competitor exists, but its inspected implementation does not provide the guard-owned, model-independent approval or tamper-evident audit required by this plan. The Phase 0 stop criterion is not triggered on reviewed evidence. Phase 1 inventory work is underway separately; this report records Phase 0 findings only.

## Scope and method

A bounded search was run on 2026-12-03 across GitHub, npm, the official MCP Registry, and MCP directories, using terms including `Xbox CLI MCP`, `xbox-cli-mcp`, `xbox CLI guard`, `Xbox developer CLI MCP`, and `XBOX MCP`. Results were deduplicated by project identity. Search indexes do not provide reliable exhaustive hit counts; the useful finding was one directly relevant third-party CLI wrapper. The official registry was queried directly for `xbox-cli-mcp` and `xbox-guard`. No claim is made that this was a systematic census of every repository or unpublished project.

The local runtime checks reported by the platform worker: macOS 26.7.3 / Darwin 25.6.0, arm64; Node 24.14.0; npm 11.9.0; Git 2.50.1. The `xbox` command was not on the shell PATH. A SHA-256-verified official macOS arm64 v0.6.1 archive was downloaded and extracted in `/private/tmp` only, then used to run `--version`, `--skill`, global Help and selected read-only command Help. No sign-in status was checked; no write command or real service operation was run. Initial sandbox DNS checks failed; subsequent scoped external checks reached GitHub, npm and docs.xbox.com with HTTP 200.

Official Xbox CLI sources were directly retrieved on 2026-12-03: [documentation index](https://docs.xbox.com/llms.txt), [agent use](https://docs.xbox.com/tools/xbox-cli/cli-for-agents.md), [safety](https://docs.xbox.com/tools/xbox-cli/safety.md), [command reference](https://docs.xbox.com/tools/xbox-cli/commands.md), [authentication](https://docs.xbox.com/tools/xbox-cli/authentication.md), [command lifecycle](https://docs.xbox.com/tools/xbox-cli/cli-command-lifecycle.md), [PlayFab API](https://docs.xbox.com/tools/xbox-cli/playfab-api.md), and [known issues](https://docs.xbox.com/tools/xbox-cli/known-issues.md). The `llms.txt` retrieval was capped at 100,000 characters and contained no Xbox CLI entry despite identifying 8,532 pages; the direct pages resolved. CLI documentation still changes with the technical preview.

The official release page identifies v0.6.1 as released 2026-12-02: [Xbox CLI releases](https://github.com/xbox/cli/releases). The official repository describes the CLI as MIT-licensed: [xbox/cli](https://github.com/xbox/cli). The MIT license permits use, copying, modification and distribution subject to its conditions, but grants no trademark rights. No CLI-specific term prohibiting third-party wrapping was found in the reviewed materials. Service-specific terms and conditions for Xbox/Partner Center/PlayFab have not been reviewed in full; this recon is not a legal opinion.

The platform check reports Node v26.14.0 as current LTS using [official Node downloads](https://nodejs.org/en/download), while this machine has Node 24.14.0. The current MCP TypeScript package/API reported by the platform check is `@modelcontextprotocol/sdk` v1.32.2; check current package metadata again when implementation begins. The official [MCP Registry publishing quickstart](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx) and [npm trusted publishing guidance](https://docs.npmjs.com/trusted-publishers/) are the publishing references. MCP tool annotations are client hints, not enforced approvals; elicitation is negotiated and does not itself create an independent approval channel.

The local `/Users/pedro/Desktop/xbox` folder contains `AGENTS.md` and `MAIN_PLAN.md`, with no `.git` checkout. The linked GitHub repository [`Pedroshakoor/XBOX-GUARD`](https://github.com/Pedroshakoor/XBOX-GUARD) was confirmed to exist and be empty during the platform check. npm returned E404 at check time for `xbox-guard`, `sandbox-sentry`, and `sandbox-change-guard`; these are availability observations, not reservations. The competitor package is directly published as [`xbox-cli-mcp`](https://www.npmjs.com/package/xbox-cli-mcp), latest observed v0.1.2. The official registry query lists three active versions of it and zero results for `xbox-guard`: [competitor query](https://registry.modelcontextprotocol.io/v0.1/servers?search=xbox-cli-mcp), [xbox-guard query](https://registry.modelcontextprotocol.io/v0.1/servers?search=xbox-guard).

## Competition finding

The strongest competitor is [`xbox-cli-mcp`](https://www.npmjs.com/package/xbox-cli-mcp), a published MCP server wrapping Microsoft's Xbox developer CLI. Its source was reviewed at pinned Git commit [`ee69ac9474ad960078d68b23a6a67daf2d79bad6`](https://github.com/zydziupolska-cmyk/xbox-cli-mcp/tree/ee69ac9474ad960078d68b23a6a67daf2d79bad6). The project has three active official-registry versions (0.1.0, 0.1.1, 0.1.2).

**Verified overlap:** it defaults to read-only, exposes separate read/change tools, classifies commands, gates irreversible commands behind `full` mode and writes JSONL change logs. This is a substantial competitor and rules out presenting a generic tiered Xbox CLI MCP bridge with a basic change log as novel.

**Approval limitation:** the change handler relies on the MCP caller's `confirm: true` boolean and instructions asking the model to seek user approval. It converts that boolean to the CLI's `--confirm` flag. There is no guard-owned authenticated human approval channel, independent approval token, pending-plan state or out-of-band confirmation. Host tool annotations can prompt a human in a supporting client, but they are hints and client-dependent. The model can supply the boolean itself. See the [pinned change handler](https://github.com/zydziupolska-cmyk/xbox-cli-mcp/blob/ee69ac9474ad960078d68b23a6a67daf2d79bad6/src/server.ts#L300-L340) and [MCP tool-annotation semantics](https://modelcontextprotocol.io/specification/2025-06-18/server/tools).

**Audit limitation:** the competitor appends ordinary timestamped JSONL records; the reviewed code shows no HMAC/hash chain, signature or tamper check. It also catches and suppresses audit-write errors, allowing the command to proceed. See the [pinned runner implementation](https://github.com/zydziupolska-cmyk/xbox-cli-mcp/blob/ee69ac9474ad960078d68b23a6a67daf2d79bad6/src/runner.ts#L132-L158). The access modes are enforced in server logic; see [pinned mode checks](https://github.com/zydziupolska-cmyk/xbox-cli-mcp/blob/ee69ac9474ad960078d68b23a6a67daf2d79bad6/src/safety.ts#L176-L217).

**Stop criterion:** MAIN_PLAN §8.3 calls for a stop if a third party already ships equivalent enforcement (tiering plus approval plus audit). On the reviewed source, the first and third elements exist, but the approval element is a caller-supplied boolean/client hint, not independent human authorization. Therefore this exact stop criterion is **NOT TRIGGERED** by available evidence. This conclusion does not certify the competitor as secure; it narrows the differentiation to server-enforced approval, pinned plans/targets and integrity-protected audit, all of which still need implementation and testing. No runtime tests were run against the competitor.

## Name and legal viability

Microsoft's [official Trademark and Brand Guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks) allow truthful compatibility/interoperability references where they do not imply affiliation, but state that Microsoft Brand Assets should not be used in the name of a product, service, app, domain or other offering without written license/express permission. Logos and designs require express license. A disclaimer does not itself authorize a mark in a product name.

The working publish/package name is **`sandbox-change-guard`**, which returned E404 at the npm registry check. This is an availability observation only; it is not reserved. Keep Xbox/Microsoft marks out of the product/package name and any logo. If needed, use a truthful, subordinate compatibility reference and a non-affiliation/trademark notice after reviewing the final copy. This is a reading of published guidance, not legal advice or a legal guarantee.

## Xbox CLI facts requiring Phase 1 treatment

The current official safety and command documents include destructive operations that do not uniformly require `--confirm`. They describe broader title/account configuration scopes and cross-sandbox global-storage deletion. `playfab title-data delete` and player-data deletion are destructive but do not use the CLI's `--confirm` flag. Conversely, `playfab api` read classification is limited to Get/List/Search operations; Delete/Shutdown require confirmation. These are cues for command inventory and tiering in Phase 1, not an exhaustive inventory here. The prior plan's static list of confirmations must not be treated as complete or current.

## Evidence table

| Source | Type | Weight | Limits |
|---|---|---:|---|
| Pinned `xbox-cli-mcp` source files | Primary implementation | High for inspected paths | No competitor runtime test; conclusions limited to cited paths |
| npm package and official MCP Registry records | First-party package/registry metadata | High for publication/version observations | Does not verify security properties |
| Xbox CLI docs and official GitHub releases | Primary documentation/release artifacts | High for documented CLI behavior/version | Technical preview; behavior may change |
| Microsoft trademark guidance | Official published policy | High for stated guidance | Not a legal determination for any specific name |
| npm E404 availability checks | Registry response | High for that timestamp only | Does not reserve the package name |
