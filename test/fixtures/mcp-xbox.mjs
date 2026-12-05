#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);

if (args[0] === '--version') {
  process.stdout.write('0.6.1\n');
} else if (args[0] === 'auth' && args[1] === 'status') {
  process.stdout.write('{"signedIn":false}\n');
} else if (args[0] === 'context' && args[1] === 'get') {
  process.stdout.write('{}\n');
} else if (args.includes('--validate-only')) {
  process.stdout.write('{"sourceVersion":"mcp-test-config-v1"}\n');
} else {
  const keyIndex = args.indexOf('--key');
  const key = keyIndex >= 0 ? args[keyIndex + 1] : undefined;
  if (key === 'slow') {
    appendFileSync(join(dir, 'reads.jsonl'), `${JSON.stringify(args)}\n`);
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  if (key === 'large') {
    process.stdout.write(JSON.stringify({ payload: 'x'.repeat(1_000_000) }));
  } else {
    process.stdout.write('{"ok":true,"items":[]}\n');
  }
  if (args.includes('--confirm')) {
    const log = join(dir, 'writes.jsonl');
    const count = Number(existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length : 0) + 1;
    appendFileSync(log, `${JSON.stringify({ count, args })}\n`);
  }
}
