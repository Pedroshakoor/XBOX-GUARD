import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { access } from 'node:fs/promises';
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { KILL_GRACE_MS, runXbox, sanitizeEnvironment } from '../src/runner.js';

const mock = resolve('test/mock-xbox.mjs');
const mockLaunch = (argv: string[], extras: Partial<Parameters<typeof runXbox>[0]> = {}) =>
  process.platform === 'win32'
    ? runXbox({ executable: process.execPath, argv: [mock, ...argv], operation: 'read', timeoutMs: 2_000, ...extras })
    : runXbox({ executable: mock, argv, operation: 'read', timeoutMs: 2_000, ...extras });
const run = (mode = 'ok', value = '', extras: Partial<Parameters<typeof runXbox>[0]> = {}) =>
  mockLaunch([mode, value], extras);

beforeAll(async () => chmod(mock, 0o755));
afterAll(async () => chmod(mock, 0o644));

describe('runXbox', () => {
  it('runs without a shell and returns successful JSON', async () => {
    const result = await run();
    expect(result).toMatchObject({ exitCode: 0, outcome: 'SUCCEEDED', stdout: '{"ok":true}' });
  });

  it('supports a fixed version probe through argv', async () => {
    const result = await mockLaunch(['--version']);
    expect(result).toMatchObject({ exitCode: 0, outcome: 'SUCCEEDED', stdout: '0.6.1\n' });
  });

  it('sanitizes inherited XBOX variables and forces JSON output', async () => {
    const env = sanitizeEnvironment({ PATH: process.env.PATH, HOME: '/tmp', XBOX_TOKEN: 'secret', XBOX_OUTPUT: 'table', OTHER: 'drop' });
    expect(env).toMatchObject({ XBOX_OUTPUT: 'json-compact', HOME: '/tmp' });
    expect(env.XBOX_TOKEN).toBeUndefined();
    expect(env.OTHER).toBeUndefined();
  });

  it('caps output and suppresses the truncated stream', async () => {
    const result = await run('large', '10000', { maxOutputBytes: 32 });
    expect(result.truncated).toBe(true);
    expect(result.stdout).toBe('');
  });

  it('streams 100 MB while retaining only the configured output cap', async () => {
    const result = await run('stream', '', { maxOutputBytes: 64 * 1024, timeoutMs: 10_000 });
    expect(result.truncated).toBe(true);
    expect(result.stdout).toBe('');
  }, 15_000);

  it('classifies write success with malformed or absent output as unknown', async () => {
    expect((await run('stdout', 'not-json', { operation: 'write' })).outcome).toBe('UNKNOWN_OUTCOME');
    expect((await run('stdout', '', { operation: 'write' })).outcome).toBe('UNKNOWN_OUTCOME');
    expect((await run('stdout', '', { operation: 'write', emptySuccess: true })).outcome).toBe('SUCCEEDED');
  });

  it('treats explicit unknown outcome, exit 3, and write exit 130 as unknown', async () => {
    expect((await run('stdout', '{"error":{"outcomeUnknown":true}}', { operation: 'write' })).outcome).toBe('UNKNOWN_OUTCOME');
    expect((await run('exit', '3', { operation: 'read' })).outcome).toBe('UNKNOWN_OUTCOME');
    expect((await run('exit', '130', { operation: 'write' })).outcome).toBe('UNKNOWN_OUTCOME');
  });

  it('reports ordinary errors as failed and never retries a 429', async () => {
    expect((await run('exit', '1', { operation: 'write' })).outcome).toBe('FAILED');
    const rateLimited = await run('stderr', '{"status":429,"retryAfterSeconds":12}', { operation: 'read' });
    expect(rateLimited).toMatchObject({ outcome: 'FAILED', retryAfterSeconds: 12 });
  });

  it('preserves human error diagnostics and treats empty data-only errors as failed', async () => {
    const human = await run('stderr-exit', 'Not signed in; run xbox login', { operation: 'read' });
    expect(human).toMatchObject({ outcome: 'FAILED', exitCode: 1, stderr: 'Not signed in; run xbox login' });
    const dataOnlyError = await run('exit', '1', { operation: 'write' });
    expect(dataOnlyError).toMatchObject({ outcome: 'FAILED', stdout: '', exitCode: 1 });
  });

  it('fails cleanly when the executable is missing', async () => {
    const result = await runXbox({ executable: resolve('/private/tmp/definitely-missing-xbox'), argv: [], operation: 'read' });
    expect(result.outcome).toBe('FAILED');
    expect(result.error).toMatch(/Could not start the Xbox CLI/);
  });

  it('times out and aborts dispatched writes as unknown', async () => {
    const timed = await run('sleep', '', { operation: 'write', timeoutMs: 30 });
    expect(timed.outcome).toBe('UNKNOWN_OUTCOME');
    const controller = new AbortController();
    const pending = run('sleep', '', { operation: 'write', signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    expect((await pending).outcome).toBe('UNKNOWN_OUTCOME');
  });

  it('kills the whole detached process group on POSIX timeout', async () => {
    if (process.platform === 'win32') return;
    const result = await run('child', '', { operation: 'read', timeoutMs: 80 });
    const pid = Number(result.stdout.trim());
    expect(Number.isInteger(pid)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, KILL_GRACE_MS + 80));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  });

  it('rejects a non-absolute executable path', async () => {
    const result = await runXbox({ executable: 'xbox', argv: [], operation: 'read' });
    expect(result.outcome).toBe('FAILED');
    expect(result.error).toMatch(/absolute/);
  });

  it('runs the mock from a directory path that contains a space', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xbox guard '));
    try {
      const spacedMock = join(dir, 'mock-xbox.mjs');
      await copyFile(mock, spacedMock);
      await chmod(spacedMock, 0o755);
      const result = process.platform === 'win32'
        ? await runXbox({ executable: process.execPath, argv: [spacedMock], operation: 'read', timeoutMs: 2_000 })
        : await runXbox({ executable: spacedMock, argv: [], operation: 'read', timeoutMs: 2_000 });
      expect(result).toMatchObject({ exitCode: 0, outcome: 'SUCCEEDED', stdout: '{"ok":true}' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('quotes Windows .cmd arguments and refuses percent', async () => {
    if (process.platform !== 'win32') return;
    const dir = await mkdtemp(join(tmpdir(), 'xbox-cmd-'));
    const outFile = join(dir, 'args.txt');
    const script = join(dir, 'echo-args.cmd');
    const captureMjs = join(dir, 'capture-argv.mjs');
    const nodeExe = process.execPath;
    await writeFile(
      captureMjs,
      [
        "import { writeFileSync } from 'node:fs';",
        'const outFile = process.argv[2];',
        'const lines = process.argv.slice(3);',
        "writeFileSync(outFile, `${lines.join('\\n')}${lines.length ? '\\n' : ''}`, 'utf8');",
      ].join('\n'),
      'utf8',
    );
    const lines = [
      '@echo off',
      `"${nodeExe.replace(/"/g, '""')}" "${captureMjs.replace(/"/g, '""')}" %*`,
      'exit /b %ERRORLEVEL%',
    ];
    await writeFile(script, `${lines.join('\r\n')}\r\n`, 'utf8');
    const forwarded = ['has space', '&', '^', '"quote"'];
    const argv = [outFile, ...forwarded];
    try {
      const result = await runXbox({ executable: script, argv, operation: 'read', timeoutMs: 5_000 });
      expect(result).toMatchObject({ exitCode: 0, outcome: 'SUCCEEDED' });
      const written = (await readFile(outFile, 'utf8')).replace(/\r\n/g, '\n').trimEnd();
      expect(written.split('\n')).toEqual(forwarded);

      const percentOut = join(dir, 'percent-blocked.txt');
      const blocked = await runXbox({ executable: script, argv: [percentOut, '%PATH%'], operation: 'read', timeoutMs: 2_000 });
      expect(blocked.outcome).toBe('FAILED');
      expect(blocked.error).toMatch(/%/);
      expect(blocked.exitCode).toBeNull();
      await expect(access(percentOut)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
