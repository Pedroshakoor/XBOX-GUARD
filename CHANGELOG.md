# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Command inventory and PlayFab metadata for Xbox developer CLI **0.7.1** (`inventory/commands.0.7.1.json` and companion files). **0.6.1** remains the default seed for `init` and mock-based tests.

### Changed

- Classify `auth status` as **READ** on the 0.7.1 inventory (signed-out status without title pins).

### Known gaps

- Real-CLI guarded write / verify / delete: **not run** (CLI signed out during smoke; see `docs/real-cli-smoke.md`).
- Adversarial agent evals: **not scored** (see `docs/evals.md`).
- Audit append p99 **&lt;10 ms**: often missed when durable `fsync` is enabled (see `docs/test-report.md`).

## [0.1.0] - 2026-12-06

### Added

- npm package `sandbox-change-guard` with human CLI (`sandbox-change-guard`) and stdio MCP server (`sandbox-change-guard-mcp`).
- MCP tools: `xbox_doctor`, `xbox_read`, `xbox_plan`, `xbox_execute`, `xbox_plan_status`, `xbox_audit_tail`.
- Human-only approval flow (`approve`, `deny`, `resolve`) on a real TTY.
- Risk-tier classification and plan/execute workflow with tamper-evident audit log.
- Command inventory pinned to Xbox developer CLI **0.6.1** compatibility target.

### Documentation

- Threat model and host-hardening guidance; MCP Inspector protocol evidence in `docs/inspector-gate.md`.
- Adversarial eval protocol in `docs/evals.md`.

[Unreleased]: https://github.com/Pedroshakoor/XBOX-GUARD/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Pedroshakoor/XBOX-GUARD/releases/tag/v0.1.0