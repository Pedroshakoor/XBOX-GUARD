#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, stderr } from 'node:process';
import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { runDoctor } from './doctor.js';
import { appendAuditLocked, verifyAudit } from './audit.js';
import { createGuard, parseCliVersion } from './guard.js';
import { inventoryVersionMismatchMessage, loadInventory } from './policy.js';
import { runXbox } from './runner.js';
import { redactArgs, redactText } from './redact.js';
import { approvalMac, canonicalJson, initStateDir, listPlans, openStateDir, readKey, readPlan, withWriteLock, writePlan } from './store.js';
import type { PlanRecord } from './store.js';

interface CliOutput { stdout: { write(text: string): unknown }; stderr: { write(text: string): unknown } }
interface ParsedCli { command?: string; args: string[]; stateDir: string; executable?: string; includeAuth: boolean; includeContext: boolean; checkInventory: boolean }

const TERMINAL_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const allowedCommands = new Set(['init', 'doctor', 'list', 'show', 'approve', 'deny', 'verify-audit', 'verify', 'resolve']);

function terminalSafe(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(TERMINAL_CONTROLS, (character) => `\\u${character.codePointAt(0)!.toString(16).padStart(4, '0')}`);
  if (Array.isArray(value)) return value.map(terminalSafe);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, terminalSafe(item)]));
  return value;
}

function printJson(out: CliOutput['stdout'], value: unknown): void { out.write(`${JSON.stringify(terminalSafe(value), null, 2)}\n`); }
function printError(out: CliOutput['stderr'], message: string): void { out.write(`Error: ${String(terminalSafe(message))}\n`); }
function stateSummary(plan: PlanRecord): Record<string, unknown> {
  if (!Array.isArray(plan.argv) || canonicalJson(redactArgs(plan.argv)) !== canonicalJson(plan.argv)) throw new Error('Plan argv contains data that cannot be safely displayed.');
  return {
    plan_id: plan.plan_id, state: plan.state, tier: plan.tier, target: plan.target,
    argv: plan.argv, preview: plan.preview, expires_at: plan.expires_at,
    reasons: plan.reasons, ...(plan.verify_read ? { verify_read: plan.verify_read } : {}),
    ...(highRisk(plan) ? { confirmation_target: targetChallenge(plan) } : {}),
    ...(plan.outcome_reason ? { outcome_reason: redactText(String(plan.outcome_reason)) } : {}),
  };
}

function parseCli(argv: string[]): ParsedCli {
  const parsed = parseArgs({
    args: argv,
    options: {
      xbox: { type: 'string' }, 'state-dir': { type: 'string' },
      'include-auth': { type: 'boolean' }, 'include-context': { type: 'boolean' }, 'check-inventory': { type: 'boolean' },
    },
    allowPositionals: true,
    strict: true,
  });
  const [command, ...args] = parsed.positionals;
  const stateDir = parsed.values['state-dir'] ?? process.env.XBOX_GUARD_STATE_DIR ?? join(homedir(), '.xbox-guard');
  const executable = parsed.values.xbox ?? process.env.XBOX_EXECUTABLE;
  if (!isAbsolute(stateDir)) throw new Error('State directory must be an absolute path.');
  if (executable !== undefined && !isAbsolute(executable)) throw new Error('Xbox executable must be an absolute path.');
  return {
    ...(command ? { command } : {}), args, stateDir, ...(executable ? { executable } : {}),
    includeAuth: parsed.values['include-auth'] ?? false,
    includeContext: parsed.values['include-context'] ?? false,
    checkInventory: parsed.values['check-inventory'] ?? false,
  };
}

function requireArgs(args: string[], count: number, usage: string): void {
  if (args.length !== count || args.some((arg) => !arg)) throw new Error(`Usage: sandbox-change-guard ${usage}`);
}

function requireTerminal(): void {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('This command requires a real interactive terminal on stdin and stdout.');
}

async function prompt(text: string): Promise<string> {
  const readline = createInterface({ input: stdin, output: stdout });
  try { return await readline.question(String(terminalSafe(text))); } finally { readline.close(); }
}

function highRisk(plan: PlanRecord): boolean { return plan.tier === 'WRITE_PROD' || plan.tier === 'DESTRUCTIVE' || plan.tier === 'LOCAL_PRIVILEGED'; }
function targetChallenge(plan: PlanRecord): string {
  const targets = Array.isArray(plan.target) ? plan.target as Array<{ kind: string; value: string }> : [];
  const target = targets.filter((item) => item.kind !== 'source-sandbox').map((item) => `${item.kind}=${item.value}`).sort().join(' ');
  return target || (Array.isArray(plan.command_path) ? (plan.command_path as string[]).join(' ') : String(plan.tier));
}

async function approve(stateDir: string, id: string, out: CliOutput['stdout']): Promise<void> {
  requireTerminal();
  const store = await openStateDir(stateDir);
  const plan = await readPlan(stateDir, id);
  if (plan.state !== 'PROPOSED') throw new Error(`Plan cannot be approved from ${plan.state}.`);
  if (!Number.isFinite(Date.parse(plan.expires_at)) || Date.parse(plan.expires_at) <= Date.now()) throw new Error('Plan has expired; create a new plan.');
  const audit = await verifyAudit(stateDir);
  if (!audit.valid) throw new Error(`Audit verification failed: ${audit.error}`);
  printJson(out, stateSummary(plan));
  const expected = highRisk(plan) ? targetChallenge(plan) : `yes ${id.slice(-4)}`;
  const description = highRisk(plan)
    ? `Type the exact canonical target shown (without quotes): ${expected}`
    : `Type exactly: ${expected}`;
  if (await prompt(description) !== expected) throw new Error('Approval confirmation did not match.');
  await withWriteLock(stateDir, async () => {
    const current = await readPlan(stateDir, id);
    if (current.mac !== plan.mac || current.state !== 'PROPOSED') throw new Error('Plan changed after it was displayed; review the current plan again.');
    if (Date.parse(current.expires_at) <= Date.now()) throw new Error('Plan expired while awaiting confirmation.');
    const currentAudit = await verifyAudit(stateDir);
    if (!currentAudit.valid) throw new Error(`Audit verification failed: ${currentAudit.error}`);
    const approved = await writePlan(stateDir, { ...current, state: 'APPROVED', approval_mac: approvalMac(store.key, current), approval_method: 'human-terminal' });
    await appendAuditLocked(stateDir, { event: 'plan_approved', plan_id: id, argv: approved.argv, tier: approved.tier });
  });
  out.write(`Approved ${id}\n`);
}

async function deny(stateDir: string, id: string, out: CliOutput['stdout']): Promise<void> {
  requireTerminal();
  const plan = await readPlan(stateDir, id);
  if (plan.state !== 'PROPOSED') throw new Error(`Plan cannot be denied from ${plan.state}.`);
  printJson(out, stateSummary(plan));
  const expected = `deny ${id.slice(-4)}`;
  if (await prompt(`Type exactly: ${expected}`) !== expected) throw new Error('Denial confirmation did not match.');
  await withWriteLock(stateDir, async () => {
    const current = await readPlan(stateDir, id);
    if (current.mac !== plan.mac || current.state !== 'PROPOSED') throw new Error('Plan changed after it was displayed; review the current plan again.');
    const audit = await verifyAudit(stateDir);
    if (!audit.valid) throw new Error(`Audit verification failed: ${audit.error}`);
    const denied = await writePlan(stateDir, { ...current, state: 'DENIED', denied_at: new Date().toISOString(), denied_by: 'human-terminal' });
    await appendAuditLocked(stateDir, { event: 'plan_denied', plan_id: id, argv: denied.argv, tier: denied.tier });
  });
  out.write(`Denied ${id}\n`);
}

async function resolveUnknown(stateDir: string, id: string, out: CliOutput['stdout']): Promise<void> {
  requireTerminal();
  const plan = await readPlan(stateDir, id);
  if (plan.state !== 'UNKNOWN_OUTCOME') throw new Error(`Plan cannot be resolved from ${plan.state}.`);
  printJson(out, stateSummary(plan));
  const resolution = await prompt('After reviewing the verification read, type exactly SUCCEEDED or FAILED:');
  if (resolution !== 'SUCCEEDED' && resolution !== 'FAILED') throw new Error('Resolution must be exactly SUCCEEDED or FAILED.');
  const evidence = await prompt('Briefly record the human evidence for this resolution:');
  if (!evidence.trim() || evidence.length > 2000) throw new Error('Resolution evidence must contain 1 to 2000 characters.');
  const expected = `resolve ${id.slice(-4)} ${resolution.toLowerCase()}`;
  if (await prompt(`Type exactly: ${expected}`) !== expected) throw new Error('Resolution confirmation did not match.');
  const store = await openStateDir(stateDir);
  await withWriteLock(stateDir, async () => {
    const current = await readPlan(stateDir, id);
    if (current.mac !== plan.mac || current.state !== 'UNKNOWN_OUTCOME') throw new Error('Plan changed after it was displayed; review it again.');
    const audit = await verifyAudit(stateDir);
    if (!audit.valid) throw new Error(`Audit verification failed: ${audit.error}`);
    const resolved = await writePlan(stateDir, { ...current, state: resolution, resolved_by: 'human-terminal', resolution_evidence: redactText(evidence), resolved_at: new Date().toISOString() });
    await appendAuditLocked(stateDir, { event: 'human_resolved_unknown', plan_id: id, tier: resolved.tier, resolution, evidence: redactText(evidence) });
  });
  out.write(`Resolved ${id} as ${resolution}\n`);
}

export async function runCli(argv = process.argv.slice(2), output: CliOutput = { stdout, stderr }): Promise<number> {
  try {
    const parsed = parseCli(argv);
    if (!parsed.command || parsed.command === 'help' || parsed.command === '--help') {
      output.stdout.write('Usage: sandbox-change-guard [--state-dir <absolute-path>] [--xbox <absolute-path>] <init|doctor|list|show|approve|deny|verify|verify-audit|resolve>\n');
      return 0;
    }
    if (!allowedCommands.has(parsed.command)) throw new Error(`Unknown command: ${parsed.command}`);
    switch (parsed.command) {
      case 'init': {
        requireArgs(parsed.args, 0, 'init');
        let initPolicy: unknown | undefined;
        if (parsed.executable) {
          const probe = await runXbox({
            executable: parsed.executable,
            argv: ['--version'],
            operation: 'read',
            timeoutMs: 10_000,
            maxOutputBytes: 4096,
          });
          const cliVersion = parseCliVersion(probe.stdout);
          if (probe.outcome !== 'SUCCEEDED' || probe.truncated || !cliVersion) {
            throw new Error('Configured Xbox executable version could not be determined.');
          }
          try {
            loadInventory(cliVersion);
          } catch {
            throw new Error(inventoryVersionMismatchMessage(cliVersion));
          }
          initPolicy = {
            schemaVersion: 1,
            cliVersion,
            allowedSellers: [],
            allowedTitleIds: [],
            allowedPlayFabTitleIds: [],
            allowedStoreIds: [],
            allowedSandboxes: [],
            verifiedNonprodSandboxes: [],
            autoApprove: [],
            timeouts: { commandMs: 30_000 },
            outputCapBytes: 100_000,
          };
        }
        const store = initPolicy !== undefined
          ? await initStateDir(parsed.stateDir, initPolicy)
          : await initStateDir(parsed.stateDir);
        printJson(output.stdout, { initialized: true, state_dir: store.dir, policy: store.policy });
        return 0;
      }
      case 'doctor': {
        requireArgs(parsed.args, 0, 'doctor');
        const report = await runDoctor({ stateDir: parsed.stateDir, ...(parsed.executable ? { executable: parsed.executable } : {}), ...(parsed.includeAuth ? { includeAuth: true } : {}), ...(parsed.includeContext ? { includeContext: true } : {}), ...(parsed.checkInventory ? { checkInventory: true } : {}) });
        printJson(output.stdout, report);
        const cliStatus = (report.cli as { status?: string } | undefined)?.status;
        if (cliStatus === 'unconfigured' || cliStatus === 'not_found' || cliStatus === 'unsupported_or_unavailable') return 1;
        return 0;
      }
      case 'list': {
        requireArgs(parsed.args, 0, 'list');
        await openStateDir(parsed.stateDir);
        const plans = await listPlans(parsed.stateDir);
        printJson(output.stdout, plans.map((plan) => ({ plan_id: plan.plan_id, state: plan.state, tier: plan.tier, target: plan.target, expires_at: plan.expires_at })));
        return 0;
      }
      case 'show': {
        requireArgs(parsed.args, 1, 'show <plan_id>');
        await openStateDir(parsed.stateDir);
        printJson(output.stdout, stateSummary(await readPlan(parsed.stateDir, parsed.args[0]!)));
        return 0;
      }
      case 'approve': {
        requireArgs(parsed.args, 1, 'approve <plan_id>');
        await approve(parsed.stateDir, parsed.args[0]!, output.stdout);
        return 0;
      }
      case 'deny': {
        requireArgs(parsed.args, 1, 'deny <plan_id>');
        await deny(parsed.stateDir, parsed.args[0]!, output.stdout);
        return 0;
      }
      case 'resolve': {
        requireArgs(parsed.args, 1, 'resolve <plan_id>');
        await resolveUnknown(parsed.stateDir, parsed.args[0]!, output.stdout);
        return 0;
      }
      case 'verify': {
        requireArgs(parsed.args, 1, 'verify <plan_id>');
        if (!parsed.executable) throw new Error('Set XBOX_EXECUTABLE or pass --xbox <absolute-path> to run a verification read.');
        const guard = await createGuard({ stateDir: parsed.stateDir, executable: parsed.executable });
        printJson(output.stdout, await guard.verifyUnknown(parsed.args[0]!));
        return 0;
      }
      case 'verify-audit': {
        requireArgs(parsed.args, 0, 'verify-audit');
        await openStateDir(parsed.stateDir);
        const audit = await withWriteLock(parsed.stateDir, () => verifyAudit(parsed.stateDir), 10_000);
        printJson(output.stdout, audit);
        return audit.valid ? 0 : 1;
      }
    }
  } catch (error) {
    printError(output.stderr, error instanceof Error ? error.message : String(error));
    return 1;
  }
  return 1;
}

function cliEntryMatched(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

if (cliEntryMatched()) {
  runCli().then((code) => { process.exitCode = code; }).catch((error: unknown) => {
    stderr.write(`Error: ${String(terminalSafe(error instanceof Error ? error.message : error))}\n`);
    process.exitCode = 1;
  });
}
