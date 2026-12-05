import { spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hostname, homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { open, lstat, mkdir, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { parsePolicy, type Policy } from './policy.js';

export type PlanState = 'PROPOSED' | 'APPROVED' | 'DENIED' | 'EXPIRED' | 'EXECUTING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN_OUTCOME';
export interface PlanData {
  plan_id: string;
  created_at: string;
  expires_at: string;
  argv: string[];
  cli_version: string;
  target: unknown;
  tier: string;
  reasons: string[];
  preview: string;
  argv_hash: string;
  state: PlanState;
  approval_mac?: string;
  mac?: string;
  [key: string]: unknown;
}
export interface PlanRecord extends PlanData { mac: string }
export type NewPlan = Pick<PlanData, 'plan_id' | 'created_at' | 'expires_at' | 'argv' | 'cli_version' | 'target' | 'tier' | 'reasons' | 'preview' | 'argv_hash'> & Record<string, unknown>;

export interface Store { dir: string; key: Buffer; policy: Policy }
const PLAN_ID = /^[a-f0-9]{32}$/;
const states = new Set<PlanState>(['PROPOSED', 'APPROVED', 'DENIED', 'EXPIRED', 'EXECUTING', 'SUCCEEDED', 'FAILED', 'UNKNOWN_OUTCOME']);

export function canonicalJson(value: unknown): string {
  if (value === undefined) throw new TypeError('Canonical JSON cannot encode undefined.');
  if (value === null || typeof value !== 'object') return JSON.stringify(value) as string;
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).filter((key) => object[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
}

function hmac(key: Buffer, value: string): string { return createHmac('sha256', key).update(value).digest('hex'); }
function equalHex(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
function planMac(key: Buffer, record: PlanData): string {
  const { mac: _mac, ...semantics } = record as PlanRecord;
  return hmac(key, canonicalJson(semantics));
}

export function approvalMac(key: Buffer, record: Pick<PlanRecord, 'plan_id' | 'argv_hash' | 'expires_at'>): string {
  return hmac(key, canonicalJson({ plan_id: record.plan_id, argv_hash: record.argv_hash, expires_at: record.expires_at }));
}

export function verifyApproval(key: Buffer, record: PlanRecord): boolean {
  return typeof record.approval_mac === 'string' && equalHex(record.approval_mac, approvalMac(key, record));
}

const WINDOWS_SYSTEM_PRINCIPAL = 'NT AUTHORITY\\SYSTEM';
const WINDOWS_ADMINISTRATORS_PRINCIPAL = 'BUILTIN\\Administrators';
const WINDOWS_ACL_SPAWN_TIMEOUT_MS = 5_000;

let cachedWindowsWhoamiPrincipal: string | undefined;

function windowsWhoami(): string {
  if (cachedWindowsWhoamiPrincipal !== undefined) return cachedWindowsWhoamiPrincipal;
  const result = spawnSync('whoami', [], { encoding: 'utf8', windowsHide: true, shell: false, timeout: WINDOWS_ACL_SPAWN_TIMEOUT_MS });
  if (result.error || result.status !== 0) throw new Error('Cannot determine the Windows account for state storage ACL checks.');
  const principal = result.stdout.trim();
  if (!principal) throw new Error('Cannot determine the Windows account for state storage ACL checks.');
  cachedWindowsWhoamiPrincipal = principal;
  return principal;
}

function runIcacls(args: string[], context: string): void {
  const result = spawnSync('icacls', args, { encoding: 'utf8', windowsHide: true, shell: false, timeout: WINDOWS_ACL_SPAWN_TIMEOUT_MS });
  if (result.error || result.status !== 0) {
    const detail = (result.stderr || result.stdout || result.error?.message || 'icacls failed').trim();
    throw new Error(`${context}: ${detail}`);
  }
}

function applyWindowsOwnerOnlyAcl(path: string, directory: boolean): void {
  const principal = windowsWhoami();
  const rights = directory ? '(OI)(CI)F' : 'F';
  runIcacls(
    [
      path,
      '/inheritance:r',
      '/grant:r',
      `${principal}:${rights}`,
      '/grant:r',
      `${WINDOWS_SYSTEM_PRINCIPAL}:${rights}`,
      '/grant:r',
      `${WINDOWS_ADMINISTRATORS_PRINCIPAL}:${rights}`,
    ],
    `Cannot set owner-only ACL on state path: ${path}`,
  );
}

function windowsPrincipalAllowed(identity: string, owner: string): boolean {
  const upper = identity.toUpperCase();
  if (upper === WINDOWS_SYSTEM_PRINCIPAL.toUpperCase()) return true;
  if (upper === WINDOWS_ADMINISTRATORS_PRINCIPAL.toUpperCase()) return true;
  return windowsPrincipalMatches(identity, owner);
}

function windowsPrincipalMatches(candidate: string, owner: string): boolean {
  const upper = candidate.toUpperCase();
  const ownerUpper = owner.toUpperCase();
  if (upper === ownerUpper) return true;
  const ownerShort = ownerUpper.includes('\\') ? ownerUpper.slice(ownerUpper.indexOf('\\') + 1) : ownerUpper;
  const candidateShort = upper.includes('\\') ? upper.slice(upper.indexOf('\\') + 1) : upper;
  return candidateShort === ownerShort;
}

function parseWindowsIcaclsIdentities(stdout: string, path: string): string[] {
  const identities: string[] = [];
  const pathLower = path.toLowerCase();
  const acePattern = /([^\r\n:]+):\(([^)]*)\)/g;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^Successfully processed/i.test(trimmed)) continue;
    let rest = trimmed;
    if (rest.toLowerCase().startsWith(pathLower)) rest = rest.slice(path.length).trimStart();
    acePattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = acePattern.exec(rest)) !== null) {
      const identity = match[1]!.trim();
      if (identity) identities.push(identity);
    }
  }
  return identities;
}

export function assertWindowsOwnerOnlyAcl(path: string): void {
  const owner = windowsWhoami();
  const result = spawnSync('icacls', [path], { encoding: 'utf8', windowsHide: true, shell: false, timeout: WINDOWS_ACL_SPAWN_TIMEOUT_MS });
  if (result.error || result.status !== 0) throw new Error(`Cannot verify Windows ACL on state path: ${path}`);
  const identities = parseWindowsIcaclsIdentities(result.stdout, path);
  if (identities.length === 0) throw new Error(`Cannot verify Windows ACL on state path: ${path}`);
  const disallowed = identities.filter((identity) => !windowsPrincipalAllowed(identity, owner));
  if (disallowed.length) {
    throw new Error(`Unsafe state path ACL (not owner-only): ${path}; identities: ${identities.join(', ')}`);
  }
}

async function assertPrivateRegularFile(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Unsafe state file permissions or ownership: ${path}`);
  if (process.platform === 'win32') {
    assertWindowsOwnerOnlyAcl(path);
    return;
  }
  if ((info.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && info.uid !== process.getuid())) {
    throw new Error(`Unsafe state file permissions or ownership: ${path}`);
  }
}

async function assertPrivateDirectory(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Unsafe state directory: ${path}`);
  if (process.platform === 'win32') {
    assertWindowsOwnerOnlyAcl(path);
    return;
  }
  if ((info.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && info.uid !== process.getuid())) throw new Error(`Unsafe state directory: ${path}`);
}

async function ensureDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') applyWindowsOwnerOnlyAcl(path, true);
  await assertPrivateDirectory(path);
}

/** After rename, POSIX needs the parent directory entry synced; Windows cannot fsync directory handles. */
export async function syncParentDirectoryAfterRename(filePath: string): Promise<void> {
  if (process.platform === 'win32') return;
  const directory = await open(dirname(filePath), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}

async function createPrivateFile(path: string, contents: Buffer | string): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try { await handle.writeFile(contents); await handle.sync(); } finally { await handle.close(); }
  if (process.platform === 'win32') applyWindowsOwnerOnlyAcl(path, false);
}

async function atomicPrivateWrite(path: string, contents: string | Buffer): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
  await createPrivateFile(temporary, contents);
  try {
    await rename(temporary, path);
    await syncParentDirectoryAfterRename(path);
  } catch (error) { await unlink(temporary).catch(() => undefined); throw error; }
}

const EMPTY_POLICY = {
  schemaVersion: 1, cliVersion: '0.6.1', allowedSellers: [], allowedTitleIds: [],
  allowedPlayFabTitleIds: [], allowedStoreIds: [], allowedSandboxes: [],
  verifiedNonprodSandboxes: [], autoApprove: [], timeouts: { commandMs: 30_000 }, outputCapBytes: 100_000,
};

export async function initStateDir(dir = join(homedir(), '.xbox-guard'), rawPolicy: unknown = EMPTY_POLICY): Promise<Store> {
  await ensureDirectory(dir);
  await ensureDirectory(join(dir, 'plans'));
  const entries = await readdir(dir);
  const durableStateExists = entries.some((name) => name === 'audit.jsonl' || name === 'audit.head' || /^audit\.\d+\.jsonl$/.test(name))
    || (await readdir(join(dir, 'plans'))).some((name) => name.endsWith('.json'));
  if (durableStateExists && (!entries.includes('key') || !entries.includes('policy.json'))) throw new Error('Refusing to recreate a missing key or policy while plans or audit state exists.');
  const keyPath = join(dir, 'key');
  try { await createPrivateFile(keyPath, randomBytes(32)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  await assertPrivateRegularFile(keyPath);
  const key = await readFile(keyPath);
  if (key.length !== 32) throw new Error('State key must contain exactly 32 bytes.');
  const policyPath = join(dir, 'policy.json');
  try { await createPrivateFile(policyPath, `${canonicalJson(parsePolicy(rawPolicy))}\n`); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  await assertPrivateRegularFile(policyPath);
  const policy = parsePolicy(JSON.parse(await readFile(policyPath, 'utf8')));
  return { dir, key, policy };
}

export async function openStateDir(dir = join(homedir(), '.xbox-guard')): Promise<Store> {
  await assertPrivateDirectory(dir);
  await assertPrivateDirectory(join(dir, 'plans'));
  return reloadStorePolicy(dir);
}

/** Re-reads key and policy after startup validation; avoids repeating directory ACL checks on hot paths. */
export async function reloadStorePolicy(dir: string): Promise<Store> {
  const key = await readKey(dir);
  const policyPath = join(dir, 'policy.json');
  await assertPrivateRegularFile(policyPath);
  const policy = parsePolicy(JSON.parse(await readFile(policyPath, 'utf8')));
  return { dir, key, policy };
}

export async function readKey(dir: string): Promise<Buffer> {
  const path = join(dir, 'key');
  await assertPrivateRegularFile(path);
  const key = await readFile(path);
  if (key.length !== 32) throw new Error('State key must contain exactly 32 bytes.');
  return key;
}

async function removeStaleLock(path: string): Promise<boolean> {
  const recoveryPath = `${path}.recovery`;
  let recovery;
  try { recovery = await open(recoveryPath, 'wx', 0o600); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
  if (process.platform === 'win32') applyWindowsOwnerOnlyAcl(recoveryPath, false);
  const recoveryIdentity = await recovery.stat();
  try {
  let before;
  try { before = await lstat(path); } catch { return true; }
  if (!before.isFile() || before.isSymbolicLink()) throw new Error('Write lock is not a regular file.');
  let owner: { pid?: number; host?: string };
  try { owner = JSON.parse(await readFile(path, 'utf8')); }
  catch {
    if (Date.now() - before.mtimeMs < 1_000) return false;
    throw new Error('Write lock is malformed; inspect it before recovery.');
  }
  if (owner.host !== hostname() || !Number.isSafeInteger(owner.pid) || !owner.pid) throw new Error('Write lock owner cannot be checked safely.');
  try { process.kill(owner.pid!, 0); return false; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
  const after = await lstat(path).catch(() => undefined);
  if (after && (after.dev !== before.dev || after.ino !== before.ino)) return false;
  await unlink(path).catch((error) => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
  return true;
  } finally {
    await recovery.close();
    const current = await lstat(recoveryPath).catch(() => undefined);
    if (current && current.dev === recoveryIdentity.dev && current.ino === recoveryIdentity.ino) await unlink(recoveryPath).catch(() => undefined);
  }
}

export async function withWriteLock<T>(dir: string, operation: () => Promise<T>, waitMs = 0): Promise<T> {
  const path = join(dir, 'write.lock');
  const deadline = Date.now() + Math.max(0, waitMs);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  while (!handle) {
    try { handle = await open(path, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await removeStaleLock(path)) continue;
      if (waitMs <= 0 || Date.now() >= deadline) throw new Error('Another xbox-guard state operation is in progress.');
      await new Promise((resolve) => setTimeout(resolve, Math.min(10, deadline - Date.now())));
    }
  }
  const identity = await handle.stat();
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, host: hostname(), token: randomBytes(16).toString('hex') }));
    if (process.platform === 'win32') {
      await handle.sync();
      await handle.close();
      handle = undefined;
      applyWindowsOwnerOnlyAcl(path, false);
    }
    return await operation();
  }
  finally {
    if (handle) await handle.close();
    const current = await lstat(path).catch(() => undefined);
    if (current && current.dev === identity.dev && current.ino === identity.ino) await unlink(path).catch(() => undefined);
  }
}

function planPath(dir: string, id: string): string {
  if (!PLAN_ID.test(id)) throw new Error('Invalid plan id.');
  return join(dir, 'plans', `${id}.json`);
}

export async function writePlan(dir: string, record: PlanData): Promise<PlanRecord> {
  if (!PLAN_ID.test(record.plan_id) || !states.has(record.state) || !/^[a-f0-9]{64}$/.test(record.argv_hash)) throw new Error('Invalid plan record.');
  const key = await readKey(dir);
  const stored = { ...record, mac: planMac(key, record) } as PlanRecord;
  await atomicPrivateWrite(planPath(dir, record.plan_id), `${canonicalJson(stored)}\n`);
  return stored;
}

export async function readPlan(dir: string, id: string): Promise<PlanRecord> {
  const path = planPath(dir, id);
  await assertPrivateRegularFile(path);
  const record = JSON.parse(await readFile(path, 'utf8')) as PlanRecord;
  if (!record || record.plan_id !== id || !states.has(record.state) || !/^[a-f0-9]{64}$/.test(record.argv_hash) || !equalHex(record.mac, planMac(await readKey(dir), record))) throw new Error('Plan authentication failed.');
  return record;
}

export async function createPlan(dir: string, record: NewPlan): Promise<PlanRecord> {
  await lstat(planPath(dir, record.plan_id)).then(() => { throw new Error('Plan id already exists.'); }).catch((error) => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
  return writePlan(dir, { ...record, state: 'PROPOSED' });
}

export async function listPlans(dir: string): Promise<PlanRecord[]> {
  const ids = (await readdir(join(dir, 'plans'))).filter((name) => /^[a-f0-9]{32}\.json$/.test(name)).map((name) => name.slice(0, -5)).sort();
  const result: PlanRecord[] = [];
  for (const id of ids) result.push(await readPlan(dir, id));
  return result;
}

const transitions: Record<PlanState, PlanState[]> = {
  PROPOSED: ['APPROVED', 'DENIED', 'EXPIRED'], APPROVED: ['EXECUTING', 'EXPIRED'], DENIED: [], EXPIRED: [],
  EXECUTING: ['SUCCEEDED', 'FAILED', 'UNKNOWN_OUTCOME'], SUCCEEDED: [], FAILED: [], UNKNOWN_OUTCOME: [],
};

export async function transitionPlan(dir: string, id: string, state: PlanState, patch: Record<string, unknown> = {}): Promise<PlanRecord> {
  return withWriteLock(dir, async () => {
    const current = await readPlan(dir, id);
    if (!transitions[current.state].includes(state)) throw new Error(`Illegal plan transition ${current.state} -> ${state}.`);
    const { mac: _mac, ...semantics } = { ...current, ...patch, plan_id: current.plan_id, state };
    return writePlan(dir, semantics as PlanData);
  });
}

export async function approvePlan(dir: string, id: string): Promise<PlanRecord> {
  return withWriteLock(dir, async () => {
    const current = await readPlan(dir, id);
    if (current.state !== 'PROPOSED') throw new Error(`Plan cannot be approved from ${current.state}.`);
    if (Date.parse(current.expires_at) <= Date.now()) return writePlan(dir, { ...current, state: 'EXPIRED' });
    const key = await readKey(dir);
    return writePlan(dir, { ...current, state: 'APPROVED', approval_mac: approvalMac(key, current) });
  });
}

export async function markInterruptedPlansUnknown(dir: string): Promise<string[]> {
  return withWriteLock(dir, async () => {
    const interrupted = (await listPlans(dir)).filter((plan) => plan.state === 'EXECUTING');
    for (const plan of interrupted) await writePlan(dir, { ...plan, state: 'UNKNOWN_OUTCOME', interrupted_at: new Date().toISOString() });
    return interrupted.map((plan) => plan.plan_id);
  });
}

export function canonicalArgvHash(argv: readonly string[]): string { return createHash('sha256').update(canonicalJson(argv)).digest('hex'); }
