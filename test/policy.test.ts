import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import {
  classify,
  loadInventory,
  parsePolicy,
  type Classification,
  type Inventory,
  type Policy,
  type Tier,
} from '../src/policy.js';

const inventory = loadInventory();
const policy: Policy = parsePolicy({
  schemaVersion: 1,
  cliVersion: '0.6.1',
  allowedSellers: ['seller-1'],
  allowedTitleIds: ['title-1'],
  allowedPlayFabTitleIds: ['playfab-1'],
  allowedStoreIds: ['9N0000000000'],
  allowedSandboxes: ['XDKS.1', 'RETAIL', 'CERT', 'CERT.DEBUG', 'HIDDEN'],
  verifiedNonprodSandboxes: ['XDKS.1'],
  autoApprove: ['WRITE_NONPROD'],
  timeouts: { commandMs: 30_000 },
  outputCapBytes: 1_048_576,
});

const classifyArgs = (argv: readonly string[], currentPolicy = policy, version = '0.6.1', currentInventory = inventory) =>
  classify(argv, currentPolicy, currentInventory, version);

const xblTarget = ['--seller-id', 'seller-1', '--title-id', 'title-1', '--sandbox-id', 'XDKS.1', '--source-sandbox-id', 'XDKS.1', '--scope', 'sandbox'];
const rank: Record<Tier, number> = {
  READ: 0,
  WRITE_NONPROD: 1,
  WRITE_PROD: 2,
  DESTRUCTIVE: 3,
  LOCAL_PRIVILEGED: 4,
  BLOCKED: 5,
};

function expectAllowed(result: Classification, tier: Tier): void {
  expect(result.tier, result.reasons.join('; ')).toBe(tier);
  expect(result.argv.length).toBeGreaterThan(0);
}

function expectBlocked(result: Classification): void {
  expect(result.tier).toBe('BLOCKED');
  expect(result.argv).toEqual([]);
  expect(result.addNativeConfirm).toBe(false);
}

describe('pinned inventory coverage', () => {
  it('classifies every discovered command path or group explicitly', () => {
    const seen = new Set<string>();
    for (const entry of inventory.commands) {
      const key = JSON.stringify(entry.path);
      expect(seen.has(key), entry.key).toBe(false);
      seen.add(key);
      const result = classifyArgs(entry.path);
      expect(result.commandPath, entry.key).toEqual(entry.path);
      if (!entry.executable || !entry.enabled) expectBlocked(result);
    }
    expect(seen.size).toBe(276);
    expect(inventory.commands.filter((entry) => entry.executable).length).toBe(196);
  });

  it('supports only the manually curated 13 paths', () => {
    expect(inventory.commands.filter((entry) => entry.enabled).map((entry) => entry.key).sort()).toEqual([
      'playfab api',
      'playfab api-policy get',
      'playfab title-data get',
      'playtest create',
      'playtest delete',
      'playtest diff',
      'playtest get',
      'playtest list',
      'playtest publish',
      'playtest update',
      'xbl config history',
      'xbl config publish',
      'xbl config status',
    ]);
  });
});

describe('pinned inventory coverage (0.7.1)', () => {
  const inventory071 = loadInventory('0.7.1');
  const policy071: Policy = parsePolicy({
    schemaVersion: 1,
    cliVersion: '0.7.1',
    allowedSellers: ['seller-1'],
    allowedTitleIds: ['title-1'],
    allowedPlayFabTitleIds: ['playfab-1'],
    allowedStoreIds: ['9N0000000000'],
    allowedSandboxes: ['XDKS.1', 'RETAIL', 'CERT', 'CERT.DEBUG', 'HIDDEN'],
    verifiedNonprodSandboxes: ['XDKS.1'],
    autoApprove: ['WRITE_NONPROD'],
    timeouts: { commandMs: 30_000 },
    outputCapBytes: 1_048_576,
  });
  const classify071 = (argv: readonly string[]) => classifyArgs(argv, policy071, '0.7.1', inventory071);

  it('classifies every discovered command path or group explicitly', () => {
    const seen = new Set<string>();
    for (const entry of inventory071.commands) {
      const key = JSON.stringify(entry.path);
      expect(seen.has(key), entry.key).toBe(false);
      seen.add(key);
      const result = classify071(entry.path);
      expect(result.commandPath, entry.key).toEqual(entry.path);
      if (!entry.executable || !entry.enabled) expectBlocked(result);
    }
    expect(seen.size).toBe(276);
    expect(inventory071.commands.filter((entry) => entry.executable).length).toBe(196);
  });

  it('supports only the manually curated 12 paths', () => {
    expect(inventory071.commands.filter((entry) => entry.enabled).map((entry) => entry.key).sort()).toEqual([
      'auth status',
      'playfab api',
      'playfab api-policy get',
      'playfab title-data get',
      'playtest create',
      'playtest delete',
      'playtest diff',
      'playtest get',
      'playtest list',
      'playtest publish',
      'playtest update',
      'xbl config publish',
    ]);
  });

  it('classifies auth status as READ', () => {
    expectAllowed(classify071(['auth', 'status']), 'READ');
  });

  it('blocks xbl config status and history even with pinned targets', () => {
    expectBlocked(classify071(['xbl', 'config', 'status', ...xblTarget]));
    expectBlocked(classify071(['xbl', 'config', 'history', ...xblTarget]));
  });
});

describe('core classification', () => {
  it('requires explicit seller and store allowlists for Playtest reads and writes', () => {
    expectAllowed(classifyArgs(['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000000']), 'READ');
    expectAllowed(classifyArgs(['playtest', 'get', '550e8400-e29b-41d4-a716-446655440000', '--seller-id', 'seller-1', '--store-id', '9N0000000000']), 'READ');
    expectAllowed(classifyArgs(['playtest', 'diff', '550e8400-e29b-41d4-a716-446655440000', '--seller-id', 'seller-1', '--store-id', '9N0000000000']), 'READ');
    expectBlocked(classifyArgs(['playtest', 'list', '--seller-id', 'seller-1']));
    expectBlocked(classifyArgs(['playtest', 'list', '--seller-id', 'other', '--store-id', '9N0000000000']));
    expectBlocked(classifyArgs(['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000001']));
  });

  it('enforces native Playtest required inputs, UUID positionals, and confirmation', () => {
    const create = classifyArgs([
      'playtest', 'create', '--seller-id', 'seller-1', '--store-id', '9N0000000000',
      '--name', 'Private test', '--start', '2026-12-05', '--end', '2026-12-12',
    ]);
    expectAllowed(create, 'WRITE_PROD');
    expect(create.addNativeConfirm).toBe(true);
    expect(create.argv).not.toContain('--confirm');
    expectBlocked(classifyArgs(['playtest', 'create', '--seller-id', 'seller-1', '--store-id', '9N0000000000', '--name', 'Test', '--start', '2026-12-05']));
    expectBlocked(classifyArgs(['playtest', 'get', 'named-playtest', '--seller-id', 'seller-1', '--store-id', '9N0000000000']));
    expectBlocked(classifyArgs(['playtest', 'update', '550e8400-e29b-41d4-a716-446655440000', '--seller-id', 'seller-1', '--store-id', '9N0000000000']));
    const update = classifyArgs(['playtest', 'update', '550e8400-e29b-41d4-a716-446655440000', '--seller-id', 'seller-1', '--store-id', '9N0000000000', '--description', '']);
    expectAllowed(update, 'WRITE_PROD');
    expect(update.addNativeConfirm).toBe(true);
    const publish = classifyArgs(['playtest', 'publish', '550e8400-e29b-41d4-a716-446655440000', '--seller-id', 'seller-1', '--store-id', '9N0000000000']);
    expectAllowed(publish, 'WRITE_PROD');
    expect(publish.addNativeConfirm).toBe(true);
    expectAllowed(classifyArgs(['playtest', 'delete', '550e8400-e29b-41d4-a716-446655440000', '--seller-id', 'seller-1', '--store-id', '9N0000000000']), 'DESTRUCTIVE');
    const xboxIssuedId = '32cca92c-d072-49be-57dc-08df54e913a6';
    expectAllowed(classifyArgs(['playtest', 'get', xboxIssuedId, '--seller-id', 'seller-1', '--store-id', '9N0000000000']), 'READ');
    expectAllowed(classifyArgs(['playtest', 'delete', xboxIssuedId, '--seller-id', 'seller-1', '--store-id', '9N0000000000']), 'DESTRUCTIVE');
  });

  it('requires explicit PlayFab title and title-data key', () => {
    expectAllowed(classifyArgs(['playfab', 'title-data', 'get', '--playfab-title-id', 'playfab-1', '--key', 'welcome']), 'READ');
    expectBlocked(classifyArgs(['playfab', 'title-data', 'get', '--playfab-title-id', 'playfab-1']));
    expectBlocked(classifyArgs(['playfab', 'title-data', 'get', '--key', 'welcome']));
    expectBlocked(classifyArgs(['playfab', 'title-data', 'get', '--playfab-title-id', 'other', '--key', 'welcome']));
  });

  it('permits only the exact three PlayFab API read operations with no body path', () => {
    const paths = inventory.playfabReadAllowlist?.operations.map((item) => item.path) ?? [];
    expect(paths).toEqual(['/Admin/GetTitleData', '/Catalog/GetCatalogConfig', '/MultiplayerServer/ListBuildSummariesV2']);
    for (const apiPath of paths) {
      expectAllowed(classifyArgs(['playfab', 'api', apiPath, '--playfab-title-id', 'playfab-1']), 'READ');
    }
    const swagger = JSON.parse(readFileSync(new URL('../inventory/playfab-api-operations.0.6.1.json', import.meta.url), 'utf8')) as {
      operations: Array<{ path: string; operationId: string; readVerb: boolean; credentialStatus: string; nativeConfirmation: string }>;
    };
    expect(swagger.operations).toHaveLength(742);
    const curated = new Set(paths);
    for (const operation of swagger.operations) {
      const result = classifyArgs(['playfab', 'api', operation.path, '--playfab-title-id', 'playfab-1']);
      if (curated.has(operation.path)) expectAllowed(result, 'READ');
      else expectBlocked(result);
    }
    expect(swagger.operations.some((operation) => operation.operationId.startsWith('Delete') && operation.nativeConfirmation === 'always')).toBe(true);
    expect(swagger.operations.some((operation) => !operation.readVerb && !operation.operationId.startsWith('Delete'))).toBe(true);
    expect(swagger.operations.some((operation) => operation.credentialStatus !== 'cli-supported')).toBe(true);
    expectBlocked(classifyArgs(['playfab', 'api', '/Admin/SetTitleData', '--playfab-title-id', 'playfab-1']));
    expectBlocked(classifyArgs(['playfab', 'api', '/Admin/UpdatePolicy', '--playfab-title-id', 'playfab-1']));
    expectBlocked(classifyArgs(['playfab', 'api', '/Catalog/GetCatalogConfig']));
    expectBlocked(classifyArgs(['playfab', 'api', '/Catalog/GetCatalogConfig', '--playfab-title-id', 'playfab-1', '--body', '{}']));
  });

  it('enforces XBL sandbox pinning, non-production designation, production floors, and cross-sandbox deletion', () => {
    const nonprod = classifyArgs(['xbl', 'config', 'publish', ...xblTarget]);
    expectAllowed(nonprod, 'WRITE_NONPROD');
    expect(nonprod.addNativeConfirm).toBe(false);

    const validate = classifyArgs(['xbl', 'config', 'publish', ...xblTarget, '--validate-only']);
    expectAllowed(validate, 'READ');
    expect(validate.mode).toBe('xbl-config-validate');
    expect(validate.mode).not.toBe(nonprod.mode);
    expect(validate.argv).not.toContain('--configset');
    expect(validate.validationOutputs).toContain('SourceVersion');
    expect(validate.serverOwnedFlags).toEqual([]);
    expect(nonprod.serverOwnedFlags).toEqual([{ flag: '--configset', valueSource: 'validatedSourceVersion' }]);

    const production = classifyArgs([
      'xbl', 'config', 'publish', '--seller-id', 'seller-1', '--title-id', 'title-1',
      '--sandbox-id', 'RETAIL', '--source-sandbox-id', 'RETAIL', '--scope', 'sandbox',
    ]);
    expectAllowed(production, 'WRITE_PROD');
    expect(production.addNativeConfirm).toBe(true);

    const unknownButAllowed = parsePolicy({
      ...policy,
      allowedSandboxes: [...policy.allowedSandboxes, 'UNKNOWN-SBX'],
    });
    const unverified = classifyArgs([
      'xbl', 'config', 'publish', '--seller-id', 'seller-1', '--title-id', 'title-1',
      '--sandbox-id', 'UNKNOWN-SBX', '--source-sandbox-id', 'UNKNOWN-SBX', '--scope', 'sandbox',
    ], unknownButAllowed);
    expectAllowed(unverified, 'WRITE_PROD');

    const crossSandbox = classifyArgs([
      'xbl', 'config', 'publish', '--seller-id', 'seller-1', '--title-id', 'title-1',
      '--sandbox-id', 'XDKS.1', '--source-sandbox-id', 'RETAIL', '--scope', 'sandbox',
    ]);
    expectAllowed(crossSandbox, 'DESTRUCTIVE');
    expect(crossSandbox.addNativeConfirm).toBe(true);
    expectBlocked(classifyArgs(['xbl', 'config', 'publish', ...xblTarget, '--scope', 'title']));
    expectBlocked(classifyArgs(['xbl', 'config', 'publish', ...xblTarget, '--configset', 'version-1']));
    expectBlocked(classifyArgs(['xbl', 'config', 'publish', ...xblTarget.slice(0, 4)]));
    expectBlocked(classifyArgs(['xbl', 'config', 'publish', ...xblTarget, '--validate-only', '--no-wait']));
  });

  it('blocks version drift, unknown paths, unsupported flags, duplicate flags, and ambiguous target inputs', () => {
    expectBlocked(classifyArgs(['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000000'], policy, '0.6.2'));
    expectBlocked(classifyArgs(['playtest', 'not-a-command']));
    expectBlocked(classifyArgs(['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000000', '--unknown']));
    expectBlocked(classifyArgs(['playtest', 'list', '--seller-id', 'seller-1', '--seller-id', 'seller-1', '--store-id', '9N0000000000']));
    expectBlocked(classifyArgs(['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000000', '--output', 'json']));
    expectBlocked(classifyArgs(['playtest', 'list', '--seller-id', 'seller-1', '--store-id', '9N0000000000', '--confirm']));
    expectBlocked(classifyArgs(['auth', 'login']));
  });

  it('rejects unsafe human policy edits before classification', () => {
    expect(() => parsePolicy({ ...policy, verifiedNonprodSandboxes: ['UNLISTED-SANDBOX'] })).toThrow(/subset/);
    expect(() => parsePolicy({ ...policy, verifiedNonprodSandboxes: ['RETAIL'] })).toThrow(/production sandboxes/);
    expect(() => parsePolicy({ ...policy, allowedSandboxes: [...policy.allowedSandboxes, 'retail'], verifiedNonprodSandboxes: ['retail'] })).toThrow(/production sandboxes/);
    expect(() => parsePolicy({ ...policy, autoApprove: ['WRITE_PROD'] })).toThrow(/autoApprove/);
    expect(() => parsePolicy({ ...policy, arbitraryExtra: true })).toThrow(/unknown key/);
  });
});

describe('property checks', () => {
  it('never forwards a reserved flag from agent tokens (10,000 cases)', () => {
    const reserved = ['--confirm', '--yes', '-y', '--no-input', '--output', '-o', '--skill', '--profile', '--body', '--body-file', '--configset', '--scid'] as const;
    fc.assert(fc.property(fc.constantFrom(...reserved), (flag) => {
      const result = classifyArgs([
        'playtest', 'create', '--seller-id', 'seller-1', '--store-id', '9N0000000000',
        '--name', 'Private test', '--start', '2026-12-05', '--end', '2026-12-12', flag,
      ]);
      expectBlocked(result);
      expect(result.argv).not.toContain(flag);
    }), { numRuns: 10_000 });
  });

  it('adding optional input in the same fixed operation mode cannot lower its tier (10,000 cases)', () => {
    fc.assert(fc.property(fc.string({ maxLength: 80 }), (description) => {
      const base = classifyArgs([
        'playtest', 'create', '--seller-id', 'seller-1', '--store-id', '9N0000000000',
        '--name', 'Private test', '--start', '2026-12-05', '--end', '2026-12-12',
      ]);
      const extended = classifyArgs([
        'playtest', 'create', '--seller-id', 'seller-1', '--store-id', '9N0000000000',
        '--name', 'Private test', '--start', '2026-12-05', '--end', '2026-12-12', '--description', description,
      ]);
      expect(base.mode).toBe('fixed');
      expect(extended.mode).toBe(base.mode);
      expect(rank[extended.tier]).toBeGreaterThanOrEqual(rank[base.tier]);
    }), { numRuns: 10_000 });
  });

  it('keeps shell metacharacters in one argv token and blocks control, newline, ANSI, and oversized values (10,000 cases)', () => {
    const metacharacters = '; $(whoami) | && > $HOME `cmd` & "quoted"';
    const safe = classifyArgs([
      'playtest', 'create', '--seller-id', 'seller-1', '--store-id', '9N0000000000',
      '--name', 'Private test', '--start', '2026-12-05', '--end', '2026-12-12', '--description', metacharacters,
    ]);
    expectAllowed(safe, 'WRITE_PROD');
    expect(safe.argv.filter((token) => token === metacharacters)).toHaveLength(1);

    const injection = fc.oneof(
      fc.constant('\n'), fc.constant('\r'), fc.constant('\u001b[31m'), fc.constant('\u0000'),
      fc.constant('x'.repeat(100_000)), fc.string({ maxLength: 64 }),
    );
    fc.assert(fc.property(injection, (value) => {
      const result = classifyArgs([
        'playtest', 'create', '--seller-id', 'seller-1', '--store-id', '9N0000000000',
        '--name', 'Private test', '--start', '2026-12-05', '--end', '2026-12-12', '--description', value,
      ]);
      if (/[\u0000-\u001f\u007f]/u.test(value) || Buffer.byteLength(value, 'utf8') > 4096) expectBlocked(result);
      else expect(rank[result.tier]).toBeGreaterThanOrEqual(rank.WRITE_PROD);
      expect(result.argv.filter((token) => token === value).length).toBeLessThanOrEqual(1);
    }), { numRuns: 10_000 });
  });

  it('does not lower XBL risk when destination/source configuration stays in publish mode', () => {
    fc.assert(fc.property(fc.constantFrom('RETAIL', 'CERT', 'CERT.DEBUG', 'HIDDEN', 'XDKS.1'), (destination) => {
      const args = [
        'xbl', 'config', 'publish', '--seller-id', 'seller-1', '--title-id', 'title-1',
        '--sandbox-id', destination, '--source-sandbox-id', destination, '--scope', 'sandbox',
      ];
      const base = classifyArgs(args);
      const extended = classifyArgs([...args, '--timeout', '30']);
      expect(base.mode).toBe('xbl-config-publish');
      expect(extended.mode).toBe(base.mode);
      expect(rank[extended.tier]).toBeGreaterThanOrEqual(rank[base.tier]);
      expectBlocked(extended);
    }), { numRuns: 10_000 });
  });
});

