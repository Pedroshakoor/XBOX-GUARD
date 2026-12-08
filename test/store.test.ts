import { afterEach, describe, expect, it, vi } from 'vitest';

const spawnSyncMock = vi.hoisted(() => vi.fn<typeof import('node:child_process').spawnSync>());

vi.mock('node:child_process', async (importOriginal) => {
  const mod = await importOriginal<typeof import('node:child_process')>();
  return {
    ...mod,
    spawnSync: ((...args: Parameters<typeof mod.spawnSync>) => {
      if (spawnSyncMock.getMockImplementation()) return spawnSyncMock(...args);
      return mod.spawnSync(...args);
    }) as typeof mod.spawnSync,
  };
});

import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalArgvHash,
  canonicalJson,
  createPlan,
  initStateDir,
  listPlans,
  openStateDir,
  transitionPlan,
} from '../src/store.js';

const roots: string[] = [];
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
const policy = {
  schemaVersion: 1, cliVersion: '0.6.1', allowedSellers: [], allowedTitleIds: [], allowedPlayFabTitleIds: [],
  allowedStoreIds: [], allowedSandboxes: [], verifiedNonprodSandboxes: [], autoApprove: [],
  timeouts: { commandMs: 30_000 }, outputCapBytes: 100_000,
};

async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), 'xbox-store-'));
  roots.push(dir);
  return dir;
}

function sampleNewPlan(id: string) {
  const argv = ['playtest', 'list', '--seller-id', 'seller-1', '--store-id', 'STOREID00001'];
  return {
    plan_id: id, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString(),
    argv, cli_version: '0.6.1', target: [{ kind: 'store', value: 'STOREID00001', verified: true }],
    tier: 'READ', reasons: ['fixture'], preview: 'preview', argv_hash: canonicalArgvHash(argv),
  };
}

function mockWindowsAcl(principal = 'DESKTOP\\testuser', icaclsQueryExtra = ' Everyone:(R)') {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  spawnSyncMock.mockImplementation((cmd: string, args?: readonly string[]) => {
    const ok = { status: 0, stdout: '', stderr: '', pid: 0, output: [Buffer.from(''), Buffer.from(''), Buffer.from('')] as Buffer[], signal: null as NodeJS.Signals | null };
    if (cmd === 'whoami') return { ...ok, stdout: `${principal}\r\n` };
    if (cmd === 'icacls' && args?.length) {
      const target = args[0]!;
      if (args.length === 1) return { ...ok, stdout: `${target} ${principal}:(F)${icaclsQueryExtra}\r\nSuccessfully processed 1 files\r\n` };
      return { ...ok, stdout: 'Successfully processed 1 files\r\n' };
    }
    return { status: 1, stdout: '', stderr: 'icacls failed', pid: 0, output: [Buffer.from(''), Buffer.from(''), Buffer.from('')] as Buffer[], signal: null };
  });
}

afterEach(async () => {
  spawnSyncMock.mockReset();
  if (platformDescriptor) Object.defineProperty(process, 'platform', platformDescriptor);
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('store persistence', () => {
  it('rejects undefined in canonicalJson', () => {
    expect(() => canonicalJson(undefined)).toThrow(/undefined/);
  });

  it('enforces plan transition rules', async () => {
    const dir = await makeDir();
    await initStateDir(dir, policy);
    const plan = await createPlan(dir, sampleNewPlan('a'.repeat(32)));
    await expect(transitionPlan(dir, plan.plan_id, 'SUCCEEDED')).rejects.toThrow(/Illegal plan transition/);
    expect((await transitionPlan(dir, plan.plan_id, 'APPROVED')).state).toBe('APPROVED');
  });

  it('refuses to recreate key or policy when durable state already exists', async () => {
    const dir = await makeDir();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await mkdir(join(dir, 'plans'), { recursive: true, mode: 0o700 });
    await writeFile(join(dir, 'audit.jsonl'), '\n', { mode: 0o600 });
    await expect(initStateDir(dir, policy)).rejects.toThrow(/Refusing to recreate/);
  });

  it('opens persisted state and lists authenticated plans', async () => {
    const dir = await makeDir();
    await initStateDir(dir, policy);
    await createPlan(dir, sampleNewPlan('b'.repeat(32)));
    expect((await openStateDir(dir)).policy.cliVersion).toBe('0.6.1');
    expect(await listPlans(dir)).toHaveLength(1);
  });

  it('rejects world-readable state files on POSIX', async () => {
    if (process.platform === 'win32') return;
    const dir = await makeDir();
    await initStateDir(dir, policy);
    await chmod(join(dir, 'key'), 0o644);
    await expect(openStateDir(dir)).rejects.toThrow(/Unsafe state/);
  });
});

describe('Windows ACL integration', () => {
  it('rejects ACLs that grant non-owner principals', async () => {
    mockWindowsAcl();
    vi.resetModules();
    const { assertWindowsOwnerOnlyAcl: assertAcl } = await import('../src/store.js');
    expect(() => assertAcl('C:\\state\\key')).toThrow(/not owner-only/);
  });

  it('accepts owner, SYSTEM, and Administrators principals', async () => {
    const principal = 'DESKTOP\\owner';
    mockWindowsAcl(principal, '');
    spawnSyncMock.mockImplementation((cmd: string, args?: readonly string[]) => {
      const ok = { status: 0, stdout: '', stderr: '', pid: 0, output: [Buffer.from(''), Buffer.from(''), Buffer.from('')] as Buffer[], signal: null as NodeJS.Signals | null };
      if (cmd === 'whoami') return { ...ok, stdout: `${principal}\r\n` };
      const target = args?.[0] ?? 'C:\\state';
      return {
        ...ok,
        stdout: [
          `${target} ${principal}:(F)`,
          `${target} NT AUTHORITY\\SYSTEM:(F)`,
          `${target} BUILTIN\\Administrators:(F)`,
          'Successfully processed 1 files',
        ].join('\r\n'),
      };
    });
    vi.resetModules();
    const { assertWindowsOwnerOnlyAcl: assertAcl } = await import('../src/store.js');
    expect(() => assertAcl('C:\\state\\key')).not.toThrow();
  });

  it('initializes and locks state on Windows', async () => {
    mockWindowsAcl('DESKTOP\\testuser', '');
    vi.resetModules();
    const { initStateDir: initWin, withWriteLock: lockWin } = await import('../src/store.js');
    const dir = await makeDir();
    await initWin(dir, policy);
    await expect(lockWin(dir, async () => 'ok')).resolves.toBe('ok');
    expect(await readFile(join(dir, 'key'))).toHaveLength(32);
  });
});