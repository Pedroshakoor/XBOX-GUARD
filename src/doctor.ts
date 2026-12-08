import { access, lstat, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCliVersion } from './guard.js';
import { loadInventory, parsePolicy, shippedInventoryVersions } from './policy.js';
import { redactText } from './redact.js';
import { runXbox } from './runner.js';
import { assertWindowsOwnerOnlyAcl } from './store.js';

export interface DoctorOptions {
  executable?: string;
  stateDir?: string;
  includeAuth?: boolean;
  includeContext?: boolean;
  checkInventory?: boolean;
  signal?: AbortSignal;
}

type JsonRecord = Record<string, unknown>;

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function findSignedIn(value: unknown): boolean | undefined {
  if (Array.isArray(value)) {
    for (const item of value) { const found = findSignedIn(item); if (found !== undefined) return found; }
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key.toLowerCase() === 'signedin' && typeof item === 'boolean') return item;
      const found = findSignedIn(item); if (found !== undefined) return found;
    }
  }
  return undefined;
}

function maskIdentifier(value: string): string {
  const clean = redactText(value).trim();
  return clean.length > 8 ? `${clean.slice(0, 3)}…${clean.slice(-3)}` : '[REDACTED]';
}

function safeContext(value: unknown): Record<string, string> {
  const safeKeys = new Map([
    ['sellerid', 'sellerId'], ['titleid', 'titleId'], ['playfabtitleid', 'playFabTitleId'],
    ['sandboxid', 'sandboxId'], ['storeid', 'storeId'],
  ]);
  const result: Record<string, string> = {};
  const visit = (node: unknown) => {
    if (Array.isArray(node)) { for (const item of node) visit(item); return; }
    if (!node || typeof node !== 'object') return;
    for (const [key, item] of Object.entries(node as JsonRecord)) {
      const outputKey = safeKeys.get(key.toLowerCase());
      if (outputKey && typeof item === 'string') result[outputKey] = maskIdentifier(item);
      else visit(item);
    }
  };
  visit(value);
  return result;
}

function policyAvailableReport(policy: ReturnType<typeof parsePolicy>): Record<string, unknown> {
  return {
    status: 'available', cliVersion: policy.cliVersion,
    allowedTargetCounts: {
      sellers: policy.allowedSellers.length, xboxTitles: policy.allowedTitleIds.length,
      playFabTitles: policy.allowedPlayFabTitleIds.length, stores: policy.allowedStoreIds.length,
      sandboxes: policy.allowedSandboxes.length,
    },
    autoApprove: policy.autoApprove,
    commandTimeoutMs: policy.timeouts.commandMs,
    outputCapBytes: policy.outputCapBytes,
  };
}

function windowsAclUnsafe(cause: unknown): boolean {
  return cause instanceof Error
    && (/ACL/i.test(cause.message) || /Unsafe state/i.test(cause.message));
}

async function policyStatus(stateDir: string): Promise<Record<string, unknown>> {
  const windows = process.platform === 'win32';
  try {
    if (windows) {
      assertWindowsOwnerOnlyAcl(stateDir);
    } else {
      const directory = await lstat(stateDir);
      if (!directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o077) !== 0) return { status: 'unsafe' };
    }
    const path = join(stateDir, 'policy.json');
    if (windows) {
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink()) return { status: 'unsafe' };
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' };
        throw cause;
      }
      assertWindowsOwnerOnlyAcl(path);
    } else {
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) return { status: 'unsafe' };
    }
    const policy = parsePolicy(JSON.parse(await readFile(path, 'utf8')));
    return policyAvailableReport(policy);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' };
    if (windows && windowsAclUnsafe(cause)) return { status: 'unsafe' };
    return { status: 'invalid' };
  }
}

async function executableReady(executable: string): Promise<boolean> {
  if (!isAbsolute(executable)) return false;
  try { await access(executable, constants.X_OK); return (await lstat(executable)).isFile(); } catch { return false; }
}

async function runRead(executable: string, argv: string[], timeoutMs = 10_000, signal?: AbortSignal) {
  return runXbox({ executable, argv, operation: 'read', timeoutMs, maxOutputBytes: 16 * 1024, ...(signal ? { signal } : {}) });
}

function inventoryForCliVersion(version: string): { inventory: ReturnType<typeof loadInventory> } | { error: string } {
  try {
    return { inventory: loadInventory(version) };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return { error: message };
  }
}

export async function runDoctor(options: DoctorOptions = {}): Promise<Record<string, unknown>> {
  const defaultInventory = loadInventory();
  const executable = options.executable ?? process.env.XBOX_EXECUTABLE;
  const stateDir = options.stateDir ?? process.env.XBOX_GUARD_STATE_DIR ?? join(homedir(), '.xbox-guard');
  const report: Record<string, unknown> = {
    cli: { status: 'unconfigured', supportedVersions: shippedInventoryVersions() },
    policy: await policyStatus(stateDir),
    auth: { status: options.includeAuth ? 'unavailable' : 'skipped' },
    context: { status: options.includeContext ? 'skipped' : 'skipped' },
    inventory: { status: options.checkInventory ? 'unavailable' : 'not_checked' },
  };
  if (!executable) return report;
  if (!(await executableReady(executable))) {
    report.cli = { status: 'not_found', supportedVersions: shippedInventoryVersions() };
    if (options.includeAuth) report.auth = { status: 'unavailable', reason: 'Xbox CLI is not executable.' };
    if (options.includeContext) report.context = { status: 'unavailable', reason: 'Xbox CLI is not executable.' };
    if (options.checkInventory) report.inventory = { status: 'unavailable', reason: 'Xbox CLI is not executable.' };
    return report;
  }

  const versionResult = await runRead(executable, ['--version', '--disable-telemetry'], 10_000, options.signal);
  const version = parseCliVersion(versionResult.stdout);
  const versionOk = versionResult.outcome === 'SUCCEEDED' && !versionResult.truncated && Boolean(version);
  const resolved = versionOk && version ? inventoryForCliVersion(version) : null;
  const inventory = resolved && 'inventory' in resolved ? resolved.inventory : null;
  const supported = versionOk && Boolean(inventory);
  report.cli = supported
    ? { status: 'available', version, supported: true, inventoryVersion: inventory!.cliVersion }
    : {
      status: 'unsupported_or_unavailable',
      version: version ?? null,
      ...(resolved && 'error' in resolved ? { inventoryError: resolved.error } : {}),
      supportedVersions: shippedInventoryVersions(),
    };

  let signedIn: boolean | undefined;
  if ((options.includeAuth || options.includeContext) && supported) {
    const authResult = await runRead(executable, ['auth', 'status', '--output', 'json-compact', '--disable-telemetry'], 10_000, options.signal);
    signedIn = authResult.outcome === 'SUCCEEDED' && !authResult.truncated ? findSignedIn(parseJson(authResult.stdout)) : undefined;
    if (options.includeAuth) report.auth = signedIn === undefined
      ? { status: 'unavailable' }
      : { status: signedIn ? 'signed_in' : 'signed_out' };
  } else if (options.includeAuth) {
    report.auth = { status: 'skipped', reason: 'Supported Xbox CLI is unavailable.' };
  }

  if (options.includeContext) {
    if (!supported) report.context = { status: 'unavailable', reason: 'Supported Xbox CLI is unavailable.' };
    else if (signedIn === false) report.context = { status: 'signed_out' };
    else if (signedIn !== true) report.context = { status: 'unavailable', reason: 'Authentication status could not be established.' };
    else {
      const contextResult = await runRead(executable, ['context', 'get', '--output', 'json-compact', '--disable-telemetry'], 10_000, options.signal);
      const safe = contextResult.outcome === 'SUCCEEDED' && !contextResult.truncated ? safeContext(parseJson(contextResult.stdout)) : {};
      report.context = contextResult.outcome === 'SUCCEEDED' && !contextResult.truncated
        ? { status: 'available', targets: safe }
        : { status: 'unavailable' };
    }
  }

  if (options.checkInventory) {
    if (!supported) report.inventory = { status: 'unavailable', reason: 'Supported Xbox CLI is unavailable.' };
    else {
      const checker = fileURLToPath(new URL('../scripts/check-inventory.mjs', import.meta.url));
      const pinnedInventory = fileURLToPath(new URL(`../inventory/commands.${version}.json`, import.meta.url));
      try {
        const result = await runXbox({ executable: process.execPath, argv: [checker, executable, pinnedInventory], operation: 'read', timeoutMs: 120_000, maxOutputBytes: 16 * 1024, ...(options.signal ? { signal: options.signal } : {}) });
        const detail = redactText((result.stderr || result.stdout).slice(0, 2000));
        report.inventory = result.outcome === 'SUCCEEDED' && !result.truncated
          ? { status: 'matches', detail: { untrusted_data: detail } }
          : { status: 'drift_or_unavailable', detail: { untrusted_data: detail || 'Inventory check did not complete successfully.' } };
      } catch {
        report.inventory = { status: 'unavailable' };
      }
    }
  }
  return report;
}
