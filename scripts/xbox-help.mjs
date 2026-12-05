#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TELEMETRY_FLAG = '--disable-telemetry';
const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_COMMANDS = 2000;

function fail(message, fix = 'check the xbox executable and rerun the Help capture.') {
  throw new Error(`${message}\nFix: ${fix}`);
}

function assertExecutable(executable) {
  if (!isAbsolute(executable)) fail(`xbox path must be absolute: ${executable}`, 'pass an absolute path to the installed xbox executable.');
  if (!existsSync(executable) || !statSync(executable).isFile()) fail(`xbox executable not found: ${executable}`, 'install the Xbox CLI or pass its absolute executable path.');
}

function run(executable, args) {
  const result = spawnSync(executable, args, {
    encoding: 'utf8',
    shell: false,
    timeout: 20_000,
    maxBuffer: MAX_OUTPUT,
  });
  if (result.error) fail(`Could not run ${executable}: ${result.error.message}`, 'check that the executable exists, can run on this OS, and is not blocked by permissions.');
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    fail(`xbox exited ${result.status ?? 'without a status'} for ${args.join(' ')}${detail ? `: ${detail}` : ''}`, 'check the installed CLI version and rerun this read-only Help command.');
  }
  return result.stdout;
}

function getVersion(executable) {
  const version = run(executable, ['--version', TELEMETRY_FLAG]).trim();
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    fail(`Unexpected xbox --version output: ${JSON.stringify(version)}`, 'run the executable with --version and confirm it reports one semantic version.');
  }
  return version;
}

function normalizeHelp(help) {
  return help
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\t ]+$/g, ''))
    .join('\n')
    .replace(/\n+$/g, '') + '\n';
}

function hashHelp(help) {
  return createHash('sha256').update(normalizeHelp(help), 'utf8').digest('hex');
}

function isHeading(line) {
  return /^[A-Z][A-Z /-]*$/.test(line);
}

function section(help, name) {
  const lines = help.replace(/\r\n?/g, '\n').split('\n');
  const start = lines.findIndex((line) => line === name);
  if (start < 0) return '';
  const body = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (isHeading(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join('\n').replace(/^\n+|\n+$/g, '');
}

function parseCommands(help) {
  const lines = help.replace(/\r\n?/g, '\n').split('\n');
  const commands = [];
  const listHeadings = new Set(['AVAILABLE COMMANDS', 'CORE COMMANDS', 'SUPPORT COMMANDS', 'SUBCOMMANDS']);
  for (let i = 0; i < lines.length; i++) {
    if (!listHeadings.has(lines[i])) continue;
    let end = i + 1;
    while (end < lines.length && !isHeading(lines[end])) end++;
    let parsed = 0;
    for (let row = i + 1; row < end; row++) {
      const match = lines[row].match(/^ {2}([a-z][a-z0-9-]*):\s*(.*)$/);
      if (!match) continue;
      parsed++;
      const description = [match[2]];
      for (let next = row + 1; next < end && !/^ {2}[a-z][a-z0-9-]*:\s*/.test(lines[next]); next++) {
        description.push(lines[next].trim());
      }
      commands.push({ name: match[1], experimental: description.join(' ').includes('[Experimental]') });
    }
    if (lines.slice(i + 1, end).some((line) => line.trim()) && parsed === 0) {
      fail(`Could not parse any command paths from the non-empty ${lines[i].trim()} section.`, 'review the current CLI Help format before generating an inventory.');
    }
    i = end - 1;
  }
  return commands;
}

function parseFlags(help, heading) {
  const text = section(help, heading);
  if (!text) return [];
  const lines = text.split('\n');
  const flags = [];
  for (const line of lines) {
    const row = line.match(/^ {2}(-{1,2}[A-Za-z0-9][A-Za-z0-9-]*(?:,\s*-{1,2}[A-Za-z0-9][A-Za-z0-9-]*)*)(?:[ \t]+(<[^>]+>|\[[^\]]+\]))?(?:[ \t]{2,}(.*))?$/);
    if (!row) {
      if (line.match(/^ */)[0].length === 2 && /^ {2}-/.test(line)) {
        fail(`Could not parse a ${heading} flag declaration: ${line.trim()}`, 'review the current CLI Help flag syntax before generating an inventory.');
      }
      continue;
    }
    const names = row[1].split(/,\s*/);
    const placeholder = row[2] ?? '';
    flags.push({ names, value: placeholder !== '', arity: placeholder.startsWith('[') ? 'optional' : placeholder ? 'required' : 'none' });
  }
  return flags;
}

function parseInputs(help, heading) {
  const text = section(help, heading);
  if (!text) return [];
  const entries = [];
  let current;
  const rowPattern = /^ {2}(-{1,2}[A-Za-z0-9][A-Za-z0-9-]*(?:,\s*-{1,2}[A-Za-z0-9][A-Za-z0-9-]*)*|<[^>]+>|\[[^\]]+\])(?:[ \t]+(<[^>]+>))?(?:[ \t]{2,}(.*))?$/;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const row = line.match(rowPattern);
    if (row) {
      const token = row[1];
      const isFlag = token.startsWith('-');
      const optional = token.startsWith('[');
      const valueToken = row[2] ?? '';
      const positionalToken = isFlag ? '' : token.slice(1, -1);
      const name = positionalToken.replace(/\.\.\.$/, '');
      current = {
        token,
        isFlag,
        optional,
        value: Boolean(valueToken),
        repeatable: /\.\.\.$/.test(positionalToken),
        description: [row[3] ?? ''],
      };
      entries.push(current);
      continue;
    }
    if (/^ {2,}--?[A-Za-z0-9][A-Za-z0-9-]*(?:[ \t]+<[^>]+>)?(?:[ \t]{2,}|$)/.test(line)) {
      fail(`Could not parse a ${heading} declaration: ${line.trim()}`, 'review the current CLI Help input syntax before generating an inventory.');
    }
    if (line.match(/^ */)[0].length === 2) {
      fail(`Could not parse a ${heading} declaration: ${line.trim()}`, 'review the current CLI Help input syntax before generating an inventory.');
    }
    if (!current) fail(`Unexpected text in ${heading}: ${line.trim()}`, 'review the current CLI Help input syntax before generating an inventory.');
    current.description.push(line.trim());
  }
  if (!entries.length) fail(`The non-empty ${heading} section had no declarations.`, 'review the current CLI Help input syntax before generating an inventory.');

  return entries.map((entry) => {
    const description = entry.description.join(' ').replace(/\s+/g, ' ').trim();
    const repeatable = entry.repeatable || /\brepeat(?:ed|ing)?\b/i.test(description);
    if (entry.isFlag) {
      const names = entry.token.split(/,\s*/);
      return { names, value: entry.value, arity: entry.value ? 'required' : 'none', min: 1, max: repeatable ? null : 1, repeatable, description };
    }
    const name = entry.token.slice(1, -1).replace(/\.\.\.$/, '');
    return { name, min: entry.optional ? 0 : 1, max: repeatable ? null : 1, repeatable, description };
  });
}

function executableUsage(help, path) {
  const usage = section(help, 'USAGE').split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  const prefix = ['xbox', ...path].join(' ');
  if (usage !== prefix && !usage.startsWith(`${prefix} `)) {
    fail(`Help usage does not match command path ${JSON.stringify(path)}: ${usage}`, 'check whether the installed CLI changed its Help grammar or command path.');
  }
  const rest = usage.slice(prefix.length).trimStart();
  return !/^<(?:command|subcommand)>/.test(rest);
}

export function captureInventory(executable) {
  assertExecutable(executable);
  const cliVersion = getVersion(executable);
  const queue = [{ path: [], experimental: false }];
  const seen = new Set();
  const commands = [];

  while (queue.length) {
    if (commands.length >= MAX_COMMANDS) fail(`Help exposed more than ${MAX_COMMANDS} command paths; refusing an incomplete inventory.`, 'inspect the CLI Help tree and raise the explicit command limit only if the tree is expected.');
    const current = queue.shift();
    const key = JSON.stringify(current.path);
    if (seen.has(key)) continue;
    seen.add(key);
    const help = run(executable, ['help', ...current.path, TELEMETRY_FLAG]);
    if (!section(help, 'USAGE').trim()) {
      fail(`Help for ${current.path.join(' ') || '<root>'} has no USAGE section.`, 'confirm that the installed CLI Help output is complete before generating an inventory.');
    }
    const flags = parseFlags(help, 'OPTIONS').concat(parseFlags(help, 'FLAGS'));
    const inheritedFlags = parseFlags(help, 'INHERITED FLAGS');
    const requiredInput = parseInputs(help, 'REQUIRED INPUT', 'required');
    const optionalInput = parseInputs(help, 'OPTIONAL INPUT', 'optional');
    const requiredFlags = requiredInput.filter((input) => input.names);
    const requiredPositionals = requiredInput.filter((input) => input.name);
    const optionalPositionals = optionalInput.filter((input) => input.name);
    const safety = section(help, 'SAFETY').replace(/\s+/g, ' ').trim();
    const confirmationIsNegated = /--confirm\s+(?:does not|doesn't|is not|isn't)\s+apply|\b(?:does not|doesn't|do not|don't|is not|isn't)\s+(?:require|requires|need|needs)\s+--confirm/i.test(safety);
    const requiresConfirmation = !confirmationIsNegated && /\brequires?\b[^.;]{0,100}--confirm|\bwithout\s+--confirm\b|\b--confirm\b[^.;]{0,100}\b(?:required|requires?)\b/i.test(safety);
    const confirmationFlags = requiresConfirmation
      ? [...new Set([...flags, ...inheritedFlags].flatMap((flag) => flag.names).filter((name) =>
          ['--confirm', '--yes', '-y'].includes(name) && new RegExp(name === '-y' ? '(^|[ ,])\\-y([ ,)]|$)' : name, 'i').test(safety),
        ))]
      : [];
    commands.push({
      path: current.path,
      flags,
      inheritedFlags,
      requiredFlags,
      requiredPositionals,
      optionalPositionals,
      experimental: current.experimental,
      executable: current.path.length > 0 && executableUsage(help, current.path),
      helpSha256: hashHelp(help),
      safety,
      confirmationFlags,
      help,
    });
    for (const child of parseCommands(help)) {
      queue.push({ path: [...current.path, child.name], experimental: current.experimental || child.experimental });
    }
  }

  return { cliVersion, commands };
}

function main() {
  const [, , executableArg, outputArg] = process.argv;
  if (!executableArg || process.argv.length > 4) {
    console.error('Usage: node scripts/xbox-help.mjs <absolute-xbox-path> [output.json]');
    console.error('Example: node scripts/xbox-help.mjs /usr/local/bin/xbox /private/tmp/help-snapshot.json');
    process.exitCode = 2;
    return;
  }
  const inventory = captureInventory(executableArg);
  const json = `${JSON.stringify(inventory, null, 2)}\n`;
  if (outputArg) {
    if (!isAbsolute(outputArg)) fail(`Output path must be absolute: ${outputArg}`, 'pass an absolute path for the snapshot file.');
    try {
      writeFileSync(outputArg, json, { mode: 0o600 });
    } catch (error) {
      fail(`Could not write inventory snapshot ${outputArg}: ${error.message}`, 'choose a writable snapshot path.');
    }
  } else {
    process.stdout.write(json);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`xbox-help: ${error.message}`);
    process.exitCode = 1;
  }
}
