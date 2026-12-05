#!/usr/bin/env node
const [mode, value = ''] = process.argv.slice(2);

if (mode === '--version') {
  process.stdout.write('0.6.1\n');
} else if (mode === 'sleep') {
  setInterval(() => {}, 1_000);
} else if (mode === 'child') {
  const child = await import('node:child_process');
  const worker = child.spawn(process.execPath, ['-e', "setInterval(() => {}, 1000)"], { stdio: 'ignore' });
  process.stdout.write(`${worker.pid}\n`);
  setInterval(() => {}, 1_000);
} else if (mode === 'large') {
  process.stdout.write('x'.repeat(Number(value) || 1_000_000));
} else if (mode === 'stream') {
  const { once } = await import('node:events');
  const chunk = Buffer.alloc(64 * 1024, 120);
  let remaining = 100 * 1024 * 1024;
  while (remaining > 0) {
    const next = chunk.subarray(0, Math.min(chunk.length, remaining));
    remaining -= next.length;
    if (!process.stdout.write(next)) await once(process.stdout, 'drain');
  }
} else if (mode === 'stderr') {
  process.stderr.write(value);
} else if (mode === 'stderr-exit') {
  process.stderr.write(value);
  process.exitCode = Number(process.argv[4] ?? 1);
} else if (mode === 'stdout') {
  process.stdout.write(value);
} else if (mode === 'both') {
  process.stdout.write(value);
  process.stderr.write(value);
} else if (mode === 'exit') {
  process.exitCode = Number(value);
} else if (mode === 'env') {
  process.stdout.write(JSON.stringify({ xbox: process.env.XBOX_OUTPUT, leaked: process.env.XBOX_TOKEN, home: process.env.HOME }));
} else {
  process.stdout.write('{"ok":true}');
}
