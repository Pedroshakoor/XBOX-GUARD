# Draft for github.com/xbox/cli

**Do not post this.** Draft feedback for the upstream Xbox CLI team. It is not an issue, a discussion, or a comment on the Xbox CLI repository until a maintainer chooses to file one.

Observed against Xbox CLI **0.7.1** Help as inventoried in `inventory/commands.0.7.1.json` on 2026-12-06.

## `--confirm` is not human approval

`playtest create` and `playtest publish` accept `--confirm` and `--yes` on the command line. A process that can start the CLI can pass those flags itself. The flag does not show that a person approved the command separately from the caller. Xbox Guard refuses those flags from the agent and records approval only from a human terminal. A CLI-level distinction between a person and the calling process would make that wrapper unnecessary for the approval step.

## `playtest create` has no sandbox selector

The inventoried flags select a seller and a store or title. There is no sandbox flag. A caller cannot point this command at a named non-production sandbox from the command line. That blocked a guarded create/verify/delete smoke against a disposable sandbox.

## `--dry-run`

The inventoried playtest publish and create commands do not expose a dry-run flag. A dry run that changes nothing and still returns the same JSON shape as a real publish would let a guard and a person review the effect before a write.
