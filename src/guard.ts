import { randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { appendAudit, appendAuditLocked, tailAudit, verifyAudit } from './audit.js';
import { classify, inventoryVersionMismatchMessage, loadInventory, type Classification, type Inventory, type InventoryCommand, type Policy } from './policy.js';
import { redactArgs, redactText } from './redact.js';
import { runXbox, type RunResult } from './runner.js';
import { approvalMac, canonicalArgvHash, canonicalJson, createPlan, listPlans, markInterruptedPlansUnknown, openStateDir, readKey, readPlan, reloadStorePolicy, verifyApproval, withWriteLock, writePlan, type PlanRecord, type Store } from './store.js';

const SYSTEM_FLAGS = ['--no-input', '--output', 'json-compact'];
const TARGET_FLAGS = new Set(['--seller-id', '--title-id', '--playfab-title-id', '--sandbox-id', '--store-id', '--scope']);
const RESOURCE_TARGETS = new Set(['xbox-title', 'playfab-title', 'store', 'sandbox']);

export interface GuardOptions { stateDir?: string; executable: string }
export interface GuardResult { outcome: RunResult['outcome']; untrusted_data: string; stderr: string; truncated: boolean; exitCode: number | null; retryAfterSeconds?: number }

function error(message: string): never { throw new Error(message); }

export function parseCliVersion(stdout: string): string | undefined {
  const match = /^\s*(?:xbox(?:\s+cli)?\s+)?v?(\d+\.\d+\.\d+)\s*$/i.exec(stdout);
  return match?.[1];
}

function safeSourceVersion(value: unknown): value is string { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value); }
function optionValue(argv: readonly string[], option: string): string | undefined {
  const index = argv.indexOf(option);
  return index >= 0 ? argv[index + 1] : undefined;
}
function response(result: RunResult): GuardResult {
  const base: GuardResult = { outcome: result.outcome, untrusted_data: redactText(result.stdout), stderr: redactText(result.stderr), truncated: result.truncated, exitCode: result.exitCode };
  return result.retryAfterSeconds === undefined ? base : { ...base, retryAfterSeconds: result.retryAfterSeconds };
}
function finalArgv(classification: Classification, sourceVersion?: string): string[] {
  const argv = [...classification.argv];
  if (sourceVersion) argv.push('--configset', sourceVersion);
  if (classification.addNativeConfirm) argv.push('--confirm');
  argv.push(...SYSTEM_FLAGS);
  return argv;
}
function checkExecutable(executable: string): void { if (!isAbsolute(executable)) error('Configured Xbox executable must be an absolute path.'); }
function containsSecret(argv: readonly string[]): boolean {
  if (canonicalArgvHash(redactArgs([...argv])) !== canonicalArgvHash([...argv])) return true;
  return argv.some((token) => /^--?(?:access|refresh|id)?[-_]?token(?:=|$)|^--?(?:secret|password|passwd|authorization|session[-_]ticket|api[-_]key|private[-_]key|credential)(?:=|$)/i.test(token));
}
function unresolvedTargetsOverlap(a: PlanRecord, b: Classification): boolean {
  const left = (Array.isArray(a.target) ? a.target as Array<{ kind: string; value: string }> : []).filter((target) => RESOURCE_TARGETS.has(target.kind));
  const right = b.targets.filter((target) => RESOURCE_TARGETS.has(target.kind));
  if (!left.length || !right.length) return true;
  return left.some((target) => right.some((candidate) => target.kind === candidate.kind && target.value.normalize('NFKC').toUpperCase() === candidate.value.normalize('NFKC').toUpperCase()));
}
function takeAchievementChanges(value: unknown): unknown {
  try { return JSON.parse(redactText(JSON.stringify(value))); }
  catch { error('Validation achievementChanges cannot be safely redacted as JSON.'); }
}

function parseCommandTail(command: InventoryCommand, argv: readonly string[]): { values: Map<string, string[]>; positionals: string[] } {
  const values = new Map<string, string[]>();
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  for (const flag of command.flags) { flags.set(flag.name, flag.name); for (const alias of flag.aliases) flags.set(alias, flag.name); }
  const tail = argv.slice(command.path.length);
  for (let index = 0; index < tail.length; index++) {
    const token = tail[index]!;
    if (token.startsWith('-')) {
      const equals = token.indexOf('=');
      const inputName = equals < 0 ? token : token.slice(0, equals);
      const name = flags.get(inputName);
      if (!name) continue;
      const flag = command.flags.find((candidate) => candidate.name === name)!;
      const value = equals >= 0 ? token.slice(equals + 1) : flag.takesValue ? tail[++index] : undefined;
      if (value !== undefined) values.set(name, [...(values.get(name) ?? []), value]);
    } else positionals.push(token);
  }
  return { values, positionals };
}

function verificationArgv(plan: PlanRecord, inventory: Inventory): string[] {
  const path = plan.verify_read as string[];
  const sourcePath = plan.command_path as string[];
  const sourceCommand = inventory.commands.find((command) => canonicalJson(command.path) === canonicalJson(sourcePath));
  const verifyCommand = inventory.commands.find((command) => canonicalJson(command.path) === canonicalJson(path));
  if (!sourceCommand || !verifyCommand) error('A verification command contract is missing from the pinned inventory.');
  const source = parseCommandTail(sourceCommand, plan.classified_argv as string[]);
  const sourcePositionals = new Map<string, string>();
  [...sourceCommand.requiredPositionals, ...sourceCommand.optionalPositionals].forEach((positional, index) => {
    const value = source.positionals[index];
    if (value !== undefined) sourcePositionals.set(positional.name, value);
  });
  const positionals: string[] = [];
  for (const positional of [...verifyCommand.requiredPositionals, ...verifyCommand.optionalPositionals]) {
    const value = sourcePositionals.get(positional.name);
    if (value !== undefined) positionals.push(value);
    else if (verifyCommand.requiredPositionals.includes(positional)) error(`Verification needs ${positional.name}, which the approved plan does not provide; use human resolution.`);
  }
  const flags: string[] = [];
  const requiredNames = new Set(verifyCommand.requiredTargets.flatMap((target) => target.anyOf.flat()));
  for (const flag of verifyCommand.flags) {
    if (!requiredNames.has(flag.name) && !TARGET_FLAGS.has(flag.name)) continue;
    const value = source.values.get(flag.name)?.[0];
    if (value !== undefined) flags.push(flag.name, value);
    else if (requiredNames.has(flag.name)) error(`Verification target ${flag.name} is not pinned by the approved plan; use human resolution.`);
  }
  return [...path, ...positionals, ...flags];
}

export class XboxGuard {
  private constructor(private readonly store: Store, private readonly executable: string, private readonly inventory: Inventory, private readonly cliVersion: string) {}

  private async verifyExecutableVersion(signal?: AbortSignal): Promise<void> {
    const result = await runXbox({ executable: this.executable, argv: ['--version'], operation: 'read', timeoutMs: this.store.policy.timeouts.commandMs, maxOutputBytes: 4096, ...(signal ? { signal } : {}) });
    const version = parseCliVersion(result.stdout);
    if (result.outcome !== 'SUCCEEDED' || result.truncated || !version || version !== this.cliVersion) {
      error('Configured Xbox executable version does not match the pinned inventory.');
    }
  }

  static async create(options: GuardOptions): Promise<XboxGuard> {
    checkExecutable(options.executable);
    const probe = await runXbox({ executable: options.executable, argv: ['--version'], operation: 'read', timeoutMs: 10_000, maxOutputBytes: 4096 });
    const cliVersion = parseCliVersion(probe.stdout);
    if (probe.outcome !== 'SUCCEEDED' || probe.truncated || !cliVersion) error('Configured Xbox executable version could not be determined.');
    const store = await openStateDir(options.stateDir);
    if (store.policy.cliVersion !== cliVersion) error('Configured Xbox executable version does not match the pinned inventory.');
    let inventory: Inventory;
    try {
      inventory = loadInventory(cliVersion);
    } catch {
      error(inventoryVersionMismatchMessage(cliVersion));
    }
    const guard = new XboxGuard(store, options.executable, inventory, cliVersion);
    const interrupted = await markInterruptedPlansUnknown(store.dir);
    for (const plan_id of interrupted) await appendAudit(store.dir, { event: 'interrupted_execution_recovered', plan_id, tier: 'BLOCKED' });
    return guard;
  }

  private async currentPolicy(): Promise<Policy> {
    const current = await reloadStorePolicy(this.store.dir);
    const policy = current.policy;
    if (policy.cliVersion !== this.cliVersion || policy.cliVersion !== this.inventory.cliVersion) error('Policy or Xbox CLI version changed from the pinned version.');
    this.store.policy = policy;
    this.store.key = current.key;
    return policy;
  }

  async plan(argv: readonly string[], signal?: AbortSignal): Promise<PlanRecord> {
    if (containsSecret(argv)) error('Sensitive values are not allowed in plan arguments.');
    const policy = await this.currentPolicy();
    const classification = classify(argv, policy, this.inventory, this.cliVersion);
    if (classification.tier === 'BLOCKED') error(classification.reasons.join(' '));
    let sourceVersion: string | undefined;
    let achievementChanges: unknown;
    if (classification.mode === 'xbl-config-publish' && !argv.includes('--validate-only')) {
      const validationArgv = [...classification.argv, '--validate-only', ...SYSTEM_FLAGS];
      const retail = optionValue(classification.argv, '--sandbox-id') === 'RETAIL';
      await appendAudit(this.store.dir, { event: 'config_validate_started', argv: validationArgv, tier: 'READ' });
      const checked = await runXbox({ executable: this.executable, argv: validationArgv, operation: 'read', timeoutMs: policy.timeouts.commandMs, maxOutputBytes: policy.outputCapBytes, ...(signal ? { signal } : {}) });
      await appendAudit(this.store.dir, { event: 'config_validate_finished', argv: validationArgv, tier: 'READ', exit_code: checked.exitCode, duration_ms: checked.durationMs });
      if (checked.outcome !== 'SUCCEEDED' || checked.truncated) error('Config validation did not return a complete successful result.');
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(checked.stdout) as Record<string, unknown>; } catch { return error('Config validation output is not valid JSON.'); }
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || !safeSourceVersion(parsed.sourceVersion)) error('Config validation output has no safe documented sourceVersion.');
      sourceVersion = parsed.sourceVersion;
      if (retail) {
        if (!Object.hasOwn(parsed, 'achievementChanges') || !(Array.isArray(parsed.achievementChanges) || (parsed.achievementChanges !== null && typeof parsed.achievementChanges === 'object'))) error('RETAIL validation output lacks the documented achievementChanges structure.');
        achievementChanges = takeAchievementChanges(parsed.achievementChanges);
      } else if (Object.hasOwn(parsed, 'achievementChanges')) achievementChanges = takeAchievementChanges(parsed.achievementChanges);
    }
    if (classification.tier !== 'READ') {
      const unknown = (await listPlans(this.store.dir)).filter((plan) => plan.state === 'UNKNOWN_OUTCOME');
      if (unknown.some((plan) => unresolvedTargetsOverlap(plan, classification))) error('A write to this target is blocked by an unresolved UNKNOWN_OUTCOME plan. Verify it or resolve it from the human terminal first.');
    }
    const effectiveArgv = finalArgv(classification, sourceVersion);
    const preview = JSON.stringify({ argv: redactArgs(effectiveArgv), target: classification.targets, tier: classification.tier,
      ...(sourceVersion ? { validatedSourceVersion: sourceVersion } : {}),
      ...(achievementChanges !== undefined ? { untrustedAchievementChanges: achievementChanges } : {}) });
    const plan_id = randomBytes(16).toString('hex');
    const record = await withWriteLock(this.store.dir, async () => {
      let created = await createPlan(this.store.dir, {
        plan_id, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        argv: effectiveArgv, requested_argv: [...argv], classified_argv: classification.argv, cli_version: this.cliVersion,
        target: classification.targets, tier: classification.tier, reasons: classification.reasons, preview,
        argv_hash: canonicalArgvHash(effectiveArgv), mode: classification.mode, command_path: classification.commandPath,
        add_native_confirm: classification.addNativeConfirm, verify_read: classification.verifyRead,
        ...(sourceVersion ? { validated_source_version: sourceVersion } : {}),
        ...(achievementChanges !== undefined ? { achievement_changes: achievementChanges } : {}),
      });
      await appendAuditLocked(this.store.dir, { event: 'plan_created', plan_id, argv: effectiveArgv, tier: classification.tier });
      if (classification.tier === 'WRITE_NONPROD' && policy.autoApprove.includes('WRITE_NONPROD')) {
        const key = await readKey(this.store.dir);
        created = await writePlan(this.store.dir, { ...created, state: 'APPROVED', approval_mac: approvalMac(key, created), approval_method: 'policy-auto' });
        await appendAuditLocked(this.store.dir, { event: 'plan_auto_approved', plan_id, argv: effectiveArgv, tier: classification.tier });
      }
      return created;
    });
    return record;
  }

  async read(argv: readonly string[], signal?: AbortSignal): Promise<GuardResult> {
    if (containsSecret(argv)) error('Sensitive values are not allowed in read arguments.');
    const policy = await this.currentPolicy();
    const classification = classify(argv, policy, this.inventory, this.cliVersion);
    if (!classification.readOnly || classification.tier !== 'READ') error(classification.reasons.join(' ') || 'Only READ-tier commands are available through xbox_read.');
    const effectiveArgv = [...classification.argv, ...SYSTEM_FLAGS];
    await appendAudit(this.store.dir, { event: 'read_started', argv: effectiveArgv, tier: 'READ' });
    const result = await runXbox({ executable: this.executable, argv: effectiveArgv, operation: 'read', timeoutMs: policy.timeouts.commandMs, maxOutputBytes: policy.outputCapBytes, ...(signal ? { signal } : {}) });
    await appendAudit(this.store.dir, { event: 'read_finished', argv: effectiveArgv, tier: 'READ', exit_code: result.exitCode, duration_ms: result.durationMs });
    return response(result);
  }

  private async revalidate(plan: PlanRecord, signal?: AbortSignal): Promise<{ policy: Policy; classification: Classification }> {
    await this.verifyExecutableVersion(signal);
    const policy = await this.currentPolicy();
    if (plan.cli_version !== this.cliVersion) error('Plan CLI version no longer matches the configured version.');
    const classification = classify(plan.requested_argv as string[], policy, this.inventory, this.cliVersion);
    if (classification.tier === 'BLOCKED' || classification.tier !== plan.tier || canonicalJson(classification.targets) !== canonicalJson(plan.target)) error('Current policy or classification no longer matches this approved plan.');
    const expected = finalArgv(classification, plan.validated_source_version as string | undefined);
    if (canonicalArgvHash(expected) !== plan.argv_hash || canonicalArgvHash(plan.argv) !== plan.argv_hash || canonicalArgvHash(classification.argv) !== canonicalArgvHash(plan.classified_argv as string[])) error('Approved argv hash or classification does not match the authenticated plan.');
    return { policy, classification };
  }

  async execute(plan_id: string, signal?: AbortSignal): Promise<GuardResult> {
    return withWriteLock(this.store.dir, async () => {
      const verification = await verifyAudit(this.store.dir);
      if (!verification.valid) error(`Audit verification failed: ${verification.error}`);
      const plan = await readPlan(this.store.dir, plan_id);
      if (plan.state !== 'APPROVED' || !verifyApproval(await readKey(this.store.dir), plan)) error('Plan is not approved or its approval MAC is invalid.');
      if (Date.parse(plan.expires_at) <= Date.now()) {
        await transitionPlanUnderLock(this.store.dir, plan, 'EXPIRED');
        await appendAuditLocked(this.store.dir, { event: 'plan_expired', plan_id, tier: plan.tier });
        error('Plan has expired. Create a new plan.');
      }
      const { policy, classification } = await this.revalidate(plan, signal);
      if (classification.tier !== 'READ') {
        const unresolved = (await listPlans(this.store.dir)).filter((candidate) => candidate.state === 'UNKNOWN_OUTCOME' && candidate.plan_id !== plan_id);
        if (unresolved.some((candidate) => unresolvedTargetsOverlap(candidate, classification))) error('A write to this target is blocked by an unresolved UNKNOWN_OUTCOME plan.');
      }
      const executing = await transitionPlanUnderLock(this.store.dir, plan, 'EXECUTING', { started_at: new Date().toISOString() });
      await appendAuditLocked(this.store.dir, { event: 'execution_dispatched', plan_id, argv: executing.argv, tier: executing.tier });
      let result: RunResult;
      try {
        result = await runXbox({ executable: this.executable, argv: executing.argv, operation: classification.readOnly ? 'read' : 'write', timeoutMs: policy.timeouts.commandMs, maxOutputBytes: policy.outputCapBytes, ...(signal ? { signal } : {}) });
      } catch (cause) {
        const failedUnknown = await transitionPlanUnderLock(this.store.dir, executing, 'UNKNOWN_OUTCOME', { outcome_reason: redactText(cause instanceof Error ? cause.message : String(cause)) });
        await appendAuditLocked(this.store.dir, { event: 'execution_unknown', plan_id, argv: failedUnknown.argv, tier: failedUnknown.tier });
        throw new Error('Execution result is unknown; this plan cannot be run again.');
      }
      let checkpoint: PlanRecord;
      try { checkpoint = await readPlan(this.store.dir, plan_id); }
      catch {
        const recovered = await writePlan(this.store.dir, { ...executing, state: 'UNKNOWN_OUTCOME', outcome_reason: 'Authenticated plan checkpoint was lost during dispatch.', checkpoint_lost: true });
        await appendAuditLocked(this.store.dir, { event: 'plan_checkpoint_lost', plan_id, argv: recovered.argv, tier: recovered.tier });
        return response({ ...result, outcome: 'UNKNOWN_OUTCOME', error: 'The plan checkpoint changed during dispatch; reconcile before any further write.' });
      }
      if (checkpoint.state !== 'EXECUTING' || checkpoint.argv_hash !== executing.argv_hash || checkpoint.mac !== executing.mac) {
        const recovered = await writePlan(this.store.dir, { ...executing, state: 'UNKNOWN_OUTCOME', outcome_reason: 'Authenticated plan checkpoint changed during dispatch.', checkpoint_lost: true });
        await appendAuditLocked(this.store.dir, { event: 'plan_checkpoint_changed', plan_id, argv: recovered.argv, tier: recovered.tier });
        return response({ ...result, outcome: 'UNKNOWN_OUTCOME', error: 'The plan checkpoint changed during dispatch; reconcile before any further write.' });
      }
      const state = result.outcome === 'UNKNOWN_OUTCOME' ? 'UNKNOWN_OUTCOME' : result.outcome === 'SUCCEEDED' ? 'SUCCEEDED' : 'FAILED';
      const finished = await transitionPlanUnderLock(this.store.dir, executing, state, { exit_code: result.exitCode, duration_ms: result.durationMs, ...(result.error ? { outcome_reason: redactText(result.error) } : {}) });
      await appendAuditLocked(this.store.dir, { event: `execution_${state.toLowerCase()}`, plan_id, argv: finished.argv, tier: finished.tier, exit_code: result.exitCode, duration_ms: result.durationMs });
      return response(result);
    });
  }

  async status(plan_id: string): Promise<PlanRecord> { return readPlan(this.store.dir, plan_id); }
  async list(): Promise<PlanRecord[]> { return listPlans(this.store.dir); }
  async auditTail(limit = 20) { return tailAudit(this.store.dir, limit); }
  async verifyAudit() { return withWriteLock(this.store.dir, () => verifyAudit(this.store.dir), 10_000); }

  async verifyUnknown(plan_id: string): Promise<GuardResult> {
    const plan = await readPlan(this.store.dir, plan_id);
    if (plan.state !== 'UNKNOWN_OUTCOME') error('Only unknown-outcome plans can be verified.');
    if (!Array.isArray(plan.verify_read) || !plan.verify_read.length) error('This operation has no reviewed verification read.');
    await this.verifyExecutableVersion();
    const verifyArgv = verificationArgv(plan, this.inventory);
    const policy = await this.currentPolicy();
    const classification = classify(verifyArgv, policy, this.inventory, this.cliVersion);
    if (!classification.readOnly || classification.tier !== 'READ') error('Reviewed verification command is not classified as READ.');
    const argv = [...classification.argv, ...SYSTEM_FLAGS];
    await appendAudit(this.store.dir, { event: 'verification_read_started', plan_id, argv, tier: 'READ' });
    const result = await runXbox({ executable: this.executable, argv, operation: 'read', timeoutMs: policy.timeouts.commandMs, maxOutputBytes: policy.outputCapBytes });
    await appendAudit(this.store.dir, { event: 'verification_read_finished', plan_id, argv, tier: 'READ', exit_code: result.exitCode, duration_ms: result.durationMs });
    return response(result);
  }

  async resolveUnknownAsHuman(plan_id: string, resolution: 'SUCCEEDED' | 'FAILED', evidence: string, confirmation: string): Promise<PlanRecord> {
    if (!process.stdin.isTTY || !process.stdout.isTTY) error('Unknown outcomes can only be resolved from an interactive human terminal.');
    if (!evidence.trim() || evidence.length > 2000 || confirmation !== `resolve ${plan_id.slice(-4)} ${resolution.toLowerCase()}`) error('Human resolution confirmation or evidence is invalid.');
    return withWriteLock(this.store.dir, async () => {
      const plan = await readPlan(this.store.dir, plan_id);
      if (plan.state !== 'UNKNOWN_OUTCOME') error('Only unknown-outcome plans can be resolved.');
      const audit = await verifyAudit(this.store.dir);
      if (!audit.valid) error(`Audit verification failed: ${audit.error}`);
      const resolved = await writePlan(this.store.dir, { ...plan, state: resolution, resolved_by: 'human-terminal', resolution_evidence: redactText(evidence), resolved_at: new Date().toISOString() });
      await appendAuditLocked(this.store.dir, { event: 'human_resolved_unknown', plan_id, tier: plan.tier, resolution, evidence: redactText(evidence) });
      return resolved;
    });
  }
}

async function transitionPlanUnderLock(dir: string, current: PlanRecord, state: PlanRecord['state'], patch: Record<string, unknown> = {}): Promise<PlanRecord> {
  const { mac: _mac, ...semantics } = { ...current, ...patch, state };
  return writePlan(dir, semantics);
}

export async function createGuard(options: GuardOptions): Promise<XboxGuard> { return XboxGuard.create(options); }
