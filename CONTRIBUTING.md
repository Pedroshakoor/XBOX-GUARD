# Contributing

Thank you for helping improve **sandbox-change-guard**. This project is unofficial and not affiliated with or endorsed by Microsoft.

## Before you start

- Read the [README](./README.md) for scope and the approval model.
- Read [SECURITY.md](./SECURITY.md) for trust boundaries—do not expand agent authority beyond the six MCP tools.
- Read [docs/architecture.md](./docs/architecture.md) for plan states and fail-closed behavior.
- Do not commit secrets, credentials, or private keys. Do not run production writes in a PR unless a maintainer explicitly authorizes a scoped test target.

## Development

1. **Node.js 20+** (`package.json` `engines`).
2. `npm install`
3. `npm run build`
4. `npm test` — keep the suite green for your change.

Design bias: **fail closed**—unknown commands, ambiguous targets, version mismatch, and policy violations should block rather than guess.

## Pull requests

- Keep diffs focused; match existing TypeScript style in `src/`.
- Update user-facing docs when behavior or the threat model changes.
- Say what you did **not** run (real CLI writes, adversarial evals, clean-machine install) when it matters for the change.

## Tests and evidence

Gate summaries and honest gaps live in [docs/test-report.md](./docs/test-report.md). Link or update that file when your change affects release readiness.

## Security

See [SECURITY.md](./SECURITY.md) for the threat model and vulnerability reporting.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).