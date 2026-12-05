import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { open, lstat, readFile, rename, readdir, unlink, type FileHandle } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname } from 'node:path';
import { assertWindowsOwnerOnlyAcl, canonicalJson, readKey, withWriteLock } from './store.js';
import { redactArgs, redactText } from './redact.js';

export interface AuditEvent {
  event: string;
  plan_id?: string;
  argv?: string[];
  tier?: string;
  exit_code?: number | null;
  duration_ms?: number;
  [key: string]: unknown;
}
export interface AuditEntry extends AuditEvent { ts: string; prev_hash: string; hash: string }
interface AuditHead { segment: number; active_bytes: number; last_hash: string; entries: number; mac: string }
const ZERO_HASH = '0'.repeat(64);
const ROTATE_AT = 50 * 1024 * 1024;
const AUDIT_LOCK_WAIT_MS = 10_000;
const auditKeyByDir = new Map<string, Buffer>();
const committedHeadMacByDir = new Map<string, string>();
const privateHeadOkDirs = new Set<string>();
let heldActiveLog: { dir: string; handle: FileHandle } | undefined;

async function closeHeldActiveLog(): Promise<void> {
  if (!heldActiveLog) return;
  await heldActiveLog.handle.close();
  heldActiveLog = undefined;
}

async function appendActiveLog(dir: string, encoded: string): Promise<void> {
  if (!heldActiveLog || heldActiveLog.dir !== dir) {
    await closeHeldActiveLog();
    heldActiveLog = {
      dir,
      handle: await open(logPath(dir, 0), constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600),
    };
  }
  await heldActiveLog.handle.writeFile(encoded);
  await heldActiveLog.handle.sync();
}

async function auditKey(dir: string): Promise<Buffer> {
  const cached = auditKeyByDir.get(dir);
  if (cached) return cached;
  const key = await readKey(dir);
  auditKeyByDir.set(dir, key);
  return key;
}

function digest(value: unknown): string { return createHash('sha256').update(canonicalJson(value)).digest('hex'); }
function headMac(key: Buffer, head: Omit<AuditHead, 'mac'>): string { return createHmac('sha256', key).update(canonicalJson(head)).digest('hex'); }
function safeEqual(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(left) || !/^[a-f0-9]{64}$/.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}
function logPath(dir: string, segment: number): string { return join(dir, segment === 0 ? 'audit.jsonl' : `audit.${segment}.jsonl`); }

function assertPrivateAuditFileStats(info: Awaited<ReturnType<typeof lstat>>, path: string, unsafeMessage: string): void {
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(unsafeMessage);
  if (process.platform === 'win32') {
    assertWindowsOwnerOnlyAcl(path);
    return;
  }
  if (typeof info.mode === 'bigint') throw new Error(unsafeMessage);
  if ((info.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && info.uid !== process.getuid())) throw new Error(unsafeMessage);
}

async function privateHead(dir: string): Promise<void> {
  const path = join(dir, 'audit.head');
  try {
    assertPrivateAuditFileStats(await lstat(path), path, 'Unsafe audit head permissions or ownership.');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

async function atomicWrite(path: string, contents: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try { await file.writeFile(contents); await file.sync(); } finally { await file.close(); }
  try {
    await rename(temporary, path);
    const dir = await open(dirname(path), 'r');
    try { await dir.sync(); } finally { await dir.close(); }
  } catch (error) { await unlink(temporary).catch(() => undefined); throw error; }
}

async function ensurePrivateHead(dir: string): Promise<void> {
  if (privateHeadOkDirs.has(dir)) return;
  await privateHead(dir);
  privateHeadOkDirs.add(dir);
}

async function readHead(dir: string): Promise<AuditHead | undefined> {
  const path = join(dir, 'audit.head');
  let raw: string;
  try { raw = await readFile(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  await ensurePrivateHead(dir);
  const head = JSON.parse(raw) as AuditHead;
  const { mac, ...body } = head;
  if (!Number.isSafeInteger(head.segment) || head.segment < 0 || !Number.isSafeInteger(head.active_bytes) || head.active_bytes < 0 || !Number.isSafeInteger(head.entries) || head.entries < 0 || !/^[a-f0-9]{64}$/.test(head.last_hash) || !safeEqual(mac, headMac(await auditKey(dir), body))) throw new Error('Audit head authentication failed.');
  return head;
}

async function assertPrivateLog(path: string): Promise<void> {
  assertPrivateAuditFileStats(await lstat(path), path, 'Unsafe audit log permissions or ownership.');
}

async function readLastJsonlLine(path: string, activeBytes: number): Promise<string> {
  if (activeBytes < 1) throw new Error('Audit tail is missing.');
  const file = await open(path, 'r');
  try {
    const trailing = Buffer.alloc(1);
    await file.read(trailing, 0, 1, activeBytes - 1);
    if (trailing[0] !== 0x0a) throw new Error('Audit tail length does not match its authenticated head.');
    const contentEnd = activeBytes - 1;
    const window = 65_536;
    let end = contentEnd;
    while (end > 0) {
      const start = Math.max(0, end - window);
      const length = end - start;
      const chunk = Buffer.alloc(length);
      await file.read(chunk, 0, length, start);
      const text = chunk.toString('utf8');
      const newline = text.lastIndexOf('\n');
      if (newline >= 0) return text.slice(newline + 1);
      end = start;
    }
    const line = Buffer.alloc(contentEnd);
    await file.read(line, 0, contentEnd, 0);
    return line.toString('utf8');
  } finally {
    await file.close();
  }
}

async function auditFilesExist(dir: string): Promise<boolean> {
  return (await readdir(dir)).some((name) => name === 'audit.jsonl' || /^audit\.\d+\.jsonl$/.test(name));
}

async function verifyAppendHead(dir: string, head: AuditHead): Promise<void> {
  if (head.segment > 0) {
    const files = (await readdir(dir)).filter((name) => /^audit\.\d+\.jsonl$/.test(name)).map((name) => Number(name.slice(6, -6)));
    if (files.length !== head.segment || files.some((segment, index) => segment !== index + 1)) throw new Error('Audit segment inventory does not match its authenticated head.');
  }
  const currentPath = logPath(dir, 0);
  if (head.active_bytes === 0) {
    const exists = await lstat(currentPath).then(() => true).catch(() => false);
    if (exists) throw new Error('Audit active segment is not empty as expected.');
    return;
  }
  const logInfo = await lstat(currentPath);
  assertPrivateAuditFileStats(logInfo, currentPath, 'Unsafe audit log permissions or ownership.');
  if (logInfo.size !== head.active_bytes) throw new Error('Audit tail length does not match its authenticated head.');
  if (committedHeadMacByDir.get(dir) === head.mac) return;
  const line = await readLastJsonlLine(currentPath, head.active_bytes);
  const tail = JSON.parse(line) as AuditEntry;
  const { hash, ...body } = tail;
  if (tail.hash !== head.last_hash || !safeEqual(hash, digest(body))) throw new Error('Audit tail does not match its authenticated head.');
}

async function persistHead(dir: string, body: Omit<AuditHead, 'mac'>, mac: string, replaceExisting = false): Promise<void> {
  const path = join(dir, 'audit.head');
  const contents = `${canonicalJson({ ...body, mac })}\n`;
  if (replaceExisting) {
    const file = await open(path, 'w', 0o600);
    try { await file.writeFile(contents); } finally { await file.close(); }
    return;
  }
  await atomicWrite(path, contents);
}

function validateLine(line: string, expectedPrevious: string): AuditEntry {
  const entry = JSON.parse(line) as AuditEntry;
  const { hash, ...body } = entry;
  if (entry.prev_hash !== expectedPrevious || !safeEqual(hash, digest(body))) throw new Error('Audit chain integrity check failed.');
  return entry;
}

export async function verifyAudit(dir: string): Promise<{ valid: true; entries: number; last_hash: string } | { valid: false; error: string }> {
  try {
    const head = await readHead(dir);
    if (!head) {
      if (await auditFilesExist(dir)) throw new Error('Audit log exists without its authenticated head.');
      return { valid: true, entries: 0, last_hash: ZERO_HASH };
    }
    const files = (await readdir(dir)).filter((name) => /^audit\.\d+\.jsonl$/.test(name)).map((name) => Number(name.slice(6, -6)));
    if (files.length !== head.segment || files.some((segment, index) => segment !== index + 1)) throw new Error('Audit segment inventory does not match its authenticated head.');
    let previous = ZERO_HASH;
    let count = 0;
    for (let segment = 1; segment <= head.segment; segment++) {
      const segmentPath = logPath(dir, segment);
      await assertPrivateLog(segmentPath);
      const data = await readFile(segmentPath, 'utf8');
      if (data && !data.endsWith('\n')) throw new Error(`Audit segment ${segment} has a partial final line.`);
      for (const line of data.split('\n').filter(Boolean)) { previous = validateLine(line, previous).hash; count++; }
    }
    const activePath = logPath(dir, 0);
    await assertPrivateLog(activePath).catch((error) => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
    const active = await readFile(activePath, 'utf8').catch((error) => { if ((error as NodeJS.ErrnoException).code === 'ENOENT' && head.active_bytes === 0) return ''; throw error; });
    if (Buffer.byteLength(active) !== head.active_bytes || (active && !active.endsWith('\n'))) throw new Error('Audit tail length does not match its authenticated head.');
    for (const line of active.split('\n').filter(Boolean)) { previous = validateLine(line, previous).hash; count++; }
    if (previous !== head.last_hash || count !== head.entries) throw new Error('Audit chain does not match its authenticated head.');
    return { valid: true, entries: count, last_hash: previous };
  } catch (error) { return { valid: false, error: error instanceof Error ? error.message : String(error) }; }
}

export async function appendAuditLocked(dir: string, event: AuditEvent): Promise<AuditEntry> {
  const head = await readHead(dir);
  if (head) {
    await verifyAppendHead(dir, head);
  } else if (await auditFilesExist(dir)) {
    throw new Error('Audit log exists without its authenticated head.');
  }
  let segment = head?.segment ?? 0;
  let activeBytes = head?.active_bytes ?? 0;
  const priorHash = head?.last_hash ?? ZERO_HASH;
  const safeEvent = { ...event };
  if (Array.isArray(safeEvent.argv)) safeEvent.argv = redactArgs(safeEvent.argv);
  for (const [key, value] of Object.entries(safeEvent)) if (typeof value === 'string') safeEvent[key] = redactText(value);
  const body = { ...safeEvent, ts: new Date().toISOString(), prev_hash: priorHash };
  const hash = digest(body);
  const entry = { ...body, hash } as AuditEntry;
  const encoded = `${canonicalJson(entry)}\n`;
  if (activeBytes > 0 && activeBytes + Buffer.byteLength(encoded) > ROTATE_AT) {
    const current = logPath(dir, 0);
    const archive = logPath(dir, segment + 1);
    await assertPrivateLog(current);
    if (await lstat(archive).then(() => true).catch(() => false)) throw new Error('Audit archive destination already exists.');
    await rename(current, archive);
    if (heldActiveLog?.dir === dir) await closeHeldActiveLog();
    const directory = await open(dir, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
    segment++;
    activeBytes = 0;
  }
  await appendActiveLog(dir, encoded);
  activeBytes += Buffer.byteLength(encoded);
  const headBody = { segment, active_bytes: activeBytes, last_hash: hash, entries: (head?.entries ?? 0) + 1 };
  const key = await auditKey(dir);
  const mac = headMac(key, headBody);
  await persistHead(dir, headBody, mac, head !== undefined);
  committedHeadMacByDir.set(dir, mac);
  return entry;
}

export async function appendAudit(dir: string, event: AuditEvent): Promise<AuditEntry> {
  return withWriteLock(dir, () => appendAuditLocked(dir, event), AUDIT_LOCK_WAIT_MS);
}

export async function tailAudit(dir: string, limit = 20): Promise<AuditEntry[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Audit tail limit must be 1–1000.');
  return withWriteLock(dir, async () => {
    const result = await verifyAudit(dir);
    if (!result.valid) throw new Error(`Audit verification failed: ${result.error}`);
    const head = await readHead(dir);
    if (!head) return [];
    const entries: AuditEntry[] = [];
    for (let segment = 1; segment <= head.segment; segment++) {
      const text = await readFile(logPath(dir, segment), 'utf8');
      for (const line of text.split('\n').filter(Boolean)) entries.push(JSON.parse(line) as AuditEntry);
    }
    const active = await readFile(logPath(dir, 0), 'utf8').catch(() => '');
    for (const line of active.split('\n').filter(Boolean)) entries.push(JSON.parse(line) as AuditEntry);
    return entries.slice(-limit);
  }, AUDIT_LOCK_WAIT_MS);
}
