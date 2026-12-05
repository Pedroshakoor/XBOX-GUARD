import { copyFile, chmod, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const defaultMock = resolve('test/mock-xbox.mjs');

function quoteCmdPath(path: string): string {
  return `"${path.replace(/"/g, '""')}"`;
}

async function writeWindowsCmdShim(dir: string, mjsPath: string): Promise<string> {
  const cmdPath = join(dir, 'mock-xbox.cmd');
  const line = `${quoteCmdPath(process.execPath)} ${quoteCmdPath(mjsPath)} %*\r\n`;
  await writeFile(cmdPath, `@echo off\r\n${line}`, 'utf8');
  return cmdPath;
}

export async function installMockExecutable(
  dir: string,
  options?: { sourcePath?: string; script?: string },
): Promise<string> {
  const mjsPath = join(dir, 'mock-xbox.mjs');
  if (options?.script !== undefined) {
    await writeFile(mjsPath, options.script, { mode: 0o700 });
  } else {
    await copyFile(options?.sourcePath ?? defaultMock, mjsPath);
  }
  await chmod(mjsPath, 0o700);
  if (process.platform === 'win32') return writeWindowsCmdShim(dir, mjsPath);
  return mjsPath;
}