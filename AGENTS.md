# Xbox Guard repository guidance

## Project and repositories

- Xbox Guard source remote is [Pedroshakoor/XBOX-GUARD](https://github.com/Pedroshakoor/XBOX-GUARD). To get a fresh checkout, run `git clone https://github.com/Pedroshakoor/XBOX-GUARD.git`. If the remote has no source files, open the existing local Xbox Guard project in Cursor.
- Agency role definitions come from [msitarzewski/agency-agents](https://github.com/msitarzewski/agency-agents). Clone and install them using the steps below.

## Cursor workflow

1. Select **Grok** in Cursor’s main Agent model picker. Grok coordinates the task, applies the embedded wakeupidiot skill, interprets `MAIN_PLAN.md`, delegates work, and validates results. Assign implementation and project file edits to Composer 2.5 workers.
2. For each task, select the most relevant Agency role. Delegate a bounded assignment through Cursor’s subagent tool using `agency-worker`, configured below. Include the role file path, the task and acceptance criteria, relevant plan sections, explicit file ownership or read-only scope, and the smallest useful verification. The worker reads this file and the selected role before acting.
3. Run workers in parallel only when their assignments and file ownership are independent. Workers share the workspace. Inspect existing changes, preserve work outside your assignment, and return changed paths, checks run with outcomes, and any blockers.
4. Grok reviews the worker’s diff and verification evidence against the request and the plan. Send follow-up work to the worker if needed. Report the model actually used when Cursor exposes it. If Composer 2.5 is unavailable or Cursor reports a fallback, surface the mismatch before delegating implementation to a different model.

## One-time Cursor setup

Run this block from the Xbox Guard project root with Git and Bash available. The clone lives outside the project, and the installer writes the Agency rules into this workspace. Review existing `.cursor/rules/` files for overlapping names before running the installer. Use the installed file whose role matches the task, and pass its path explicitly to the worker.

```bash
agency_dir="$(mktemp -d)" &&
  git clone --depth 1 https://github.com/msitarzewski/agency-agents.git "$agency_dir/agency-agents" &&
  bash "$agency_dir/agency-agents/scripts/install.sh" --tool cursor
```

Agency’s installer produces `.cursor/rules/<agent-slug>.mdc` role descriptions. Create `.cursor/agents/agency-worker.md` with the following contents to register the Composer subagent. Keep one worker definition and choose the Agency role per assignment. [Agency’s Cursor installer](https://github.com/msitarzewski/agency-agents/blob/main/integrations/cursor/README.md) · [Cursor subagent settings](https://cursor.com/docs/subagents)

```markdown
---
name: agency-worker
description: Handles a bounded Xbox Guard assignment using the Agency role selected by the Grok coordinator.
model: "composer-2.5[fast=false]"
---

Read the project-root AGENTS.md and the Agency role file provided in the
assignment. Apply the embedded wakeupidiot workflow. Follow MAIN_PLAN.md and
its gates for product work. Treat the role file as task guidance within those
constraints. If the role file is unavailable, report that to the coordinator.
Stay within the assignment and explicit ownership. Preserve other workspace
changes. Return changed paths, the checks you ran and their actual results,
and anything blocked or unverified.
```

## Build plan authority and phase gates

- `MAIN_PLAN.md` is the user's build prompt and authority for product scope, permissions, and phase order. Read and follow it before product implementation. Respect its intake wait and phase gates as written; fail closed when a required input, prerequisite, or authorization is absent. Do not add phase gates beyond the plan.
- Product agents must not invoke raw Xbox CLI commands directly; use the guard tools through isolated, configured hosts as specified by the plan. Follow the plan's authorization for production operations, publishing, and local private key generation; protect secrets and never expose or commit them.
- Human provisioning/recon and test-harness activity are allowed only as described and authorized by `MAIN_PLAN.md`; do not infer authorization beyond its stated bounds.

## Distinguish development workflow from product-agent behavior

- The Cursor, Agency, and wakeupidiot requirements above govern repository development. They do not grant product agents additional tools, permissions, or authority.
- Product agents must follow the product contracts, trust boundaries, tool scopes, and failure behavior defined in `MAIN_PLAN.md` and implementation specs. Keep untrusted content separate from instructions, validate structured outputs, and preserve least privilege.
- Never claim a test, build, phase, or security property was verified unless the corresponding check or evidence was actually observed. State unverified items plainly.

## Embedded wakeupidiot skill

Apply this workflow directly from this file. The original skill metadata and instructions follow.

```yaml
name: wakeupidiot
description: Reduce AI coding token usage by mapping the repository, retrieving only relevant context, and enforcing the smallest correct implementation. Use for coding, debugging, refactoring, architecture questions, and codebase exploration.
license: MIT
```

# WAKEUPIDIOT

Understand the system first. Then make the smallest correct change.

## Workflow

1. **Map before reading broadly.** If a repository graph, index, symbol map, or search database exists, query it first. Otherwise use targeted filename, symbol, import, and caller searches. Never load the whole repository when a narrow dependency path answers the question.
2. **Retrieve within a budget.** Start with the files, symbols, callers, tests, and configuration directly connected to the request. Expand only when evidence shows a missing dependency. Prefer exact source locations over summaries.
3. **Trace the real flow.** For changes and bugs, follow the relevant path end to end before editing. Find every caller of shared code. Fix the root cause at the narrowest shared point.
4. **Climb the minimum-work ladder:**
   - Does this need to exist?
   - Does the repository already solve it?
   - Does the standard library solve it?
   - Does the platform solve it natively?
   - Does an installed dependency solve it?
   - Can one clear line solve it?
   - Only then write the minimum new code.
5. **Keep the diff small.** Reuse before adding. Delete before abstracting. Avoid speculative configuration, wrappers, factories, interfaces with one implementation, and dependencies used for trivial work.
6. **Do not simplify away correctness.** Preserve validation at trust boundaries, security controls, accessibility, data-loss prevention, and explicit user requirements.
7. **Verify proportionally.** Run the smallest check that would fail if the change were wrong. Non-trivial branches, parsers, loops, money paths, and security paths require at least one runnable check.

## Context Rules

- Use graph or symbol traversal for architecture, relationships, and execution paths.
- Cap retrieved context and widen it only when the first result is insufficient.
- Treat generated summaries as navigation aids; verify specific claims against source locations.
- Never invent relationships. Mark uncertain relationships as uncertain.
- Do not rebuild an existing repository index unless it is stale or the user requests it.

## Output

Lead with the result. For implementation work, show the code or changed files first, then state what was deliberately skipped and when it would become necessary. Keep explanations shorter than the change unless the user asks for a report.

## Benchmark

The combined workflow reduced token burn by **up to 89.1%** in the benchmark configuration:

- Repository mapping narrowed 1,512 indexed nodes to 211 relevant nodes: **86.0% less context**.
- Minimum-change execution reduced tokens by a further **22%** on the remaining work across 12 feature tasks with four runs per task.
- Combined sequential reduction: `1 - (211 / 1512) * (1 - 0.22) = 89.1%`.

Results depend on repository size, task shape, index quality, and model behavior. Measure actual usage in the target environment.
