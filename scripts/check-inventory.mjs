#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureInventory } from './xbox-help.mjs';

function fail(message, fix) {
  throw new Error(`${message}\nFix: ${fix}`);
}

function pathKey(path) {
  return JSON.stringify(path);
}

function readInventory(file) {
  let inventory;
  try {
    inventory = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`Could not read inventory ${file}: ${error.message}`, 'pass the generated inventory JSON file and make sure it contains valid JSON.');
  }
  if (!inventory || typeof inventory.cliVersion !== 'string' || !Array.isArray(inventory.commands)) {
    fail(`Inventory has an invalid shape: ${file}`, 'include cliVersion and a commands array in the inventory JSON.');
  }
  const keys = new Set();
  for (const command of inventory.commands) {
    if (!Array.isArray(command.path) || typeof command.helpSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(command.helpSha256)) {
      fail(`Inventory has an invalid command record: ${file}`, 'regenerate it with scripts/xbox-help.mjs, then review the output.');
    }
    const key = pathKey(command.path);
    if (keys.has(key)) fail(`Inventory repeats command path ${command.path.join(' ') || '<root>'}.`, 'remove duplicate paths by regenerating the inventory.');
    keys.add(key);
  }
  return inventory;
}

export function compareInventory(inventory, installed) {
  const expected = new Map(inventory.commands.map((command) => [pathKey(command.path), command]));
  const actual = new Map(installed.commands.map((command) => [pathKey(command.path), command]));
  const issues = [];

  if (inventory.cliVersion !== installed.cliVersion) {
    issues.push(`Version mismatch: inventory ${inventory.cliVersion}, installed ${installed.cliVersion}.`);
  }
  for (const [key, command] of expected) {
    if (!actual.has(key)) issues.push(`Missing from installed CLI: ${command.path.join(' ') || '<root>'}.`);
    else if (actual.get(key).helpSha256 !== command.helpSha256) issues.push(`Help changed: ${command.path.join(' ') || '<root>'}.`);
  }
  for (const [key, command] of actual) {
    if (!expected.has(key)) issues.push(`New in installed CLI: ${command.path.join(' ') || '<root>'}.`);
  }
  return issues;
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    process.stdout.write([
      'Usage: node scripts/check-inventory.mjs <absolute-xbox-path> <inventory.json>',
      'Recrawls Help from the installed CLI and fails if its version, command paths, or normalized Help differ.',
      'Example: node scripts/check-inventory.mjs /usr/local/bin/xbox inventory/commands.0.6.1.json',
      '',
    ].join('\n'));
    return;
  }
  if (args.length !== 2) {
    console.error('Usage: node scripts/check-inventory.mjs <absolute-xbox-path> <inventory.json>');
    console.error('Run with --help for details.');
    process.exitCode = 2;
    return;
  }
  const [executable, inventoryFile] = args;
  const inventory = readInventory(resolve(inventoryFile));
  const installed = captureInventory(executable);
  const issues = compareInventory(inventory, installed);
  if (issues.length) {
    console.error(`Inventory drift detected (${issues.length} issue${issues.length === 1 ? '' : 's'}):`);
    for (const issue of issues) console.error(`- ${issue}`);
    console.error('Fix: review the CLI changes, then regenerate and review the inventory.');
    process.exitCode = 1;
  } else {
    process.stdout.write(`Inventory matches xbox ${installed.cliVersion} (${installed.commands.length} command paths).\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`check-inventory: ${error.message}`);
    process.exitCode = 1;
  }
}
