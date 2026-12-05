import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 100 * 1024;
export const KILL_GRACE_MS = 250;

export type RunOperation = 'read' | 'write';
export type RunOutcome = 'SUCCEEDED' | 'FAILED' | 'UNKNOWN_OUTCOME';

export interface RunOptions {
  executable: string;
  argv: string[];
  operation: RunOperation;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  emptySuccess?: boolean;
}

export interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
  outcome: RunOutcome;
  retryAfterSeconds?: number;
  error?: string;
}

type JsonRecord = Record<string, unknown>;
type Termination = 'timeout' | 'abort';
type CapturedStream = { chunks: Buffer[]; truncated: boolean };

function optionError(options: RunOptions): string | undefined {
  if (!isAbsolute(options.executable)) return 'The Xbox executable path must be absolute.';
  if (!Array.isArray(options.argv) || options.argv.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
    return 'Arguments must be strings without NUL bytes.';
  }
  if (!['read', 'write'].includes(options.operation)) return 'Operation must be read or write.';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return 'Timeout must be a positive number of milliseconds.';
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0) return 'Output limit must be a non-negative integer number of bytes.';
  return undefined;
}

export function sanitizeEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const allowed = new Set(['path', 'home', 'userprofile', 'appdata', 'localappdata', 'temp', 'tmp', 'systemroot', 'lang']);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    const normalized = key.toLowerCase();
    if (value !== undefined && (allowed.has(normalized) || normalized.startsWith('xdg_'))) env[key] = value;
  }
  env.XBOX_OUTPUT = 'json-compact';
  return env;
}

function windowsSystemRoot(env: NodeJS.ProcessEnv): string | undefined {
  return Object.entries(env).find(([key]) => key.toLowerCase() === 'systemroot')?.[1];
}

function windowsKillPath(env: NodeJS.ProcessEnv): string | undefined {
  const root = windowsSystemRoot(env);
  if (!root) return undefined;
  const candidate = join(root, 'System32', 'taskkill.exe');
  return existsSync(candidate) ? candidate : undefined;
}

function windowsCmdPath(env: NodeJS.ProcessEnv): string | undefined {
  const root = windowsSystemRoot(env);
  if (!root) return undefined;
  const candidate = join(root, 'System32', 'cmd.exe');
  return existsSync(candidate) ? candidate : undefined;
}

function isWindowsBatchExecutable(executable: string): boolean {
  return /\.(cmd|bat)$/i.test(executable);
}

function quoteWindowsCmdArgument(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function windowsBatchSpawnRefusal(executable: string, argv: string[]): string | undefined {
  for (const value of [executable, ...argv]) {
    if (/[\r\n%]/.test(value)) {
      return 'Refusing to launch a Windows batch file when the executable path or an argument contains CR, LF, or %.';
    }
  }
  return undefined;
}

function spawnWindowsBatch(
  executable: string,
  argv: string[],
  env: NodeJS.ProcessEnv,
  cmdExe: string,
): ChildProcess {
  const commandLine = [executable, ...argv].map(quoteWindowsCmdArgument).join(' ');
  // /s strips one leading and trailing quote from the /c string; wrap so quoted tokens survive.
  const cmdCommand = `"${commandLine}"`;
  return spawn(cmdExe, ['/d', '/s', '/c', cmdCommand], {
    shell: false,
    windowsHide: true,
    detached: false,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsVerbatimArguments: true,
  });
}

function jsonDocuments(text: string): unknown[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    return [JSON.parse(trimmed)];
  } catch {
    const parsed: unknown[] = [];
    for (const line of trimmed.split(/\r?\n/).reverse()) {
      try {
        parsed.push(JSON.parse(line));
      } catch {
        continue;
      }
    }
    return parsed;
  }
}

function walkJson(value: unknown, visit: (record: JsonRecord) => boolean): boolean {
  if (Array.isArray(value)) return value.some((item) => walkJson(item, visit));
  if (value !== null && typeof value === 'object') {
    const record = value as JsonRecord;
    if (visit(record)) return true;
    return Object.values(record).some((item) => walkJson(item, visit));
  }
  return false;
}

function hasUnknownOutcome(...texts: string[]): boolean {
  return texts.some((text) => jsonDocuments(text).some((doc) => walkJson(doc, (record) => record.outcomeUnknown === true)));
}

function asRetrySeconds(value: unknown): number | undefined {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function retryAfterSeconds(...texts: string[]): number | undefined {
  for (const text of texts) {
    for (const doc of jsonDocuments(text)) {
      let retry: number | undefined;
      walkJson(doc, (record) => {
        const status = record.statusCode ?? record.httpStatus ?? record.status ?? record.code;
        if (status === 429 || status === '429') {
          retry = asRetrySeconds(record.retryAfterSeconds ?? record.retry_after_seconds);
        }
        return false;
      });
      if (retry !== undefined) return retry;
    }
  }
  return undefined;
}

function failedResult(error: string, operation: RunOperation): RunResult {
  return {
    exitCode: null,
    stdout: '',
    stderr: '',
    durationMs: 0,
    truncated: false,
    outcome: operation === 'write' && error.includes('cancel') ? 'UNKNOWN_OUTCOME' : 'FAILED',
    error,
  };
}

function sendSignalToTree(child: ChildProcess, signal: NodeJS.Signals): string | undefined {
  if (!child.pid) return 'The process did not expose a PID for process-tree termination.';
  try {
    process.kill(-child.pid, signal);
    return undefined;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return undefined;
    return `Could not signal the Xbox process group (${code ?? 'unknown error'}).`;
  }
}

function listDirectChildPids(parentPid: number): { pids: number[]; error?: string } {
  const result = spawnSync('pgrep', ['-P', String(parentPid)], {
    encoding: 'utf8',
    shell: false,
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    return { pids: [], error: `Could not list Xbox child processes (${code ?? 'unknown error'}).` };
  }
  if (result.status !== 0 && result.status !== 1) {
    return { pids: [], error: `Could not list Xbox child processes (exit ${result.status}).` };
  }
  const pids = (result.stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => Number(line))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
  return { pids };
}

function sendSignalToDirectChildren(parentPid: number, signal: NodeJS.Signals): string | undefined {
  const { pids, error } = listDirectChildPids(parentPid);
  if (error) return error;
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') continue;
      return `Could not signal an Xbox child process (${code ?? 'unknown error'}).`;
    }
  }
  return undefined;
}

function sendSignalToPosixTree(child: ChildProcess, signal: NodeJS.Signals): string | undefined {
  const childError = child.pid ? sendSignalToDirectChildren(child.pid, signal) : undefined;
  const groupError = sendSignalToTree(child, signal);
  return groupError ?? childError;
}

export async function runXbox(options: RunOptions): Promise<RunResult> {
  const invalid = optionError(options);
  if (invalid) return failedResult(invalid, options.operation);

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const env = sanitizeEnvironment();
  const windows = process.platform === 'win32';
  const taskkill = windows ? windowsKillPath(env) : undefined;
  if (windows && !taskkill) return failedResult('Windows process-tree termination is unavailable. Refusing to start the Xbox CLI.', options.operation);
  if (options.signal?.aborted) {
    return options.operation === 'write'
      ? { ...failedResult('The Xbox operation was cancelled before process start; reconcile before retrying.', options.operation), outcome: 'UNKNOWN_OUTCOME' }
      : failedResult('The Xbox operation was cancelled before process start.', options.operation);
  }

  const batchExecutable = windows && isWindowsBatchExecutable(options.executable);
  let batchCmdExe: string | undefined;
  if (batchExecutable) {
    const refusal = windowsBatchSpawnRefusal(options.executable, options.argv);
    if (refusal) return failedResult(refusal, options.operation);
    batchCmdExe = windowsCmdPath(env);
    if (!batchCmdExe) return failedResult('Windows cmd.exe is unavailable. Refusing to start the Xbox CLI.', options.operation);
  }

  const startedAt = Date.now();
  let child: ChildProcess;
  try {
    child = batchExecutable
      ? spawnWindowsBatch(options.executable, options.argv, env, batchCmdExe!)
      : spawn(options.executable, options.argv, {
        shell: false,
        windowsHide: true,
        detached: !windows,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
  } catch (error) {
    return failedResult(`Could not start the Xbox CLI: ${(error as Error).message}`, options.operation);
  }

  return new Promise((resolve) => {
    const stdoutCapture: CapturedStream = { chunks: [], truncated: false };
    const stderrCapture: CapturedStream = { chunks: [], truncated: false };
    let capturedBytes = 0;
    let dispatched = false;
    let termination: Termination | undefined;
    let processError: Error | undefined;
    let terminationError: string | undefined;
    let forceKillTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let stopping = false;

    const capture = (stream: CapturedStream, chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = Math.max(0, maxOutputBytes - capturedBytes);
      const kept = Math.min(remaining, bytes.byteLength);
      if (kept > 0) {
        stream.chunks.push(bytes.subarray(0, kept));
        capturedBytes += kept;
      }
      if (kept < bytes.byteLength) stream.truncated = true;
    };

    const terminate = (reason: Termination) => {
      termination ??= reason;
      if (stopping || !child.pid) return;
      stopping = true;
      if (windows) {
        const result = spawnSync(taskkill!, ['/PID', String(child.pid), '/T', '/F'], {
          encoding: 'utf8',
          shell: false,
          windowsHide: true,
          timeout: 5_000,
          env,
        });
        if (result.error || result.status !== 0) {
          terminationError = 'Windows could not confirm process-tree termination; reconcile the operation before retrying.';
          child.kill();
        }
        return;
      }
      terminationError = sendSignalToPosixTree(child, 'SIGTERM');
      forceKillTimer = setTimeout(() => {
        const forceError = sendSignalToPosixTree(child, 'SIGKILL');
        terminationError ??= forceError;
      }, KILL_GRACE_MS);
    };

    const onAbort = () => terminate('abort');
    child.once('spawn', () => {
      dispatched = true;
      timeoutTimer = setTimeout(() => terminate('timeout'), timeoutMs);
      if (options.signal?.aborted) onAbort();
    });
    child.once('error', (error) => {
      processError = error;
    });
    child.stdout?.on('data', (chunk: Buffer) => capture(stdoutCapture, chunk));
    child.stderr?.on('data', (chunk: Buffer) => capture(stderrCapture, chunk));
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.once('close', (code, signal) => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      options.signal?.removeEventListener('abort', onAbort);

      const durationMs = Date.now() - startedAt;
      const stdoutTruncated = stdoutCapture.truncated;
      const stderrTruncated = stderrCapture.truncated;
      const truncated = stdoutTruncated || stderrTruncated;
      const stdout = stdoutTruncated ? '' : Buffer.concat(stdoutCapture.chunks).toString('utf8');
      const stderr = stderrTruncated ? '' : Buffer.concat(stderrCapture.chunks).toString('utf8');
      const parsedUnknown = hasUnknownOutcome(stdout, stderr);
      const retry = retryAfterSeconds(stdout, stderr);
      let outcome: RunOutcome = 'FAILED';
      let error: string | undefined;

      if (parsedUnknown) {
        outcome = 'UNKNOWN_OUTCOME';
        error = 'The Xbox CLI reported outcomeUnknown. Read the affected state before planning another write.';
      } else if (code === 3 || (options.operation === 'write' && (termination !== undefined || code === 130 || (code === null && signal !== null)))) {
        outcome = 'UNKNOWN_OUTCOME';
        error = termination === 'timeout'
          ? `The Xbox CLI timed out after ${timeoutMs} ms. A write may have been submitted; read the affected state before retrying.`
          : termination === 'abort'
            ? 'The Xbox operation was cancelled after dispatch. A write may have been submitted; read the affected state before retrying.'
            : code === 3
              ? 'The Xbox CLI reported an unknown outcome. Read the affected state before retrying.'
              : 'The Xbox CLI was interrupted or ended without a reliable result. Read the affected state before retrying.';
      } else if (options.operation === 'write' && dispatched && truncated) {
        outcome = 'UNKNOWN_OUTCOME';
        error = 'The Xbox write output was truncated; read the affected state before retrying.';
      } else if (retry !== undefined || hasHttp429(stdout, stderr)) {
        error = retry === undefined
          ? 'The Xbox service rate-limited the request. Do not retry automatically; re-plan after the service allows it.'
          : `The Xbox service rate-limited the request. Wait ${retry} seconds, then re-plan; no retry was attempted.`;
      } else if (code === 0) {
        if (options.operation === 'write' && truncated) {
          outcome = 'UNKNOWN_OUTCOME';
          error = 'The successful write output exceeded the limit; read the affected state before retrying.';
        } else if (options.operation === 'write' && !stdout.trim() && !options.emptySuccess) {
          outcome = 'UNKNOWN_OUTCOME';
          error = 'The write returned no result without verified empty-success metadata; read the affected state before retrying.';
        } else if (options.operation === 'write' && stdout.trim() && !isSingleJson(stdout)) {
          outcome = 'UNKNOWN_OUTCOME';
          error = 'The write returned malformed or non-JSON output; read the affected state before retrying.';
        } else {
          outcome = 'SUCCEEDED';
        }
      } else if (processError && !dispatched) {
        error = `Could not start the Xbox CLI: ${processError.message}`;
      } else if (terminationError) {
        error = terminationError;
        if (options.operation === 'write' && dispatched) outcome = 'UNKNOWN_OUTCOME';
      } else if (processError) {
        error = `The Xbox process failed: ${processError.message}`;
        if (options.operation === 'write' && dispatched) outcome = 'UNKNOWN_OUTCOME';
      } else if (code !== null) {
        error = `The Xbox CLI exited with code ${code}.`;
      } else {
        error = `The Xbox CLI ended without an exit code${signal ? ` (${signal})` : ''}.`;
        if (options.operation === 'write' && dispatched) outcome = 'UNKNOWN_OUTCOME';
      }

      const result: RunResult = { exitCode: code, stdout, stderr, durationMs, truncated, outcome };
      if (error) result.error = error;
      if (retry !== undefined) result.retryAfterSeconds = retry;
      resolve(result);
    });
  });
}

function isSingleJson(text: string): boolean {
  try {
    JSON.parse(text.trim());
    return true;
  } catch {
    return false;
  }
}

function hasHttp429(...texts: string[]): boolean {
  return texts.some((text) => jsonDocuments(text).some((doc) => walkJson(doc, (record) => {
    const status = record.statusCode ?? record.httpStatus ?? record.status ?? record.code;
    return status === 429 || status === '429';
  })));
}
