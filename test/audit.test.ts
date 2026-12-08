import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendAudit, appendAuditLocked, tailAudit, verifyAudit } from '../src/audit.js';
import { canonicalJson, initStateDir, readKey } from '../src/store.js';
import { createHmac } from 'node:crypto';

const roots: string[] = [];
const policy = {
  schemaVersion: 1, cliVersion: '0.6.1', allowedSellers: [], allowedTitleIds: [], allowedPlayFabTitleIds: [],
  allowedStoreIds: [], allowedSandboxes: [], verifiedNonprodSandboxes: [], autoApprove: [],
  timeouts: { commandMs: 30_000 }, outputCapBytes: 100_000,
};

async function makeState() {
  const dir = await mkdtemp(join(tmpdir(), 'xbox-guard-audit-'));
  roots.push(dir);
  await initStateDir(dir, policy);
  return dir;
}

afterEach(async () => { await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe('authenticated audit chain', () => {
  it('appends, authenticates the independent head and returns only verified redacted entries', async () => {
    const dir = await makeState();
    await appendAudit(dir, { event: 'plan_created', plan_id: 'a'.repeat(32), argv: ['playtest', 'get', '--session-ticket', 'private-value'], tier: 'READ' });
    await appendAudit(dir, { event: 'execution_dispatched', plan_id: 'b'.repeat(32), argv: ['xbl', 'config', 'publish', '--configset', 'cfg1'], tier: 'WRITE_PROD' });
    expect(await verifyAudit(dir)).toMatchObject({ valid: true, entries: 2 });
    const entries = await tailAudit(dir, 1);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.event).toBe('execution_dispatched');
    expect(await readFile(join(dir, 'audit.jsonl'), 'utf8')).not.toContain('private-value');
  });

  it.each([
    ['edited', (lines: string[]) => { lines[0] = lines[0]!.replace('plan_created', 'plan_denied'); }],
    ['deleted', (lines: string[]) => { lines.splice(1, 1); }],
    ['reordered', (lines: string[]) => { [lines[0], lines[1]] = [lines[1]!, lines[0]!]; }],
  ])('detects %s audit entries', async (_name, mutate) => {
    const dir = await makeState();
    await appendAudit(dir, { event: 'plan_created', plan_id: 'a'.repeat(32) });
    await appendAudit(dir, { event: 'execution_dispatched', plan_id: 'b'.repeat(32) });
    await appendAudit(dir, { event: 'execution_succeeded', plan_id: 'c'.repeat(32) });
    const path = join(dir, 'audit.jsonl');
    const lines = (await readFile(path, 'utf8')).trimEnd().split('\n');
    mutate(lines);
    await writeFile(path, `${lines.join('\n')}\n`, { mode: 0o600 });
    expect(await verifyAudit(dir)).toMatchObject({ valid: false });
  });

  it('detects tail truncation and refuses append after tail corruption', async () => {
    const dir = await makeState();
    await appendAudit(dir, { event: 'plan_created', plan_id: 'a'.repeat(32) });
    const path = join(dir, 'audit.jsonl');
    const content = await readFile(path, 'utf8');
    await writeFile(path, content.slice(0, -2), { mode: 0o600 });
    expect(await verifyAudit(dir)).toMatchObject({ valid: false });
    await expect(appendAudit(dir, { event: 'execution_dispatched' })).rejects.toThrow(/audit/i);
  });

  it('detects a modified or missing authenticated head and missing rotated segments', async () => {
    const dir = await makeState();
    await appendAudit(dir, { event: 'plan_created', plan_id: 'a'.repeat(32) });
    const headPath = join(dir, 'audit.head');
    const head = JSON.parse(await readFile(headPath, 'utf8'));
    head.entries++;
    await writeFile(headPath, JSON.stringify(head), { mode: 0o600 });
    expect(await verifyAudit(dir)).toMatchObject({ valid: false });

    const second = await makeState();
    await appendAudit(second, { event: 'plan_created', plan_id: 'b'.repeat(32) });
    await rm(join(second, 'audit.head'));
    expect(await verifyAudit(second)).toMatchObject({ valid: false });

    const third = await makeState();
    await appendAudit(third, { event: 'plan_created', plan_id: 'c'.repeat(32) });
    await writeFile(join(third, 'audit.1.jsonl'), 'extra\n', { mode: 0o600 });
    expect((await readdir(third)).includes('audit.1.jsonl')).toBe(true);
    expect(await verifyAudit(third)).toMatchObject({ valid: false });
  });

  it('serializes concurrent audit writes with bounded lock waiting', async () => {
    const dir = await makeState();
    const results = await Promise.all(Array.from({ length: 50 }, (_, index) => appendAudit(dir, { event: 'read_finished', plan_id: index.toString(16).padStart(32, '0'), tier: 'READ' })));
    expect(results).toHaveLength(50);
    expect(await verifyAudit(dir)).toMatchObject({ valid: true, entries: 50 });
  }, 60_000);

  it('rejects append when the audit log exists without its authenticated head', async () => {
    const dir = await makeState();
    await appendAudit(dir, { event: 'plan_created', plan_id: 'd'.repeat(32), tier: 'READ' });
    await rm(join(dir, 'audit.head'));
    await expect(appendAudit(dir, { event: 'execution_dispatched', plan_id: 'e'.repeat(32), tier: 'READ' })).rejects.toThrow(/authenticated head/i);
  });

  it('verifies and tails archived audit segments', async () => {
    const dir = await makeState();
    const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
    const headMac = (key: Buffer, head: Record<string, unknown>) =>
      createHmac('sha256', key).update(canonicalJson(head)).digest('hex');
    const zero = '0'.repeat(64);
    const firstBody = { event: 'plan_created', plan_id: 'a'.repeat(32), ts: '2026-12-06T00:00:00.000Z', prev_hash: zero };
    const firstHash = digest(firstBody);
    const firstEntry = { ...firstBody, hash: firstHash };
    await writeFile(join(dir, 'audit.1.jsonl'), `${canonicalJson(firstEntry)}\n`, { mode: 0o600 });
    const secondBody = { event: 'execution_dispatched', plan_id: 'b'.repeat(32), ts: '2026-12-06T00:00:01.000Z', prev_hash: firstHash };
    const secondHash = digest(secondBody);
    const secondEntry = { ...secondBody, hash: secondHash };
    await writeFile(join(dir, 'audit.jsonl'), `${canonicalJson(secondEntry)}\n`, { mode: 0o600 });
    const key = await readKey(dir);
    const headBody = { segment: 1, active_bytes: Buffer.byteLength(`${canonicalJson(secondEntry)}\n`), last_hash: secondHash, entries: 2 };
    await writeFile(join(dir, 'audit.head'), `${canonicalJson({ ...headBody, mac: headMac(key, headBody) })}\n`, { mode: 0o600 });
    expect(await verifyAudit(dir)).toMatchObject({ valid: true, entries: 2, last_hash: secondHash });
    const tail = await tailAudit(dir, 5);
    expect(tail.map((entry) => entry.event)).toEqual(['plan_created', 'execution_dispatched']);
  });

  it('re-verifies the authenticated tail after module reload and on long active segments', async () => {
    const dir = await makeState();
    const padding = 'p'.repeat(70_000);
    await appendAuditLocked(dir, { event: 'plan_created', plan_id: 'a'.repeat(32), tier: 'READ', padding });
    await appendAuditLocked(dir, { event: 'warm_cache', plan_id: 'c'.repeat(32), tier: 'READ' });
    vi.resetModules();
    const { appendAuditLocked: appendFresh } = await import('../src/audit.js');
    await appendFresh(dir, { event: 'execution_dispatched', plan_id: 'b'.repeat(32), tier: 'READ' });
    expect(await verifyAudit(dir)).toMatchObject({ valid: true, entries: 3 });
  });

  it('rotates the active audit segment when the authenticated head nears the size limit', async () => {
    const dir = await makeState();
    const ROTATE_AT = 50 * 1024 * 1024;
    const padding = 'x'.repeat(Math.max(0, ROTATE_AT - 200));
    await appendAuditLocked(dir, { event: 'plan_created', plan_id: 'a'.repeat(32), tier: 'READ', padding });
    await chmod(join(dir, 'audit.jsonl'), 0o600);
    await appendAuditLocked(dir, { event: 'execution_dispatched', plan_id: 'b'.repeat(32), tier: 'READ' });
    expect((await readdir(dir)).includes('audit.1.jsonl')).toBe(true);
    expect(await verifyAudit(dir)).toMatchObject({ valid: true, entries: 2 });
    expect(await tailAudit(dir, 10)).toHaveLength(2);
  });
});
