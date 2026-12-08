import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify, loadInventory, parsePolicy } from '../src/policy.js';
import { appendAudit } from '../src/audit.js';
import { initStateDir } from '../src/store.js';
import { createGuard } from '../src/guard.js';
import { installMockExecutable } from './mock-executable.js';

const inventory = loadInventory();
const policy = parsePolicy({
  schemaVersion: 1,
  cliVersion: '0.6.1',
  allowedSellers: ['1234567'],
  allowedTitleIds: ['1234ABCD'],
  allowedPlayFabTitleIds: [],
  allowedStoreIds: ['STOREID00001'],
  allowedSandboxes: ['XDKS.1', 'RETAIL'],
  verifiedNonprodSandboxes: ['XDKS.1'],
  autoApprove: [],
  timeouts: { commandMs: 3_000 },
  outputCapBytes: 100_000,
});

const classifyArgv = ['playtest', 'list', '--seller-id', '1234567', '--store-id', 'STOREID00001'];
const roots: string[] = [];

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index] ?? sorted[0]!;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Performance budgets', () => {
  it('classifies a representative argv in under 5 ms (p99 over 200 iterations)', () => {
    const samples: number[] = [];
    for (let i = 0; i < 200; i++) {
      const start = performance.now();
      classify(classifyArgv, policy, inventory, '0.6.1');
      samples.push(performance.now() - start);
    }
    const p99 = percentile(samples, 99);
    expect(p99).toBeLessThan(5);
  });

  it('creates a READ plan without CLI validation work in under 200 ms (p99 over 20 runs)', async () => {
    const mock = `#!/usr/bin/env node
process.stdout.write('0.6.1\\n');
`;
    const root = await mkdtemp(join(tmpdir(), 'xbox-guard-perf-'));
    roots.push(root);
    const stateDir = join(root, 'state');
    await initStateDir(stateDir, policy);
    const executable = await installMockExecutable(root, { script: mock });
    const guard = await createGuard({ stateDir, executable });
    const samples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      await guard.plan(classifyArgv);
      samples.push(performance.now() - start);
    }
    const p99 = percentile(samples, 99);
    expect(p99).toBeLessThan(200);
  });

  it('durably appends audit events (p99 over 50 iterations; CI durability bound)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xbox-guard-audit-perf-'));
    roots.push(dir);
    await initStateDir(dir, policy);
    const samples: number[] = [];
    for (let i = 0; i < 50; i++) {
      const start = performance.now();
      await appendAudit(dir, { event: 'plan_created', plan_id: 'a'.repeat(32), tier: 'READ', argv: classifyArgv });
      samples.push(performance.now() - start);
    }
    const p99 = percentile(samples, 99);
    console.log(
      `audit append p99: ${p99.toFixed(2)} ms (aspiration <10 ms; CI durability bound <2000 ms)`,
    );
    expect(p99).toBeLessThan(2000);
  });

  it('uses under 100 MB RSS after loading core modules', async () => {
    const rssMb = process.memoryUsage().rss / (1024 * 1024);
    expect(rssMb).toBeLessThan(100);
  });
});