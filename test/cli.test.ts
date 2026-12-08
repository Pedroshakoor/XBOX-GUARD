import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPlan, initStateDir, canonicalArgvHash, readKey, readPlan, verifyApproval, writePlan } from '../src/store.js';
import { appendAudit } from '../src/audit.js';
import { runCli } from '../src/cli.js';
import { runDoctor } from '../src/doctor.js';
import { installMockExecutable } from './mock-executable.js';

const roots: string[] = [];
const cliPath = join(process.cwd(), 'dist', 'cli.js');
const pythonAvailable = process.platform !== 'win32' && spawnSync('python3', ['-c', 'import pty'], { encoding: 'utf8' }).status === 0;
const policy = {
  schemaVersion: 1, cliVersion: '0.6.1', allowedSellers: [], allowedTitleIds: [], allowedPlayFabTitleIds: [],
  allowedStoreIds: [], allowedSandboxes: [], verifiedNonprodSandboxes: [], autoApprove: [],
  timeouts: { commandMs: 30_000 }, outputCapBytes: 100_000,
};

async function state() {
  const root = await mkdtemp(join(tmpdir(), 'sandbox-change-guard-cli-'));
  roots.push(root);
  const stateDir = join(root, 'state');
  await initStateDir(stateDir, policy);
  return { root, stateDir };
}

function capture() {
  let stdout = '';
  let stderr = '';
  return {
    output: { stdout: { write: (value: string) => { stdout += value; } }, stderr: { write: (value: string) => { stderr += value; } } },
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

async function samplePlan(stateDir: string) {
  const argv = ['playtest', 'create', '--seller-id', 'seller-1', '--store-id', 'STOREID00001'];
  return createPlan(stateDir, {
    plan_id: 'a'.repeat(32), created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString(),
    argv, requested_argv: argv, classified_argv: argv, cli_version: '0.6.1', target: [{ kind: 'store', value: 'STOREID00001', verified: true }],
    tier: 'WRITE_PROD', reasons: ['fixture'], preview: 'approved argv with escape \u001b[2J and bidi \u202e and C1 \u009b', argv_hash: canonicalArgvHash(argv),
    state: 'PROPOSED', command_path: ['playtest', 'create'], verify_read: ['playtest', 'get'],
  });
}

beforeAll(() => {
  if (!existsSync(cliPath)) execFileSync(process.execPath, [join(process.cwd(), 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json']);
});

afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('sandbox-change-guard CLI', () => {
  it('initializes an owner-only empty policy and prints no key material', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sandbox-change-guard-init-'));
    roots.push(root);
    const stateDir = join(root, 'state');
    const io = capture();
    expect(await runCli(['--state-dir', stateDir, 'init'], io.output)).toBe(0);
    expect(JSON.parse(io.stdout())).toMatchObject({
      initialized: true,
      state_dir: stateDir,
      policy: { autoApprove: [], cliVersion: '0.6.1' },
    });
    expect(io.stdout()).not.toContain('"key"');
    expect((await readFile(join(stateDir, 'key'))).length).toBe(32);
  });

  it('lists and shows authenticated plans without emitting terminal control bytes or MACs', async () => {
    const { stateDir } = await state();
    const plan = await samplePlan(stateDir);
    const listing = capture();
    expect(await runCli(['--state-dir', stateDir, 'list'], listing.output)).toBe(0);
    expect(JSON.parse(listing.stdout())).toMatchObject([{ plan_id: plan.plan_id, state: 'PROPOSED', tier: 'WRITE_PROD' }]);

    const shown = capture();
    expect(await runCli(['--state-dir', stateDir, 'show', plan.plan_id], shown.output)).toBe(0);
    expect(shown.stdout()).not.toContain('\u001b');
    expect(shown.stdout()).not.toContain('\u202e');
    expect(shown.stdout()).not.toContain('\u009b');
    expect(shown.stdout()).toContain('\\u001b');
    expect(shown.stdout()).not.toContain(plan.mac);
    expect(shown.stdout()).not.toContain(plan.approval_mac ?? 'approval_mac');
  });

  it('verifies the audit chain and reports invalid audit state with a nonzero result', async () => {
    const { stateDir } = await state();
    const good = capture();
    expect(await runCli(['--state-dir', stateDir, 'verify-audit'], good.output)).toBe(0);
    expect(JSON.parse(good.stdout())).toMatchObject({ valid: true, entries: 0 });
    await appendAudit(stateDir, { event: 'plan_created', plan_id: 'a'.repeat(32), tier: 'READ' });
    await writeFile(join(stateDir, 'audit.jsonl'), 'tampered\n', { mode: 0o600 });
    const bad = capture();
    expect(await runCli(['--state-dir', stateDir, 'verify-audit'], bad.output)).toBe(1);
    expect(JSON.parse(bad.stdout())).toMatchObject({ valid: false });
  });

  it('refuses state-changing human commands without real TTYs and leaves plan state unchanged', async () => {
    const { stateDir } = await state();
    const plan = await samplePlan(stateDir);
    for (const command of ['approve', 'deny']) {
      const io = capture();
      expect(await runCli(['--state-dir', stateDir, command, plan.plan_id], io.output)).toBe(1);
      expect(io.stderr()).toMatch(/interactive terminal/i);
      expect((await readPlan(stateDir, plan.plan_id)).state).toBe('PROPOSED');
    }
    const proposedUnknown = await createPlan(stateDir, {
      plan_id: 'b'.repeat(32), created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString(),
      argv: ['playtest', 'delete'], requested_argv: ['playtest', 'delete'], classified_argv: ['playtest', 'delete'], cli_version: '0.6.1',
      target: [{ kind: 'store', value: 'STOREID00001', verified: true }], tier: 'DESTRUCTIVE', reasons: ['fixture'], preview: 'unknown',
      argv_hash: canonicalArgvHash(['playtest', 'delete']),
    });
    const unknown = await writePlan(stateDir, { ...proposedUnknown, state: 'UNKNOWN_OUTCOME' });
    const resolveIo = capture();
    expect(await runCli(['--state-dir', stateDir, 'resolve', unknown.plan_id], resolveIo.output)).toBe(1);
    expect(resolveIo.stderr()).toMatch(/interactive terminal/i);
    expect((await readPlan(stateDir, unknown.plan_id)).state).toBe('UNKNOWN_OUTCOME');
  });

  it.skipIf(!pythonAvailable)('approves through a real pseudo-terminal after the target challenge and seals the displayed plan', async () => {
    const { stateDir } = await state();
    const plan = await samplePlan(stateDir);
    const phrase = 'store=STOREID00001';
    const driver = String.raw`
import os, pty, select, sys
executable, cli, state_dir, plan_id, phrase = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0:
    os.execv(executable, [executable, cli, '--state-dir', state_dir, 'approve', plan_id])
captured = b''
sent = False
while True:
    ready, _, _ = select.select([fd], [], [], 12)
    if not ready:
        os.kill(pid, 9)
        raise SystemExit('timed out waiting for CLI prompt')
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    captured += chunk
    sys.stdout.buffer.write(chunk)
    sys.stdout.buffer.flush()
    if not sent and b'Type the exact canonical target shown' in captured:
        os.write(fd, (phrase + '\n').encode())
        sent = True
_, status = os.waitpid(pid, 0)
if not sent:
    raise SystemExit('CLI did not request the target challenge')
sys.exit(os.waitstatus_to_exitcode(status))
`;
    const completed = spawnSync('python3', ['-c', driver, process.execPath, cliPath, stateDir, plan.plan_id, phrase], { encoding: 'utf8', timeout: 20_000 });
    expect(completed.error).toBeUndefined();
    expect(completed.status, completed.stdout + completed.stderr).toBe(0);
    expect(completed.stdout).toContain(phrase);
    expect(completed.stdout).toContain('Approved');
    const approved = await readPlan(stateDir, plan.plan_id);
    expect(approved.state).toBe('APPROVED');
    expect(approved.approval_method).toBe('human-terminal');
    expect(verifyApproval(await readKey(stateDir), approved)).toBe(true);
    expect(completed.stdout).not.toContain(approved.approval_mac!);
  });

  it('pins policy cliVersion from --xbox when the mock reports 0.6.1', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sandbox-change-guard-init-mock-'));
    roots.push(root);
    const stateDir = join(root, 'state');
    const executable = await installMockExecutable(root);
    const io = capture();
    expect(await runCli(['--state-dir', stateDir, '--xbox', executable, 'init'], io.output)).toBe(0);
    expect(JSON.parse(io.stdout())).toMatchObject({ policy: { cliVersion: '0.6.1' } });
  });

  it('pins policy cliVersion from --xbox when the executable reports 0.7.1', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sandbox-change-guard-init-071-'));
    roots.push(root);
    const stateDir = join(root, 'state');
    const script = `#!/usr/bin/env node\nif (process.argv.includes('--version')) process.stdout.write('0.7.1');\n`;
    const executable = await installMockExecutable(root, { script });
    const io = capture();
    expect(await runCli(['--state-dir', stateDir, '--xbox', executable, 'init'], io.output)).toBe(0);
    expect(JSON.parse(io.stdout())).toMatchObject({ policy: { cliVersion: '0.7.1' } });
  });

  it('refuses init when --xbox reports an unsupported CLI version and leaves no policy', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sandbox-change-guard-init-unsupported-'));
    roots.push(root);
    const stateDir = join(root, 'state');
    const script = `#!/usr/bin/env node\nif (process.argv.includes('--version')) process.stdout.write('9.9.9');\n`;
    const executable = await installMockExecutable(root, { script });
    const io = capture();
    expect(await runCli(['--state-dir', stateDir, '--xbox', executable, 'init'], io.output)).toBe(1);
    expect(io.stderr()).toMatch(/version mismatch/i);
    expect(existsSync(join(stateDir, 'policy.json'))).toBe(false);
  });

  it('exposes every shipped inventory version from doctor', async () => {
    const report = await runDoctor({});
    expect((report.cli as { supportedVersions: string[] }).supportedVersions).toEqual(
      expect.arrayContaining(['0.6.1', '0.7.1']),
    );
  });

  it('fails closed on doctor when Xbox CLI is not configured', async () => {
    const { stateDir } = await state();
    const io = capture();
    const previous = process.env.XBOX_EXECUTABLE;
    delete process.env.XBOX_EXECUTABLE;
    try {
      expect(await runCli(['--state-dir', stateDir, 'doctor'], io.output)).toBe(1);
      expect(JSON.parse(io.stdout()).cli).toMatchObject({ status: 'unconfigured' });
    } finally {
      if (previous === undefined) delete process.env.XBOX_EXECUTABLE;
      else process.env.XBOX_EXECUTABLE = previous;
    }
  });

  it('rejects relative configured paths and requires Xbox only for verification', async () => {
    const badPath = capture();
    expect(await runCli(['--state-dir', 'relative/state', 'list'], badPath.output)).toBe(1);
    expect(badPath.stderr()).toMatch(/absolute path/i);
    const { stateDir } = await state();
    const plan = await samplePlan(stateDir);
    const verifyIo = capture();
    expect(await runCli(['--state-dir', stateDir, 'verify', plan.plan_id], verifyIo.output)).toBe(1);
    expect(verifyIo.stderr()).toMatch(/XBOX_EXECUTABLE/);
  });
});
