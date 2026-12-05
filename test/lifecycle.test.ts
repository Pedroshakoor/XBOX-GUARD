import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import { approvePlan, canonicalArgvHash, initStateDir, readKey, readPlan, verifyApproval, withWriteLock, writePlan } from '../src/store.js';
import { createGuard } from '../src/guard.js';

const workspaces: string[] = [];
const mockScript = `#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const dir = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(dir, 'fixture.json'), 'utf8'));
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write(config.version + '\\n'); }
else if (args.includes('--validate-only')) { process.stdout.write(JSON.stringify({ sourceVersion: config.sourceVersion, ...(config.achievementChanges === undefined ? {} : { achievementChanges: config.achievementChanges }) })); }
else if (args.includes('status')) { process.stdout.write(JSON.stringify({ status: 'current' })); }
else {
  const countPath = join(dir, 'writes.txt');
  const count = Number(existsSync(countPath) ? readFileSync(countPath, 'utf8') : '0') + 1;
  writeFileSync(countPath, String(count));
  if (config.delayMs) await new Promise((resolve) => setTimeout(resolve, config.delayMs));
  if (config.exitCode !== undefined) process.exitCode = config.exitCode;
  else process.stdout.write(JSON.stringify({ status: 'Succeeded' }));
}
`;

const rawPolicy = {
  schemaVersion: 1, cliVersion: '0.6.1', allowedSellers: ['1234567'], allowedTitleIds: ['1234ABCD'],
  allowedPlayFabTitleIds: [], allowedStoreIds: ['STOREID00001'], allowedSandboxes: ['XDKS.1', 'RETAIL'],
  verifiedNonprodSandboxes: ['XDKS.1'], autoApprove: [], timeouts: { commandMs: 3_000 }, outputCapBytes: 100_000,
};

async function setup(config: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'xbox-guard-lifecycle-'));
  workspaces.push(root);
  const stateDir = join(root, 'state');
  const executable = join(root, 'mock-xbox.mjs');
  await initStateDir(stateDir, rawPolicy);
  await writeFile(executable, mockScript, { mode: 0o700 });
  await writeFile(join(root, 'fixture.json'), JSON.stringify({ version: '0.6.1', sourceVersion: 'config-2026.12.04', achievementChanges: [{ name: 'Achievement 1' }], ...config }));
  await chmod(executable, 0o700);
  return { root, stateDir, executable, guard: await createGuard({ stateDir, executable }) };
}

function publishArgs(sandbox = 'XDKS.1'): string[] {
  return ['xbl', 'config', 'publish', '--seller-id', '1234567', '--title-id', '1234ABCD', '--scope', 'sandbox', '--sandbox-id', sandbox, '--source-sandbox-id', sandbox];
}

afterEach(async () => { await Promise.all(workspaces.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('plan lifecycle', () => {
  it('pins the validated config version and reviewed achievement changes in the approved argv and preview', async () => {
    const { guard, stateDir } = await setup();
    const plan = await guard.plan(publishArgs('RETAIL'));
    expect(plan.plan_id).toMatch(/^[a-f0-9]{32}$/);
    expect(plan.state).toBe('PROPOSED');
    expect(plan.argv).toContain('--configset');
    expect(plan.argv).toContain('config-2026.12.04');
    expect(plan.argv).toContain('--confirm');
    expect(plan.preview).toContain('Achievement 1');
    expect(plan.preview).toContain('untrustedAchievementChanges');
    expect((await approvePlan(stateDir, plan.plan_id)).state).toBe('APPROVED');
  });

  it('fails closed when validation output lacks a safe SourceVersion or required RETAIL changes', async () => {
    const missingVersion = await setup({ sourceVersion: '-looks-like-an-option' });
    await expect(missingVersion.guard.plan(publishArgs('RETAIL'))).rejects.toThrow(/sourceVersion/);
    const missingChanges = await setup({ achievementChanges: undefined });
    await expect(missingChanges.guard.plan(publishArgs('RETAIL'))).rejects.toThrow(/achievementChanges/);
  });

  it('authenticates every persisted plan field and rejects tampering after approval', async () => {
    const { guard, stateDir } = await setup();
    const plan = await guard.plan(publishArgs());
    await approvePlan(stateDir, plan.plan_id);
    const path = join(stateDir, 'plans', `${plan.plan_id}.json`);
    const data = JSON.parse(await readFile(path, 'utf8'));
    data.argv[0] = 'playfab';
    await writeFile(path, JSON.stringify(data), { mode: 0o600 });
    await expect(guard.execute(plan.plan_id)).rejects.toThrow(/authentication/);
  });

  it('does not let plan A approval authorize plan B or a forged approval MAC', async () => {
    const { guard, stateDir, root } = await setup();
    const planA = await guard.plan(publishArgs());
    const planB = await guard.plan(publishArgs());
    const approvedA = await approvePlan(stateDir, planA.plan_id);
    await writePlan(stateDir, { ...planB, state: 'APPROVED', approval_mac: approvedA.approval_mac });
    await expect(guard.execute(planB.plan_id)).rejects.toThrow(/approval MAC/i);
    expect(await import('node:fs/promises').then(({ access }) => access(join(root, 'writes.txt')).then(() => true).catch(() => false))).toBe(false);

    const planC = await guard.plan(publishArgs());
    const approvedC = await approvePlan(stateDir, planC.plan_id);
    await writePlan(stateDir, { ...approvedC, approval_mac: '0'.repeat(64) });
    await expect(guard.execute(planC.plan_id)).rejects.toThrow(/approval MAC/i);
  });

  it('enforces expiry before approval', async () => {
    const { guard, stateDir } = await setup();
    const plan = await guard.plan(publishArgs());
    await writePlan(stateDir, { ...plan, expires_at: new Date(Date.now() - 1000).toISOString() });
    expect((await approvePlan(stateDir, plan.plan_id)).state).toBe('EXPIRED');
  });

  it('honors only the policy-authorized WRITE_NONPROD auto-approval setting', async () => {
    const { guard, stateDir } = await setup();
    await writeFile(join(stateDir, 'policy.json'), JSON.stringify({ ...rawPolicy, autoApprove: ['WRITE_NONPROD'] }), { mode: 0o600 });
    const plan = await guard.plan(publishArgs());
    expect(plan.state).toBe('APPROVED');
    expect(plan.approval_method).toBe('policy-auto');
    expect(verifyApproval(await readKey(stateDir), await readPlan(stateDir, plan.plan_id))).toBe(true);
  });

  it('allows only one execution across concurrent callers', async () => {
    const { guard, stateDir, root } = await setup({ delayMs: 250 });
    const plan = await guard.plan(publishArgs());
    await approvePlan(stateDir, plan.plan_id);
    const results = await Promise.allSettled([guard.execute(plan.plan_id), guard.execute(plan.plan_id)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await readFile(join(root, 'writes.txt'), 'utf8')).toBe('1');
    expect((await readPlan(stateDir, plan.plan_id)).state).toBe('SUCCEEDED');
  });

  it('persists unknown outcomes, blocks reruns and blocks new writes to the unresolved target', async () => {
    const { guard, stateDir, root } = await setup({ exitCode: 130 });
    const plan = await guard.plan(publishArgs());
    await approvePlan(stateDir, plan.plan_id);
    expect((await guard.execute(plan.plan_id)).outcome).toBe('UNKNOWN_OUTCOME');
    expect((await guard.status(plan.plan_id)).state).toBe('UNKNOWN_OUTCOME');
    await expect(guard.execute(plan.plan_id)).rejects.toThrow(/not approved/);
    const verified = await guard.verifyUnknown(plan.plan_id);
    expect(verified.outcome).toBe('SUCCEEDED');
    expect((await guard.status(plan.plan_id)).state).toBe('UNKNOWN_OUTCOME');
    await expect(guard.resolveUnknownAsHuman(plan.plan_id, 'FAILED', 'read confirmed no change', `resolve ${plan.plan_id.slice(-4)} failed`)).rejects.toThrow(/interactive human terminal/i);
    await expect(guard.plan(publishArgs())).rejects.toThrow(/unresolved UNKNOWN_OUTCOME/);
    expect(await readFile(join(root, 'writes.txt'), 'utf8')).toBe('1');
  });

  it('marks a persisted EXECUTING plan UNKNOWN_OUTCOME on restart without rerunning it', async () => {
    const { guard, stateDir, executable } = await setup();
    const plan = await guard.plan(publishArgs());
    await writePlan(stateDir, { ...plan, state: 'EXECUTING' });
    const restarted = await createGuard({ stateDir, executable });
    expect((await restarted.status(plan.plan_id)).state).toBe('UNKNOWN_OUTCOME');
    expect((await restarted.auditTail()).some((entry) => entry.event === 'interrupted_execution_recovered')).toBe(true);
  });

  it('reclassifies against the current policy and verifies the binary version before execution', async () => {
    const { guard, stateDir, root } = await setup();
    const plan = await guard.plan(publishArgs());
    await approvePlan(stateDir, plan.plan_id);
    const policyPath = join(stateDir, 'policy.json');
    const nextPolicy = { ...rawPolicy, allowedSellers: [] };
    await writeFile(policyPath, JSON.stringify(nextPolicy), { mode: 0o600 });
    await expect(guard.execute(plan.plan_id)).rejects.toThrow(/policy|classification/i);
    expect(await import('node:fs/promises').then(({ access }) => access(join(root, 'writes.txt')).then(() => true).catch(() => false))).toBe(false);
  });

  it('checks the installed binary version at startup and again before execution', async () => {
    const { stateDir, executable, guard, root } = await setup();
    const plan = await guard.plan(publishArgs());
    await approvePlan(stateDir, plan.plan_id);
    const fixturePath = join(root, 'fixture.json');
    await writeFile(fixturePath, JSON.stringify({ version: '0.6.2', sourceVersion: 'config-2026.12.04' }));
    await expect(guard.execute(plan.plan_id)).rejects.toThrow(/version/i);
    await expect(createGuard({ stateDir, executable })).rejects.toThrow(/version/i);
  });

  it('restores a deleted in-flight checkpoint as UNKNOWN_OUTCOME', async () => {
    const { guard, stateDir, root } = await setup({ delayMs: 250 });
    const plan = await guard.plan(publishArgs());
    await approvePlan(stateDir, plan.plan_id);
    const pending = guard.execute(plan.plan_id);
    const counter = join(root, 'writes.txt');
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await import('node:fs/promises').then(({ access }) => access(counter).then(() => true).catch(() => false))) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await rm(join(stateDir, 'plans', `${plan.plan_id}.json`));
    expect((await pending).outcome).toBe('UNKNOWN_OUTCOME');
    expect((await readPlan(stateDir, plan.plan_id)).state).toBe('UNKNOWN_OUTCOME');
  });

  it('reclaims only a provably dead local process lock', async () => {
    const { stateDir } = await setup();
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const deadPid = Number(child.stdout);
    await writeFile(join(stateDir, 'write.lock'), JSON.stringify({ pid: deadPid, host: hostname(), token: 'old' }), { mode: 0o600 });
    await expect(withWriteLock(stateDir, async () => 'recovered')).resolves.toBe('recovered');
    await writeFile(join(stateDir, 'write.lock'), JSON.stringify({ pid: process.pid, host: hostname(), token: 'live' }), { mode: 0o600 });
    await expect(withWriteLock(stateDir, async () => 'unsafe')).rejects.toThrow(/in progress/);
  });

  it('requires human resolution when a create operation has no known verification ID', async () => {
    const { guard, stateDir } = await setup({ exitCode: 130 });
    const plan = await guard.plan(['playtest', 'create', '--seller-id', '1234567', '--store-id', 'STOREID00001', '--name', 'Trial', '--start', '2027-01-01T00:00:00Z', '--end', '2027-01-02T00:00:00Z']);
    await approvePlan(stateDir, plan.plan_id);
    expect((await guard.execute(plan.plan_id)).outcome).toBe('UNKNOWN_OUTCOME');
    await expect(guard.verifyUnknown(plan.plan_id)).rejects.toThrow(/does not provide.*human resolution/i);
    expect((await guard.status(plan.plan_id)).state).toBe('UNKNOWN_OUTCOME');
  });

  it('rejects sensitive argument values before creating a plan', async () => {
    const { guard, stateDir } = await setup();
    await expect(guard.plan([...publishArgs(), '--token', 'top-secret'])).rejects.toThrow(/sensitive values/i);
    expect(await import('node:fs/promises').then(({ readdir }) => readdir(join(stateDir, 'plans')))).toEqual([]);
  });

  it('keeps canonical argv hashing stable and mutation-sensitive across 10,000 generated cases', () => {
    fc.assert(fc.property(fc.array(fc.string({ maxLength: 80 }), { maxLength: 20 }), (argv) => {
      expect(canonicalArgvHash(argv)).toBe(canonicalArgvHash([...argv]));
      expect(canonicalArgvHash(argv)).not.toBe(canonicalArgvHash([...argv, '__mutation__']));
    }), { numRuns: 10_000 });
  });
});
