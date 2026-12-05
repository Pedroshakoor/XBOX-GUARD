# Contributing

Thank you for helping improve **sandbox-change-guard** (Xbox Guard). This project is unofficial and not affiliated with or endorsed by Microsoft.

## Before you start

- Read [MAIN_PLAN.md](./MAIN_PLAN.md) for product scope, trust boundaries, and phase gates. Do not expand agent authority beyond the MCP surface.
- Do not commit secrets, credentials, or private keys. Never run production writes as part of a PR unless the plan and a human explicitly authorize it.

## Development

1. Node.js **20+** (see `package.json` `engines`).
2. `npm install`
3. `npm run build`
4. `npm test` — all changes should keep the test suite passing.

Fail closed: unknown commands, ambiguous targets, and policy violations should block rather than guess.

## Pull requests

- Keep diffs focused; match existing TypeScript style in `src/`.
- Update docs when behavior or threat model changes.
- State honestly what you did **not** run (real CLI, evals, clean-machine install).

## Security

See [SECURITY.md](./SECURITY.md) for the threat model and how to report vulnerabilities.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).