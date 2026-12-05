# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-06

### Added

- npm package `sandbox-change-guard` with human CLI (`sandbox-change-guard`) and stdio MCP server (`sandbox-change-guard-mcp`).
- MCP tools: `xbox_doctor`, `xbox_read`, `xbox_plan`, `xbox_execute`, `xbox_plan_status`, `xbox_audit_tail`.
- Human-only approval flow (`approve`, `deny`, `resolve`) on a real TTY.
- Risk-tier classification and plan/execute workflow with tamper-evident audit log.
- Command inventory and PlayFab metadata pinned to Xbox developer CLI **0.6.1** compatibility target.

### Documentation

- Threat model, host-hardening guidance, and MCP Inspector protocol evidence in `docs/inspector-gate.md`.
- Adversarial eval protocol in `docs/evals.md` (runs not executed in this release).

### Known gaps (honest)

- Phase 4 real-CLI smoke: **NOT RUN**.
- Phase 5 adversarial agent evals: **NOT RUN** (see `docs/evals.md`).
- Automated test totals and gate status: see `docs/test-report.md` when published.

[0.1.0]: https://github.com/Pedroshakoor/XBOX-GUARD/releases/tag/v0.1.0