import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type Tier =
  | 'READ'
  | 'WRITE_NONPROD'
  | 'WRITE_PROD'
  | 'DESTRUCTIVE'
  | 'LOCAL_PRIVILEGED'
  | 'BLOCKED';

export interface Policy {
  schemaVersion: 1;
  cliVersion: string;
  allowedSellers: string[];
  allowedTitleIds: string[];
  allowedPlayFabTitleIds: string[];
  allowedStoreIds: string[];
  allowedSandboxes: string[];
  verifiedNonprodSandboxes: string[];
  autoApprove: Tier[];
  timeouts: { commandMs: number };
  outputCapBytes: number;
}

export interface InventoryCommand {
  path: string[];
  key: string;
  executable: boolean;
  enabled: boolean;
  mode: string;
  defaultTier: Tier;
  ceiling: Tier;
  agentFlags: string[];
  flags: Array<{ name: string; aliases: string[]; takesValue: boolean }>;
  requiredFlags: Array<{ names: string[]; value: boolean }>;
  requiredPositionals: Array<{ name: string; min: number; max?: number }>;
  optionalPositionals: Array<{ name: string; min: number; max?: number }>;
  positionals: Array<{ name: string; kind?: string; required?: boolean; values?: string[]; acceptedValues?: string }>;
  requiredTargets: Array<{ kind: string; required: boolean; anyOf: string[][]; equals?: string }>;
  requiredInputs?: Array<{ anyOf: string[]; reason: string }>;
  flagValues?: Record<string, string[]>;
  nativeConfirmation: { mode: string; options: string[]; rules?: Array<{ match: string }> };
  verifyRead: { path: string[] | null; available?: boolean; reason: string };
  variants: Array<{ match: string; tier?: Tier }>;
  reasons: string[];
  serverOwnedFlags?: Array<{ flag: string; reason: string }>;
}

export interface PlayFabReadAllowlist {
  operations: Array<{ path: string; operationId: string; bodyPolicy: string; bodyRequired: boolean; requiredBodyFields: string[]; credentialStatus: string }>;
}

export interface Inventory {
  schemaVersion: number;
  cliVersion: string;
  commands: InventoryCommand[];
  playfabReadAllowlist?: PlayFabReadAllowlist;
}

export interface TypedTarget {
  kind: string;
  value: string;
  verified: boolean;
}

export interface Classification {
  tier: Tier;
  reasons: string[];
  argv: string[];
  commandPath: string[];
  mode: string;
  targets: TypedTarget[];
  addNativeConfirm: boolean;
  verifyRead: string[] | null;
  readOnly: boolean;
  executionLimits: { timeoutMs: number; outputCapBytes: number } | null;
  serverOwnedFlags: Array<{ flag: string; valueSource: string }>;
  validationOutputs: string[];
}

const TIERS: readonly Tier[] = [
  'READ', 'WRITE_NONPROD', 'WRITE_PROD', 'DESTRUCTIVE', 'LOCAL_PRIVILEGED', 'BLOCKED',
];
const RESERVED = new Set([
  '--confirm', '--yes', '-y', '--no-input', '--output', '-o', '--skill',
  '--profile', '--client-id', '--tenant-id', '--scopes', '--base-url',
  '--body', '--body-file', '--configset', '--allow-shared-configuration',
  '--republish', '--no-wait', '--scid',
]);
const PRODUCTION_SANDBOXES = new Set(['RETAIL', 'CERT', 'CERT.DEBUG', 'HIDDEN']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMPTY_VALUE_FLAGS = new Set(['--description', '--long-description', '--pc-package-id', '--console-package-id']);
const PLAYFAB_READ_PATHS = new Set([
  '/Admin/GetTitleData',
  '/Catalog/GetCatalogConfig',
  '/MultiplayerServer/ListBuildSummariesV2',
]);

function isProductionSandbox(value: string): boolean {
  return PRODUCTION_SANDBOXES.has(value.toUpperCase());
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function failPolicy(message: string): never {
  throw new TypeError(`Invalid policy: ${message}`);
}

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim() === '' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(item))) {
    return failPolicy(`${name} must be an array of non-empty printable strings`);
  }
  const values = value as string[];
  if (new Set(values).size !== values.length) return failPolicy(`${name} must not contain duplicates`);
  return [...values];
}

function finiteInt(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    return failPolicy(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

/** Validates the human-owned policy. Unknown keys fail closed. */
export function parsePolicy(raw: unknown): Policy {
  if (!record(raw)) return failPolicy('expected an object');
  const expected = new Set([
    'schemaVersion', 'cliVersion', 'allowedSellers', 'allowedTitleIds',
    'allowedPlayFabTitleIds', 'allowedStoreIds', 'allowedSandboxes',
    'verifiedNonprodSandboxes', 'autoApprove', 'timeouts', 'outputCapBytes',
  ]);
  const unknown = Object.keys(raw).filter((key) => !expected.has(key));
  if (unknown.length) return failPolicy(`unknown key(s): ${unknown.join(', ')}`);
  if (raw.schemaVersion !== 1) return failPolicy('schemaVersion must be 1');
  if (typeof raw.cliVersion !== 'string' || !commandInventoryExists(raw.cliVersion)) {
    return failPolicy('cliVersion must match a shipped command inventory file');
  }

  const allowedSellers = stringList(raw.allowedSellers, 'allowedSellers');
  const allowedTitleIds = stringList(raw.allowedTitleIds, 'allowedTitleIds');
  const allowedPlayFabTitleIds = stringList(raw.allowedPlayFabTitleIds, 'allowedPlayFabTitleIds');
  const allowedStoreIds = stringList(raw.allowedStoreIds, 'allowedStoreIds');
  const allowedSandboxes = stringList(raw.allowedSandboxes, 'allowedSandboxes');
  const verifiedNonprodSandboxes = stringList(raw.verifiedNonprodSandboxes, 'verifiedNonprodSandboxes');
  if (verifiedNonprodSandboxes.some((sandbox) => !allowedSandboxes.includes(sandbox))) {
    return failPolicy('verifiedNonprodSandboxes must be a subset of allowedSandboxes');
  }
  if (verifiedNonprodSandboxes.some(isProductionSandbox)) {
    return failPolicy('production sandboxes cannot be designated non-production');
  }

  if (!Array.isArray(raw.autoApprove) || raw.autoApprove.some((tier) => tier !== 'WRITE_NONPROD')) {
    return failPolicy('autoApprove may contain only WRITE_NONPROD');
  }
  const autoApprove = stringList(raw.autoApprove, 'autoApprove') as Tier[];
  if (!record(raw.timeouts)) return failPolicy('timeouts must be an object');
  const timeoutKeys = Object.keys(raw.timeouts);
  if (timeoutKeys.some((key) => key !== 'commandMs')) return failPolicy('timeouts contains an unknown key');
  const commandMs = finiteInt(raw.timeouts.commandMs, 'timeouts.commandMs', 1000, 300_000);
  const outputCapBytes = finiteInt(raw.outputCapBytes, 'outputCapBytes', 1024, 10_485_760);
  return {
    schemaVersion: 1,
    cliVersion: raw.cliVersion,
    allowedSellers,
    allowedTitleIds,
    allowedPlayFabTitleIds,
    allowedStoreIds,
    allowedSandboxes,
    verifiedNonprodSandboxes,
    autoApprove,
    timeouts: { commandMs },
    outputCapBytes,
  };
}

function commandInventoryExists(cliVersion: string): boolean {
  return existsSync(fileURLToPath(new URL(`../inventory/commands.${cliVersion}.json`, import.meta.url)));
}

export function shippedInventoryVersions(): string[] {
  const names = readdirSync(fileURLToPath(new URL('../inventory/', import.meta.url)));
  return names
    .map((name) => /^commands\.(.+)\.json$/.exec(name)?.[1])
    .filter((version): version is string => Boolean(version))
    .sort();
}

export function inventoryVersionMismatchMessage(cliVersion: string): string {
  return `Xbox CLI version mismatch: no command inventory for Xbox CLI ${cliVersion}.`;
}

/** Loads the mock-test default (0.6.1) or an explicit CLI version inventory. */
export function loadInventory(cliVersion = '0.6.1'): Inventory {
  if (!commandInventoryExists(cliVersion)) throw new Error(inventoryVersionMismatchMessage(cliVersion));
  const inventory = JSON.parse(readFileSync(new URL(`../inventory/commands.${cliVersion}.json`, import.meta.url), 'utf8')) as Inventory;
  const playfabReadAllowlist = JSON.parse(readFileSync(new URL(`../inventory/playfab-read-allowlist.${cliVersion}.json`, import.meta.url), 'utf8')) as PlayFabReadAllowlist;
  if (inventory.cliVersion !== cliVersion) throw new Error(`Command inventory version ${inventory.cliVersion} does not match ${cliVersion}.`);
  return { ...inventory, playfabReadAllowlist };
}

interface ParsedArguments {
  command: InventoryCommand;
  args: string[];
  pathTokens: string[];
  values: Map<string, string[]>;
  positionals: string[];
  canonicalTail: string[];
}

function blocked(commandPath: string[], reason: string, mode = 'fixed'): Classification {
  return {
    tier: 'BLOCKED', reasons: [reason], argv: [], commandPath, mode,
    targets: [], addNativeConfirm: false, verifyRead: null, readOnly: false, executionLimits: null,
    serverOwnedFlags: [], validationOutputs: [],
  };
}

function validateArgText(value: string): string | null {
  if (value.length === 0) return 'Arguments cannot be empty.';
  if (Buffer.byteLength(value, 'utf8') > 4096) return 'An argument exceeds the 4096-byte limit.';
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return 'Arguments cannot contain control characters, newlines, or terminal escapes.';
  return null;
}

function findCommand(argv: readonly string[], inventory: Inventory): InventoryCommand | undefined {
  let command: InventoryCommand | undefined;
  let pathLength = 0;
  for (const candidate of inventory.commands) {
    if (candidate.path.length < pathLength || candidate.path.length > argv.length) continue;
    if (candidate.path.length === 0 && argv.length > 0) continue;
    if (candidate.path.every((part, index) => argv[index] === part)) {
      command = candidate;
      pathLength = candidate.path.length;
    }
  }
  return command;
}

function parseArguments(argv: readonly string[], inventory: Inventory): ParsedArguments | string {
  if (!Array.isArray(argv) || argv.length > 128) return 'Arguments must be a bounded token array.';
  if (argv.some((item) => typeof item !== 'string')) return 'Every argument must be a string token.';
  for (const item of argv) {
    if (item === '') continue;
    const invalid = validateArgText(item);
    if (invalid) return invalid;
  }
  const command = findCommand(argv, inventory);
  if (!command) return 'Unknown command path.';
  if (!command.executable || !command.enabled || (command.defaultTier === 'BLOCKED' && !['xbl-config-publish', 'playfab-api'].includes(command.mode))) return 'This command or command group is blocked by the reviewed inventory policy.';
  const pathLength = command.path.length;

  const flags = new Map<string, { canonical: string; takesValue: boolean; alias: boolean }>();
  for (const entry of command.flags) {
    flags.set(entry.name, { canonical: entry.name, takesValue: entry.takesValue, alias: false });
    for (const alias of entry.aliases) flags.set(alias, { canonical: entry.name, takesValue: entry.takesValue, alias: true });
  }
  const allowed = new Set(command.agentFlags);
  const values = new Map<string, string[]>();
  const positionals: string[] = [];
  const canonicalTail: string[] = [];
  for (let index = pathLength; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token.startsWith('-')) {
      if (token === '--') return 'The option terminator is not supported.';
      const equalsAt = token.startsWith('--') ? token.indexOf('=') : -1;
      const inputName = equalsAt < 0 ? token : token.slice(0, equalsAt);
      const metadata = flags.get(inputName);
      if (!metadata) return `Unknown flag: ${inputName}.`;
      if (RESERVED.has(inputName) || RESERVED.has(metadata.canonical)) return `Reserved or prohibited flag: ${inputName}.`;
      if (metadata.alias && !allowed.has(metadata.canonical)) return `Alias is not enabled for ${metadata.canonical}.`;
      if (!allowed.has(metadata.canonical)) return `Flag is not in the reviewed safe subset: ${metadata.canonical}.`;
      if (values.has(metadata.canonical)) return `Duplicate flag: ${metadata.canonical}.`;

      let value: string | undefined;
      if (metadata.takesValue) {
        if (equalsAt >= 0) value = token.slice(equalsAt + 1);
        else {
          value = argv[index + 1];
          index += 1;
        }
        if (value === undefined || (value === '' && !EMPTY_VALUE_FLAGS.has(metadata.canonical)) || value.startsWith('-')) return `Flag ${metadata.canonical} requires a value.`;
        if (value !== '') {
          const invalid = validateArgText(value);
          if (invalid) return invalid;
        }
        values.set(metadata.canonical, [value]);
        canonicalTail.push(metadata.canonical, value);
      } else {
        if (equalsAt >= 0) return `Flag ${metadata.canonical} does not take a value.`;
        values.set(metadata.canonical, ['true']);
        canonicalTail.push(metadata.canonical);
      }
    } else {
      if (token === '') return 'Positional arguments cannot be empty.';
      positionals.push(token);
      canonicalTail.push(token);
    }
  }
  return { command, args: [...argv], pathTokens: command.path, values, positionals, canonicalTail };
}

function tierRank(tier: Tier): number {
  return TIERS.indexOf(tier);
}

function getValue(values: Map<string, string[]>, flag: string): string | undefined {
  return values.get(flag)?.[0];
}

function validatePositionals(parsed: ParsedArguments, inventory: Inventory): string | null {
  const { command, positionals } = parsed;
  const required = command.requiredPositionals.reduce((sum, item) => sum + item.min, 0);
  const optionalMax = command.optionalPositionals.reduce((sum, item) => sum + (item.max ?? item.min), 0);
  const policyMax = command.positionals.reduce((sum, item) => sum + (item.required ? 1 : 0), 0);
  const max = Math.max(required + optionalMax, policyMax);
  if (positionals.length < required) return 'A required positional argument is missing.';
  if (positionals.length > max) return 'Unexpected positional argument.';
  if (command.path.join(' ') === 'playfab api') {
    if (positionals.length !== 1 || !PLAYFAB_READ_PATHS.has(positionals[0]!)) return 'PlayFab API path is not in the exact curated read allowlist.';
    const allowlist = inventory.playfabReadAllowlist?.operations ?? [];
    if (!allowlist.some((operation) => operation.path === positionals[0])) return 'PlayFab API path is absent from the pinned read allowlist artifact.';
  }
  if (command.path.join(' ').startsWith('playtest ')) {
    const item = command.positionals[0];
    if (item?.kind === 'uuid' && (positionals.length !== 1 || !UUID.test(positionals[0]!))) return 'Playtest ID must be a UUID.';
  }
  if (positionals.length && !command.positionals.length) return 'This command does not accept positional arguments in v1.';
  if (command.positionals.some((item) => item.kind === 'enum' && item.values && !item.values.includes(positionals[0]!))) return 'Positional value is outside the exact reviewed enum.';
  return null;
}

function validateNativeRequirements(parsed: ParsedArguments): string | null {
  for (const required of parsed.command.requiredFlags) {
    if (required.names.length && !required.names.some((flag) => parsed.values.has(flag))) return `Required input is missing: ${required.names[0]}.`;
  }
  for (const input of parsed.command.requiredInputs ?? []) {
    if (!input.anyOf.some((flag) => parsed.values.has(flag))) return `Required input is missing: ${input.anyOf.join(' or ')}.`;
  }
  if (parsed.command.key === 'playtest create') {
    if (parsed.values.has('--end') === parsed.values.has('--duration')) return 'Pass exactly one of --end or --duration.';
    const duration = getValue(parsed.values, '--duration');
    if (duration && !/^[1-9][0-9]*(?:h|d|w)$/.test(duration)) return '--duration must be a positive whole number of hours, days, or weeks.';
    const idempotencyKey = getValue(parsed.values, '--idempotency-key');
    if (idempotencyKey && (!/^[\x20-\x7e]{1,50}$/.test(idempotencyKey))) return '--idempotency-key must contain 1 to 50 printable ASCII characters.';
  }
  if (parsed.command.key === 'playtest update') {
    const updateFlags = ['--name', '--description', '--long-description', '--start', '--end', '--duration', '--pc-package-id', '--console-package-id', '--audience-id'];
    if (!updateFlags.some((flag) => parsed.values.has(flag))) return 'At least one reviewed playtest field must be supplied for update.';
    if (parsed.values.has('--end') && parsed.values.has('--duration')) return 'Pass at most one of --end or --duration.';
    const duration = getValue(parsed.values, '--duration');
    if (duration && !/^[1-9][0-9]*(?:h|d|w)$/.test(duration)) return '--duration must be a positive whole number of hours, days, or weeks.';
  }
  if (parsed.command.key === 'playfab title-data get' && !parsed.values.has('--key')) return 'Pass at least one explicit --key; whole-title enumeration is not enabled.';
  return null;
}

function validateFlagValues(parsed: ParsedArguments): string | null {
  for (const [flag, allowed] of Object.entries(parsed.command.flagValues ?? {})) {
    const value = getValue(parsed.values, flag);
    if (value !== undefined && !allowed.includes(value)) return `Flag ${flag} must be one of: ${allowed.join(', ')}.`;
  }
  if (parsed.command.key.startsWith('xbl config ') && getValue(parsed.values, '--scope') !== 'sandbox') return 'Only literal --scope sandbox is enabled in v1.';
  return null;
}

function validateTargets(parsed: ParsedArguments, policy: Policy): { error?: string; targets: TypedTarget[] } {
  const targets: TypedTarget[] = [];
  for (const required of parsed.command.requiredTargets) {
    const selected = required.anyOf.find((group) => group.every((flag) => parsed.values.has(flag)));
    if (!selected) {
      if (required.required) return { error: `Explicit ${required.kind} target is required.` , targets: [] };
      continue;
    }
    const value = getValue(parsed.values, selected[0]!);
    if (!value) return { error: `Explicit ${required.kind} target is empty.`, targets: [] };
    if (required.equals && value !== getValue(parsed.values, required.equals) && parsed.command.mode !== 'xbl-config-publish') {
      return { error: `${required.kind} must equal ${required.equals}.`, targets: [] };
    }
    const allowedByKind: Record<string, string[]> = {
      seller: policy.allowedSellers,
      'xbox-title': policy.allowedTitleIds,
      'playfab-title': policy.allowedPlayFabTitleIds,
      store: policy.allowedStoreIds,
      sandbox: policy.allowedSandboxes,
      'source-sandbox': policy.allowedSandboxes,
    };
    const allowed = allowedByKind[required.kind];
    if (!allowed) return { error: `Unsupported target kind ${required.kind}.`, targets: [] };
    if (!allowed.includes(value)) return { error: `${required.kind} target is not in local policy allowlist.`, targets: [] };
    if (required.kind === 'store' && !/^[A-Za-z0-9]{12}$/.test(value)) return { error: 'Store ID must be a 12-character alphanumeric ID.', targets: [] };
    targets.push({ kind: required.kind, value, verified: true });
  }
  return { targets };
}

function successful(
  parsed: ParsedArguments,
  tier: Tier,
  reasons: string[],
  targets: TypedTarget[],
  policy: Policy,
  mode = parsed.command.mode,
  addNativeConfirm = false,
): Classification {
  const command = parsed.command;
  if (tierRank(tier) > tierRank(command.ceiling)) return blocked([...command.path], 'Resolved tier exceeds the inventory safety ceiling.', mode);
  const verifyRead = command.verifyRead.path;
  const serverOwnedFlags = mode === 'xbl-config-publish' && tier !== 'READ'
    ? [{ flag: '--configset', valueSource: 'validatedSourceVersion' }]
    : [];
  const validationOutputs = mode === 'xbl-config-validate' ? ['SourceVersion'] : [];
  return {
    tier,
    reasons,
    argv: [...command.path, ...parsed.canonicalTail],
    commandPath: [...command.path],
    mode,
    targets,
    addNativeConfirm,
    verifyRead: verifyRead ? [...verifyRead] : null,
    readOnly: tier === 'READ',
    executionLimits: { timeoutMs: policy.timeouts.commandMs, outputCapBytes: policy.outputCapBytes },
    serverOwnedFlags,
    validationOutputs,
  };
}

/** Classifies a tokenized argv tail. Agent input never supplies an executable, shell string, or environment. */
export function classify(
  argv: readonly string[],
  policy: Policy,
  inventory: Inventory,
  cliVersion: string,
): Classification {
  let validatedPolicy: Policy;
  try {
    validatedPolicy = parsePolicy(policy);
  } catch (error) {
    return blocked([], error instanceof Error ? error.message : 'Local policy is invalid.');
  }
  const matchedCommand = Array.isArray(argv) ? findCommand(argv, inventory) : undefined;
  const parsedResult = parseArguments(argv, inventory);
  if (typeof parsedResult === 'string') return blocked(matchedCommand?.path ?? [], parsedResult, matchedCommand?.mode ?? 'fixed');
  const parsed = parsedResult;
  const command = parsed.command;
  const path = [...command.path];
  if (cliVersion !== inventory.cliVersion || cliVersion !== validatedPolicy.cliVersion) return blocked(path, 'Xbox CLI version does not match the pinned inventory and local policy.', command.mode);
  if (!command.enabled || (command.defaultTier === 'BLOCKED' && !['xbl-config-publish', 'playfab-api'].includes(command.mode))) return blocked(path, 'This command is blocked by the reviewed inventory policy.', command.mode);
  if (command.mode === 'fixed' && tierRank(command.defaultTier) > tierRank(command.ceiling)) return blocked(path, 'Inventory tier exceeds its reviewed ceiling.', command.mode);

  const nativeError = validateNativeRequirements(parsed);
  if (nativeError) return blocked(path, nativeError, command.mode);
  const positionalError = validatePositionals(parsed, inventory);
  if (positionalError) return blocked(path, positionalError, command.mode);
  const flagError = validateFlagValues(parsed);
  if (flagError) return blocked(path, flagError, command.mode);
  const targetResult = validateTargets(parsed, validatedPolicy);
  if (targetResult.error) return blocked(path, targetResult.error, command.mode);
  const targets = targetResult.targets;

  if (command.mode === 'playfab-api') {
    const apiPath = parsed.positionals[0];
    const allowedReads = inventory.playfabReadAllowlist?.operations ?? [];
    const operation = allowedReads.find((entry) => entry.path === apiPath);
    if (!operation || !PLAYFAB_READ_PATHS.has(apiPath ?? '')) return blocked(path, 'PlayFab API path is not in the exact pinned read allowlist.', command.mode);
    if (operation.credentialStatus !== 'cli-supported' || operation.bodyRequired || operation.requiredBodyFields.length || operation.bodyPolicy !== 'omitted-only') {
      return blocked(path, 'PlayFab API operation credential or body evidence does not satisfy the reviewed read policy.', command.mode);
    }
    return successful(parsed, 'READ', ['Exact PlayFab read operation; explicit PlayFab title required; request bodies are not supported.'], targets, validatedPolicy);
  }

  if (command.mode === 'xbl-config-publish') {
    const destination = getValue(parsed.values, '--sandbox-id')!;
    const source = getValue(parsed.values, '--source-sandbox-id')!;
    if (parsed.values.has('--validate-only')) {
      if (source !== destination) return blocked(path, 'Validation-only must use the same explicit source and destination sandbox.', 'xbl-config-validate');
      return successful(parsed, 'READ', ['Validation-only is a distinct read operation; the validated SourceVersion must be retained as guard-owned metadata for any later publish.'], targets, validatedPolicy, 'xbl-config-validate');
    }
    if (source !== destination) {
      return successful(parsed, 'DESTRUCTIVE', ['Cross-sandbox publish can delete destination-only global storage files.', 'Native confirmation is required by Xbox CLI safety rules.'], targets, validatedPolicy, command.mode, true);
    }
    if (validatedPolicy.verifiedNonprodSandboxes.includes(destination)) {
      return successful(parsed, 'WRITE_NONPROD', ['Same-sandbox publish to a sandbox explicitly designated non-production in local policy.'], targets, validatedPolicy, command.mode, false);
    }
    const prodNamed = isProductionSandbox(destination);
    const reason = prodNamed
      ? 'Destination is a documented production or title-wide sandbox; hard floor is WRITE_PROD.'
      : 'Sandbox is allowed but not verified non-production; hard floor is WRITE_PROD.';
    return successful(parsed, 'WRITE_PROD', [reason], targets, validatedPolicy, command.mode, prodNamed);
  }

  if (command.mode === 'fixed') {
    return successful(parsed, command.defaultTier, [...command.reasons], targets, validatedPolicy,
      command.mode, command.nativeConfirmation.mode === 'always' && command.defaultTier !== 'READ');
  }
  return blocked(path, `Unsupported inventory policy mode ${command.mode}.`, command.mode);
}
