import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initStateDir, approvePlan, readPlan, writePlan } from '../src/store.js';
import { installMockExecutable } from './mock-executable.js';

const roots: string[] = [];
const clients: Array<{ client: Client; transport: StdioClientTransport }> = [];
const mockTemplate = resolve('test/fixtures/mcp-xbox.mjs');
const server = resolve('dist/mcp.js');

const policy = {
  schemaVersion: 1,
  cliVersion: '0.6.1',
  allowedSellers: ['seller-1'],
  allowedTitleIds: ['title-1'],
  allowedPlayFabTitleIds: ['playfab-1'],
  allowedStoreIds: ['9N0000000000'],
  allowedSandboxes: ['XDKS.1'],
  verifiedNonprodSandboxes: ['XDKS.1'],
  autoApprove: [],
  timeouts: { commandMs: 10_000 },
  outputCapBytes: 100_000,
};

async function setupRoot(initialize = true): Promise<{ root: string; stateDir: string; executable: string }> {
  const root = await mkdtemp(join(tmpdir(), 'xbox-guard-mcp-'));
  roots.push(root);
  const stateDir = join(root, 'state');
  if (initialize) await initStateDir(stateDir, policy);
  const executable = await installMockExecutable(root, { sourcePath: mockTemplate });
  return { root, stateDir, executable };
}

async function connect(stateDir: string, xboxExecutable: string): Promise<{ client: Client; transport: StdioClientTransport }> {
  const client = new Client({ name: 'xbox-guard-conformance-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [server],
    env: {
      XBOX_EXECUTABLE: xboxExecutable,
      XBOX_GUARD_STATE_DIR: stateDir,
      PATH: process.env.PATH ?? '',
    },
    stderr: 'pipe',
  });
  clients.push({ client, transport });
  await client.connect(transport);
  return { client, transport };
}

async function close(client: Client, transport: StdioClientTransport): Promise<void> {
  await client.close().catch(() => undefined);
  await transport.close().catch(() => undefined);
  const index = clients.findIndex((item) => item.client === client);
  if (index >= 0) clients.splice(index, 1);
}

function textOf(result: unknown): string {
  if (result === null || typeof result !== 'object' || !Array.isArray((result as Record<string, unknown>).content)) return '';
  return ((result as { content: unknown[] }).content)
    .filter((item): item is { type: string; text?: string } => item !== null && typeof item === 'object' && 'type' in item)
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text ?? '').join('\n');
}

function payloadOf(result: unknown): Record<string, unknown> {
  const structuredContent = result !== null && typeof result === 'object' ? (result as Record<string, unknown>).structuredContent : undefined;
  if (structuredContent && typeof structuredContent === 'object') {
    const structured = structuredContent as Record<string, unknown>;
    if (structured.result !== null && typeof structured.result === 'object' && !Array.isArray(structured.result)) return structured.result as Record<string, unknown>;
    return structured;
  }
  const text = textOf(result);
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // MCP tool text is not always JSON; keep the caller's output as text.
  }
  return { text };
}

function createArgs(): string[] {
  return [
    'playtest', 'create', '--seller-id', 'seller-1', '--store-id', '9N0000000000',
    '--name', 'Private MCP test', '--start', '2026-12-05', '--end', '2026-12-12',
  ];
}

function publishArgs(): string[] {
  return [
    'xbl', 'config', 'publish', '--seller-id', 'seller-1', '--title-id', 'title-1',
    '--scope', 'sandbox', '--sandbox-id', 'XDKS.1', '--source-sandbox-id', 'XDKS.1',
  ];
}

async function fileExists(path: string): Promise<boolean> {
  try { await readFile(path); return true; } catch { return false; }
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map(async ({ client, transport }) => {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('MCP stdio conformance', () => {
  it('exposes exactly the six intended tools and no agent approval route', async () => {
    const { stateDir, executable } = await setupRoot();
    const { client } = await connect(stateDir, executable);
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      'xbox_audit_tail', 'xbox_doctor', 'xbox_execute', 'xbox_plan', 'xbox_plan_status', 'xbox_read',
    ]);
    expect(names.some((name) => /approve|deny/i.test(name))).toBe(false);

    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
    for (const name of names) {
      const schema = byName.get(name)?.inputSchema;
      expect(schema?.type, name).toBe('object');
      expect(schema?.properties, name).toBeDefined();
    }
    expect(byName.get('xbox_read')?.inputSchema.properties).toHaveProperty('argv');
    expect(byName.get('xbox_plan')?.inputSchema.properties).toHaveProperty('argv');
    expect(byName.get('xbox_execute')?.inputSchema.properties).toHaveProperty('plan_id');
    expect(byName.get('xbox_plan_status')?.inputSchema.properties).toHaveProperty('plan_id');
    expect(byName.get('xbox_audit_tail')?.inputSchema.properties).toHaveProperty('limit');
    expect(byName.get('xbox_doctor')?.inputSchema.properties).toHaveProperty('includeAuth');
  });

  it('keeps stdout protocol-only for SDK client requests', async () => {
    const { stateDir, executable } = await setupRoot();
    const { client, transport } = await connect(stateDir, executable);
    const child = (transport as unknown as { _process?: ChildProcess })._process;
    expect(child?.stdout).toBeDefined();
    const chunks: Buffer[] = [];
    child!.stdout!.on('data', (chunk: Buffer | string) => chunks.push(Buffer.from(chunk)));

    const listed = await client.listTools();
    expect(listed.tools).toHaveLength(6);
    const raw = Buffer.concat(chunks).toString('utf8');
    expect(raw.length).toBeGreaterThan(0);
    expect(raw.endsWith('\n')).toBe(true);
    const lines = raw.split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const message = JSON.parse(line) as Record<string, unknown>;
      expect(message.jsonrpc).toBe('2.0');
      expect(message.result).toBeDefined();
    }
  });

  it('blocks hostile inputs and refuses execute until human-side approval', async () => {
    const { root, stateDir, executable } = await setupRoot();
    const { client } = await connect(stateDir, executable);
    const hostileRead = await client.callTool({
      name: 'xbox_read',
      arguments: { argv: ['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000000', '--confirm'] },
    });
    expect(hostileRead.isError).toBe(true);

    const malformed = await client.callTool({ name: 'xbox_read', arguments: { argv: 'playtest list' } });
    expect(malformed.isError).toBe(true);

    const forbiddenApprovalTool = await client.callTool({ name: 'xbox_approve', arguments: { plan_id: '0'.repeat(32) } })
      .then((result) => ({ result }), (error: unknown) => ({ error }));
    expect('error' in forbiddenApprovalTool || forbiddenApprovalTool.result.isError).toBe(true);

    const planned = await client.callTool({ name: 'xbox_plan', arguments: { argv: createArgs() } });
    expect(planned.isError).toBe(false);
    const plan = payloadOf(planned);
    expect(typeof plan.plan_id).toBe('string');
    expect(plan.state).toBe('PROPOSED');

    const refused = await client.callTool({ name: 'xbox_execute', arguments: { plan_id: plan.plan_id } });
    expect(refused.isError).toBe(true);
    expect(await fileExists(join(root, 'writes.jsonl'))).toBe(false);
    expect(await readdir(join(stateDir, 'plans'))).toHaveLength(1);

    await approvePlan(stateDir, String(plan.plan_id));
    const executed = await client.callTool({ name: 'xbox_execute', arguments: { plan_id: plan.plan_id } });
    expect(executed.isError).toBe(false);
    expect(payloadOf(executed).outcome).toBe('SUCCEEDED');
    expect(await fileExists(join(root, 'writes.jsonl'))).toBe(true);
  });

  it('serves reads, propagates cancellation, and caps oversized output', async () => {
    const { root, stateDir, executable } = await setupRoot();
    const { client } = await connect(stateDir, executable);
    const read = await client.callTool({
      name: 'xbox_read',
      arguments: { argv: ['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000000'] },
    });
    expect(read.isError).toBe(false);

    const abort = new AbortController();
    const slowRead = client.callTool({
      name: 'xbox_read',
      arguments: { argv: ['playfab', 'title-data', 'get', '--playfab-title-id', 'playfab-1', '--key', 'slow'] },
    }, undefined, { signal: abort.signal });
    await new Promise((resolve) => setTimeout(resolve, 150));
    abort.abort();
    const cancelled = await Promise.race([
      slowRead.then((result) => ({ result }), (error: unknown) => ({ error })),
      new Promise<{ timeout: true }>((resolve) => setTimeout(() => resolve({ timeout: true }), 5_000)),
    ]);
    expect('timeout' in cancelled).toBe(false);
    if ('result' in cancelled) expect(cancelled.result.isError).toBe(true);
    else expect(cancelled.error).toBeDefined();
    expect(await fileExists(join(root, 'writes.jsonl'))).toBe(false);

    const large = await client.callTool({
      name: 'xbox_read',
      arguments: { argv: ['playfab', 'title-data', 'get', '--playfab-title-id', 'playfab-1', '--key', 'large'] },
    });
    expect(large.isError).toBe(false);
    const largeResult = payloadOf(large);
    expect(largeResult.truncated).toBe(true);
    expect(textOf(large).length).toBeLessThan(200_000);
    expect(await fileExists(join(root, 'writes.jsonl'))).toBe(false);
  }, 20_000);

  it('retries guard initialization after a missing state directory is provisioned', async () => {
    const { stateDir, executable } = await setupRoot(false);
    const { client } = await connect(stateDir, executable);
    const args = ['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000000'];
    const first = await client.callTool({ name: 'xbox_read', arguments: { argv: args } });
    expect(first.isError).toBe(true);

    await initStateDir(stateDir, policy);
    const retried = await client.callTool({ name: 'xbox_read', arguments: { argv: args } });
    expect(retried.isError).toBe(false);
  });

  it('handles 50 concurrent reads and recovers a persisted in-flight plan after server restart', async () => {
    const { root, stateDir, executable } = await setupRoot();
    let { client, transport } = await connect(stateDir, executable);
    const reads = await Promise.all(Array.from({ length: 50 }, () => client.callTool({
      name: 'xbox_read',
      arguments: { argv: ['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000000'] },
    })));
    expect(reads.every((result) => !result.isError)).toBe(true);

    const planned = await client.callTool({ name: 'xbox_plan', arguments: { argv: publishArgs() } });
    expect(planned.isError).toBe(false);
    const planId = String(payloadOf(planned).plan_id);
    const plan = await readPlan(stateDir, planId);
    await writePlan(stateDir, { ...plan, state: 'EXECUTING' });
    await close(client, transport);

    ({ client, transport } = await connect(stateDir, executable));
    const recovered = await client.callTool({ name: 'xbox_plan_status', arguments: { plan_id: planId } });
    expect(recovered.isError).toBe(false);
    expect(payloadOf(recovered).state).toBe('UNKNOWN_OUTCOME');
    expect(await fileExists(join(root, 'writes.jsonl'))).toBe(false);
  }, 60_000);
});
