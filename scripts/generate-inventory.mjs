#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TIERS = ['READ', 'WRITE_NONPROD', 'WRITE_PROD', 'DESTRUCTIVE', 'LOCAL_PRIVILEGED', 'BLOCKED'];
const RESERVED_AGENT_FLAGS = new Set([
  '--confirm', '--yes', '-y', '--no-input', '--output', '-o', '--skill',
  '--profile', '--client-id', '--tenant-id', '--scopes', '--base-url',
  '--body', '--body-file', '--disable-telemetry', '--verbose', '--help', '-h',
]);
const DOC_URLS = {
  agents: 'https://docs.xbox.com/tools/xbox-cli/cli-for-agents.md',
  safety: 'https://docs.xbox.com/tools/xbox-cli/safety.md',
  commands: 'https://docs.xbox.com/tools/xbox-cli/commands.md',
  authentication: 'https://docs.xbox.com/tools/xbox-cli/authentication.md',
  lifecycle: 'https://docs.xbox.com/tools/xbox-cli/cli-command-lifecycle.md',
  playfabApi: 'https://docs.xbox.com/tools/xbox-cli/playfab-api.md',
  knownIssues: 'https://docs.xbox.com/tools/xbox-cli/known-issues.md',
};
const PLAYFAB_COMMIT = '06cab884ff466236275dac6a1f7c06eaf0b02b80';
const PLAYFAB_REPO = 'https://github.com/PlayFab/API_Specs';
const PLAYFAB_READS = [
  {
    path: '/Admin/GetTitleData',
    operationId: 'GetTitleData',
    reason: 'Microsoft CLI Help documents title-data get as read-only; the API response contains client-readable title settings. The optional body is omitted by policy.',
    evidence: [DOC_URLS.commands, DOC_URLS.playfabApi, DOC_URLS.safety],
    bodyPolicy: 'omitted-only',
  },
  {
    path: '/Catalog/GetCatalogConfig',
    operationId: 'GetCatalogConfig',
    reason: 'The XBOX CLI API Help uses this exact read example; Swagger says only title entities can call it and no request body is required.',
    evidence: [DOC_URLS.agents, DOC_URLS.playfabApi],
    bodyPolicy: 'omitted-only',
  },
  {
    path: '/MultiplayerServer/ListBuildSummariesV2',
    operationId: 'ListBuildSummariesV2',
    reason: 'The agent guide uses this exact list operation as its PlayFab example; Swagger explicitly allows title entity tokens and no request body is required.',
    evidence: [DOC_URLS.agents, DOC_URLS.playfabApi],
    bodyPolicy: 'omitted-only',
  },
];
const PLAYFAB_BLOCKED = [
  {
    path: '/Admin/GetTitleInternalData',
    reason: 'Returns server-only title data; the safer title-data get surface requires an explicit key and omits the internal tier.',
    evidence: [DOC_URLS.commands, DOC_URLS.knownIssues],
  },
  {
    path: '/Admin/UpdatePolicy',
    reason: 'Known issue: OverwritePolicy=true replaces the whole API policy without the native confirmation guard. Keep this endpoint blocked.',
    evidence: [DOC_URLS.knownIssues],
  },
];

const keyOf = (path) => JSON.stringify(path);
const pathText = (path) => path.length ? path.join(' ') : '<root>';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const apiKey = (path) => path;

function fail(message) {
  throw new Error(message);
}

function verifyTier(tier, where) {
  if (!TIERS.includes(tier)) fail(`${where} has invalid tier ${JSON.stringify(tier)}.`);
}

function resolveBody(spec, operation) {
  const parameters = operation.parameters ?? [];
  const bodies = parameters.map((parameter) => {
    const ref = parameter.$ref?.match(/^#\/parameters\/([^/]+)$/)?.[1];
    return ref ? spec.parameters?.[ref] : parameter;
  }).filter((parameter) => parameter?.in === 'body');
  const required = bodies.some((body) => body.required === true);
  const requiredFields = new Set();
  for (const body of bodies) {
    const definitionRef = body.schema?.$ref?.match(/^#\/definitions\/([^/]+)$/)?.[1];
    const definition = definitionRef ? spec.definitions?.[definitionRef] : body.schema;
    for (const field of definition?.required ?? []) requiredFields.add(field);
  }
  return { required, requiredFields: [...requiredFields].sort() };
}

function entityTypes(description) {
  const match = description.match(/Allowed entity token types:\s*([^\r\n]+)/i);
  if (match) return [...new Set(match[1].split(',').map((value) => value.trim().toLowerCase()).filter(Boolean))].sort();
  if (/Only Title Entities can call this API/i.test(description)) return ['title'];
  return [];
}

function credentialStatus(security, types) {
  if (!security.length) return 'unknown';
  const satisfiable = security.some((requirement) => {
    if (!requirement.length) return false;
    return requirement.every((scheme) => scheme === 'SecretKey' || scheme === 'None' || (scheme === 'EntityToken' && types.includes('title')));
  });
  if (satisfiable) return 'cli-supported';
  if (security.every((requirement) => requirement.every((scheme) => scheme === 'SessionTicket' || scheme === 'EntityToken'))) {
    return types.length ? 'unsupported-player-or-server-token' : 'unknown-entity-token-type';
  }
  return 'unsupported';
}

function createPlayfabIndex(swaggerDir, version) {
  const files = readdirSync(swaggerDir).filter((name) => name.endsWith('.swagger.json')).sort();
  if (files.length !== 20) fail(`Expected the 20 pinned PlayFab Swagger files; found ${files.length}.`);
  const specs = [];
  const operations = [];
  const seenPaths = new Map();
  for (const file of files) {
    const content = readFileSync(join(swaggerDir, file));
    const spec = JSON.parse(content.toString('utf8'));
    specs.push({ file, sha256: hash(content), url: `${PLAYFAB_REPO}/blob/${PLAYFAB_COMMIT}/Swagger/PlayFab/${file}` });
    for (const [route, methods] of Object.entries(spec.paths ?? {})) {
      for (const [method, operation] of Object.entries(methods ?? {})) {
        if (method.startsWith('x-')) continue;
        const path = apiKey(route);
        const id = `${method.toUpperCase()} ${path}`;
        if (seenPaths.has(id)) {
          const prior = seenPaths.get(id);
          if (prior.operationId !== operation.operationId) fail(`Conflicting PlayFab operation ${id}.`);
          prior.specFiles.push(file);
          continue;
        }
        const requirements = operation.security ?? spec.security ?? [];
        const security = requirements.map((requirement) => Object.keys(requirement).sort());
        const description = operation.description ?? operation.summary ?? '';
        const types = entityTypes(description);
        const body = resolveBody(spec, operation);
        const readVerb = /^(Get|List|Search)/.test(operation.operationId ?? '');
        const operationMetadata = {
          method: method.toUpperCase(),
          path,
          operationId: operation.operationId,
          specFiles: [file],
          security,
          allowedEntityTypes: types,
          credentialStatus: credentialStatus(security, types),
          readVerb,
          planReadCandidate: /^(Get|List)/.test(operation.operationId ?? ''),
          bodyRequired: body.required,
          requiredBodyFields: body.requiredFields,
        };
        if (path === '/Admin/UpdatePolicy') {
          operationMetadata.policyHazard = 'unconfirmed-policy-overwrite';
          operationMetadata.blocked = true;
        }
        if (path === '/Admin/SetTitleData' || path === '/Admin/SetTitleInternalData') {
          operationMetadata.policyHazard = 'null-value-removes-key';
        }
        if (/^(Delete|Shutdown)/.test(operation.operationId ?? '')) {
          operationMetadata.nativeConfirmation = 'always';
        } else {
          operationMetadata.nativeConfirmation = 'none-documented';
        }
        operations.push(operationMetadata);
        seenPaths.set(id, operationMetadata);
      }
    }
  }
  operations.sort((left, right) => left.path.localeCompare(right.path));
  const byPath = new Map(operations.filter((operation) => operation.method === 'POST').map((operation) => [operation.path, operation]));
  const allowed = PLAYFAB_READS.map((entry) => {
    const operation = byPath.get(entry.path);
    if (!operation || operation.operationId !== entry.operationId) fail(`Curated PlayFab path missing or changed: ${entry.path}.`);
    if (!operation.planReadCandidate) fail(`Curated PlayFab path is not a Get/List operation: ${entry.path}.`);
    if (operation.credentialStatus !== 'cli-supported') fail(`Curated PlayFab path has unsupported/uncertain CLI credentials: ${entry.path}.`);
    if (operation.bodyRequired || operation.requiredBodyFields.length) fail(`Curated PlayFab path requires a request body: ${entry.path}.`);
    return { ...entry, method: operation.method, security: operation.security, allowedEntityTypes: operation.allowedEntityTypes, bodyRequired: operation.bodyRequired, requiredBodyFields: operation.requiredBodyFields, credentialStatus: operation.credentialStatus };
  });
  for (const blocked of PLAYFAB_BLOCKED) {
    const operation = byPath.get(blocked.path);
    if (!operation) fail(`Expected blocked PlayFab path is missing: ${blocked.path}.`);
    blocked.operationId = operation.operationId;
  }
  return {
    schemaVersion: 1,
    cliVersion: version,
    source: {
      repository: PLAYFAB_REPO,
      commit: PLAYFAB_COMMIT,
      commitDate: '2026-11-19T03:06:57Z',
      directory: `Swagger/PlayFab at ${PLAYFAB_COMMIT}`,
      files: specs,
      docs: DOC_URLS,
    },
    counts: {
      operations: operations.length,
      getListOperations: operations.filter((operation) => operation.planReadCandidate).length,
      credentialSatisfiableGetList: operations.filter((operation) => operation.planReadCandidate && operation.credentialStatus === 'cli-supported').length,
      curatedReadOperations: allowed.length,
    },
    operations,
  };
}

function uniqueFlags(command) {
  const out = [];
  const seen = new Set();
  for (const [source, flags] of [['command', command.flags], ['required', command.requiredFlags], ['inherited', command.inheritedFlags]]) {
    for (const flag of flags ?? []) {
      for (const name of flag.names ?? []) {
        if (seen.has(name)) continue;
        seen.add(name);
        out.push({ name, aliases: flag.names.filter((alias) => alias !== name), takesValue: flag.value === true, arity: flag.arity ?? (flag.value ? 'required' : 'none'), source });
      }
    }
  }
  return out;
}

function documentedSafety(command) {
  const safety = command.safety ?? '';
  if (/^Read-only\./i.test(safety) || /^Reads\b/i.test(safety)) return 'READ_ONLY';
  if (/^Destructive and irreversible\./i.test(safety) || /cannot be undone|can't be undone|can't be recovered/i.test(safety)) return 'DESTRUCTIVE';
  if (/^Changes local CLI state|^Changes this PC|^Changes local state/i.test(safety)) return 'LOCAL_CHANGE';
  if (/^Mutates production/i.test(safety)) return 'MUTATES_PRODUCTION';
  if (/^Depends on the API path/i.test(safety)) return 'DYNAMIC';
  return safety ? 'OTHER' : 'MISSING';
}

function blocked(command, reason, evidenceTier = 'BLOCKED') {
  return {
    enabled: false,
    mode: 'fixed',
    defaultTier: 'BLOCKED',
    ceiling: 'BLOCKED',
    evidenceTier,
    reasons: [reason],
    variants: [],
    agentFlags: [],
    positionals: [],
    requiredTargets: [],
    nativeConfirmation: nativeConfirmation(command),
    verifyRead: { path: null, reason: 'No v1 verification command was reviewed for this path.' },
  };
}

function nativeConfirmation(command) {
  const safety = command.safety ?? '';
  if (/--confirm\s+(?:does not|doesn't) apply/i.test(safety)) {
    return { mode: 'none', options: [], reason: 'Safety section states --confirm does not apply.', evidence: safety };
  }
  if (/requires --confirm|require --confirm/i.test(safety)) {
    const conditional = /when |to RETAIL|CERT\.DEBUG|or from a different|when the batch contains|--overwrite/i.test(safety);
    return {
      mode: conditional ? 'conditional' : 'always',
      options: (command.confirmationFlags ?? []).filter((flag) => ['--confirm', '--yes', '-y'].includes(flag)),
      reason: safety,
      evidence: safety,
    };
  }
  if (/asks first at a terminal|asks you to type yes/i.test(safety)) {
    return { mode: 'interactive', options: (command.confirmationFlags ?? []).filter((flag) => ['--confirm', '--yes', '-y'].includes(flag)), reason: safety, evidence: safety };
  }
  if (/^Read-only\./i.test(safety)) return { mode: 'none', options: [], reason: 'Safety section says read-only.', evidence: safety };
  return { mode: 'unknown', options: [], reason: 'Safety wording does not establish native confirmation behavior.', evidence: safety };
}

function simpleRule(command, version) {
  const p = command.path;
  const name = p.join(' ');
  const safety = command.safety ?? '';
  const read = /^Read-only\./i.test(safety);
  const manual = (tier, flags, targets, reasons, verifyRead = null, native = null) => ({
    enabled: true,
    mode: 'fixed',
    defaultTier: tier,
    ceiling: tier,
    evidenceTier: tier,
    reasons,
    variants: [],
    agentFlags: flags,
    positionals: [],
    requiredTargets: targets,
    nativeConfirmation: native ?? nativeConfirmation(command),
    verifyRead: verifyRead ?? { path: null, reason: 'This path is read-only or no specific read-back was verified.' },
  });
  const playtestTarget = [
    { kind: 'seller', required: true, anyOf: [['--seller-id']], reason: 'Playtest commands otherwise select a seller from environment or saved context.' },
    { kind: 'store', required: true, anyOf: [['--store-id']], reason: 'Store ID pins the game without title-to-store lookup.' },
  ];
  const titleTarget = [{ kind: 'playfab-title', required: true, anyOf: [['--playfab-title-id']], reason: 'PlayFab context/environment defaults are not trusted.' }];
  const configTarget = [
    { kind: 'seller', required: true, anyOf: [['--seller-id']], reason: 'Seller context/environment defaults are not trusted.' },
    { kind: 'xbox-title', required: true, anyOf: [['--title-id']], reason: 'Title context/environment defaults are not trusted; --scid is deliberately excluded.' },
    { kind: 'sandbox', required: true, anyOf: [['--sandbox-id']], reason: 'Sandbox context/environment defaults are not trusted.' },
  ];

  if (['playtest list', 'playtest get', 'playtest diff'].includes(name)) {
    const positionals = name === 'playtest list' ? [] : [{ name: 'playtestId', kind: 'uuid', required: true, acceptedValues: 'UUID only; names are ambiguous.' }];
    return {
      ...manual('READ', ['--seller-id', '--store-id', ...(name === 'playtest diff' ? ['--compare-to'] : [])], playtestTarget,
        ['Help marks this command read-only.', 'Store ID and seller must be explicit; --base-url and ambient context are excluded.']),
      positionals,
      verifyRead: { path: ['playtest', 'get'], available: true, reason: 'Read-only Playtest detail lookup; provide the same explicit seller/store targets and Playtest ID.' },
      defaultTier: 'READ', ceiling: 'READ', evidenceTier: 'READ',
    };
  }
  if (name === 'playtest create') {
    const fields = ['--description', '--long-description', '--duration', '--end', '--pc-package-id', '--console-package-id', '--audience-id', '--idempotency-key'];
    return manual('WRITE_PROD', [...playtestTarget.flatMap((target) => target.anyOf[0]), '--name', '--start', ...fields], playtestTarget,
      ['Help says this creates a Partner Center playtest and requires confirmation.', 'No sandbox target flag exists, so this is production-tier; it cannot be classified WRITE_NONPROD.'],
      { path: ['playtest', 'get'], available: true, reason: 'Read the created Playtest by returned ID before any follow-up.' },
      { mode: 'always', options: ['--confirm', '--yes', '-y'], reason: 'Help requires native confirmation; guard appends only after approval.', evidence: safety });
  }
  if (name === 'playtest update') {
    const fields = ['--name', '--description', '--long-description', '--start', '--end', '--duration', '--pc-package-id', '--console-package-id', '--audience-id', '--if-match'];
    return {
      ...manual('WRITE_PROD', [...playtestTarget.flatMap((target) => target.anyOf[0]), ...fields], playtestTarget,
        ['Help says this changes a Partner Center playtest and requires confirmation.', 'No sandbox target flag exists, so this is production-tier; it cannot be classified WRITE_NONPROD.'],
        { path: ['playtest', 'get'], available: true, reason: 'Read current playtest state and ETag before retrying or updating again.' },
        { mode: 'always', options: ['--confirm', '--yes', '-y'], reason: 'Help requires native confirmation; guard appends only after approval.', evidence: safety }),
      positionals: [{ name: 'playtestId', kind: 'uuid', required: true, acceptedValues: 'UUID only; names are ambiguous.' }],
    };
  }
  if (name === 'playtest publish') {
    return {
      ...manual('WRITE_PROD', [...playtestTarget.flatMap((target) => target.anyOf[0]), '--timeout'], playtestTarget,
        ['Help says this offers the playtest to its audiences from its start date and requires confirmation.', 'No sandbox target flag exists, so this is production-tier; it cannot be classified WRITE_NONPROD.'],
        { path: ['playtest', 'get'], available: true, reason: 'Read returned Playtest state before retrying an interrupted publish.' },
        { mode: 'always', options: ['--confirm', '--yes', '-y'], reason: 'Help requires native confirmation; guard appends only after approval.', evidence: safety }),
      positionals: [{ name: 'playtestId', kind: 'uuid', required: true, acceptedValues: 'UUID only; names are ambiguous.' }],
    };
  }
  if (name === 'playtest delete') {
    return {
      ...manual('DESTRUCTIVE', [...playtestTarget.flatMap((target) => target.anyOf[0])], playtestTarget,
        ['Help says deletion cannot be undone and requires confirmation.', 'No sandbox target flag exists; destructive operation is always approval-gated.'],
        { path: ['playtest', 'list'], available: true, reason: 'Check whether the Playtest remains before retrying.' },
        { mode: 'always', options: ['--confirm', '--yes', '-y'], reason: 'Help requires native confirmation; guard appends only after approval.', evidence: safety }),
      positionals: [{ name: 'playtestId', kind: 'uuid', required: true, acceptedValues: 'UUID only; names are ambiguous.' }],
    };
  }

  if (['xbl config status', 'xbl config history'].includes(name) && read) {
    const flags = ['--seller-id', '--title-id', '--sandbox-id'];
    if ((command.flags ?? []).some((flag) => flag.names.includes('--scope'))) flags.push('--scope');
    return manual('READ', flags, configTarget,
      ['Help marks this command read-only.', 'Only sandbox-scoped title reads are in the reviewed v1 surface; --scid and saved context are excluded.']);
  }

  if (name === 'xbl config publish') {
    const native = {
      mode: 'conditional',
      options: ['--confirm', '--yes', '-y'],
      rules: [
        { match: 'sandbox-nonprod-same-source', tier: 'WRITE_NONPROD', when: 'Explicit allowed non-production sandbox; --scope sandbox; source equals destination.' },
        { match: 'production-destination-or-scope', tier: 'WRITE_PROD', when: 'RETAIL, CERT, CERT.DEBUG, HIDDEN/title-wide, account scope, or target not verified as non-production.' },
        { match: 'cross-sandbox', tier: 'DESTRUCTIVE', when: 'Source and destination differ; Help says destination-only global storage files are deleted.' },
        { match: 'validate-only', tier: 'READ', when: 'The exact operation has --validate-only and sends validation without publishing.' },
      ],
      reason: 'Help exposes target-sensitive confirmation and cross-sandbox deletion behavior.',
      evidence: safety,
    };
    return {
      enabled: true,
      mode: 'xbl-config-publish',
      defaultTier: 'BLOCKED',
      ceiling: 'DESTRUCTIVE',
      evidenceTier: 'DYNAMIC',
      reasons: ['Scope and destination determine risk; resolver must select one explicit variant.', 'Require seller, title, destination sandbox, and explicit source sandbox.', 'Never allow user-supplied --scid, --configset, --allow-shared-configuration, --republish, --no-wait, or confirmation flags.'],
      variants: native.rules,
      agentFlags: ['--seller-id', '--title-id', '--sandbox-id', '--source-sandbox-id', '--scope', '--validate-only'],
      flagValues: { '--scope': ['sandbox'] },
      positionals: [],
      requiredTargets: [...configTarget, { kind: 'source-sandbox', required: true, anyOf: [['--source-sandbox-id']], equals: '--sandbox-id' }],
      nativeConfirmation: native,
      verifyRead: { path: ['xbl', 'config', 'status'], available: true, reason: 'Help explicitly names config status as the read-back for publish jobs.' },
      serverOwnedFlags: [{ flag: '--configset', reason: 'Only server may set validated SourceVersion after successful validate-only.' }],
    };
  }

  if (name === 'playfab title-data get') {
    return {
      ...manual('READ', ['--playfab-title-id', '--key'], titleTarget,
        ['Help marks title-data get read-only.', 'At least one explicit --key is required; omit --internal because it returns server-only data.']),
      requiredInputs: [{ anyOf: ['--key'], reason: 'Do not read every key by default.' }],
      verifyRead: { path: ['playfab', 'title-data', 'get'], available: true, reason: 'The command itself is read-only.' },
    };
  }
  if (name === 'playfab api-policy get') {
    return manual('READ', ['--playfab-title-id'], titleTarget,
      ['Help marks this command read-only.', 'Explicit title required; app credentials and saved profiles are excluded.']);
  }
  if (name === 'playfab api') {
    return {
      enabled: true,
      mode: 'playfab-api',
      defaultTier: 'BLOCKED',
      ceiling: 'DESTRUCTIVE',
      evidenceTier: 'DYNAMIC',
      reasons: ['Only exact paths in the pinned curated read allowlist may resolve to READ.', 'All other API paths are BLOCKED in v1; their mutation semantics, credential handling, and request-body transport are not exposed.'],
      variants: [
        { match: 'curated-read-path', tier: 'READ', when: 'Exact path is in the manually reviewed allowlist, target is explicit, and no body is supplied.' },
        { match: 'all-other-api-paths', tier: 'BLOCKED', when: 'All mutations, other known operations, unsupported credentials, required or supplied bodies, hazardous paths, and unknown paths.' },
      ],
      agentFlags: ['--playfab-title-id', '--data-only'],
      positionals: [{ name: 'apiPath', kind: 'enum', required: true, values: PLAYFAB_READS.map((entry) => entry.path) }],
      requiredTargets: titleTarget,
      nativeConfirmation: {
        mode: 'conditional',
        options: ['--confirm', '--yes', '-y'],
        rules: [{ match: 'known-delete-or-shutdown', when: 'CLI Help and safety docs require confirmation for PlayFab Delete* and Shutdown* operations.' }],
        reason: 'Confirmation varies with the exact PlayFab operation.',
        evidence: safety,
      },
      verifyRead: { path: null, reason: 'API-specific read-back is not uniform; the safe subset is read-only.' },
      playfabIndex: `playfab-api-operations.${version}.json`,
      playfabReadAllowlist: `playfab-read-allowlist.${version}.json`,
      bodyPolicy: 'omit-only',
    };
  }

  if (['context set', 'context unset', 'context profile delete', 'pc sandbox set', 'pc sandbox launch-apps'].includes(name)) {
    return blocked(command, 'v1 policy classifies this as LOCAL_PRIVILEGED and does not expose it.', 'LOCAL_PRIVILEGED');
  }
  if (name === 'auth status') {
    return manual('READ', [], [],
      ['Official CLI docs: xbox auth status --output json-compact exits 0 with {"signedIn":false} when signed out; nonzero means it could not check.', 'Read-only auth posture check; no title or seller targeting required.'],
      { path: null, reason: 'Re-running auth status is the verification read for this path.' },
      { mode: 'none', options: [], reason: 'Official CLI docs document a read-only JSON status check with no confirmation behavior.', evidence: 'xbox CLI agent documentation' });
  }
  if (['auth login', 'auth logout', 'upgrade', 'feedback', 'completion'].includes(name)) {
    return blocked(command, 'v1 policy blocks interactive authentication, upgrades, feedback, and completion passthrough.', 'BLOCKED');
  }
  if (/\bdelete\b/.test(name)) return blocked(command, 'This command is destructive; v1 has no reviewed argument/target policy for it.', 'DESTRUCTIVE');
  if (read) return blocked(command, 'Help says read-only, but v1 has no reviewed explicit target and safe argument policy for this command.', 'READ');
  if (/^Mutates production/.test(safety)) return blocked(command, 'Help documents a production mutation, but v1 has no reviewed argument/target policy for it.', 'WRITE_PROD');
  if (/^Changes local/.test(safety)) return blocked(command, 'Help documents local state changes; v1 does not expose them.', 'LOCAL_PRIVILEGED');
  return blocked(command, 'No exact v1 policy was verified for this path; fail closed.', 'BLOCKED');
}

function assertPolicy(command, policy) {
  verifyTier(policy.defaultTier, `${pathText(command.path)} defaultTier`);
  verifyTier(policy.ceiling, `${pathText(command.path)} ceiling`);
  const knownFlags = new Set(uniqueFlags(command).map((flag) => flag.name));
  for (const flag of policy.agentFlags) {
    if (!knownFlags.has(flag)) fail(`${pathText(command.path)} agent flag ${flag} does not appear in Help.`);
    if (RESERVED_AGENT_FLAGS.has(flag)) fail(`${pathText(command.path)} agent flag ${flag} is reserved or prohibited.`);
  }
  for (const variant of policy.variants) if (variant.tier) verifyTier(variant.tier, `${pathText(command.path)} variant ${variant.match}`);
  if (policy.enabled === false && policy.agentFlags.length) fail(`${pathText(command.path)} is blocked but has agent flags.`);
  if (policy.defaultTier === 'BLOCKED' && policy.agentFlags.length && !['xbl-config-publish', 'playfab-api'].includes(policy.mode)) fail(`${pathText(command.path)} has BLOCKED fallback but exposes agent flags.`);
  if (command.executable === false && policy.enabled) fail(`${pathText(command.path)} is not executable but policy enables it.`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    process.stdout.write('Usage: node scripts/generate-inventory.mjs <help-snapshot.json> <pinned-playfab-swagger-dir> [docs-dir]\n');
    return;
  }
  if (args.length < 2 || args.length > 3) fail('Pass a Help snapshot, pinned PlayFab Swagger directory, and optional docs directory.');
  const [snapshotFile, swaggerDir, docsDir] = args.map((arg) => resolve(arg));
  const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8'));
  if (typeof snapshot.cliVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(snapshot.cliVersion)) {
    fail(`Help snapshot cliVersion is invalid: ${JSON.stringify(snapshot.cliVersion)}.`);
  }
  const VERSION = snapshot.cliVersion;
  if (!Array.isArray(snapshot.commands)) fail('Help snapshot is missing its commands array.');
  const sourcePaths = new Set();
  const operationsIndex = createPlayfabIndex(swaggerDir, VERSION);
  const curated = new Set(PLAYFAB_READS.map((entry) => entry.path));
  const commands = snapshot.commands.map((command) => {
    const key = keyOf(command.path);
    if (sourcePaths.has(key)) fail(`Duplicate Help path ${pathText(command.path)}.`);
    sourcePaths.add(key);
    const policy = simpleRule(command, VERSION);
    assertPolicy(command, policy);
    const evidence = command.safety ?? '';
    return {
      path: command.path,
      key: pathText(command.path),
      executable: command.executable,
      experimental: command.experimental,
      flags: uniqueFlags(command),
      requiredFlags: command.requiredFlags ?? [],
      requiredPositionals: command.requiredPositionals ?? [],
      optionalPositionals: command.optionalPositionals ?? [],
      helpSha256: command.helpSha256,
      safetyEvidence: evidence,
      confirmationFlagsHint: command.confirmationFlags ?? [],
      helpSource: command.path.length ? `xbox help ${command.path.join(' ')}` : 'xbox --help',
      safetySourceUrl: command.path[0] === 'playfab' ? DOC_URLS.playfabApi : command.path[0] === 'xbl' ? DOC_URLS.safety : DOC_URLS.commands,
      documentedSafety: documentedSafety(command),
      ...policy,
    };
  });
  if (commands.length !== snapshot.commands.length) fail('Generated inventory is incomplete.');
  if (commands.filter((command) => command.executable).length !== snapshot.commands.filter((command) => command.executable).length) fail('Executable command count changed during generation.');

  const docs = Object.entries(DOC_URLS).map(([name, url]) => {
    let sha256 = null;
    if (docsDir) {
      const localFile = join(docsDir, `${name === 'playfabApi' ? 'playfab-api' : name === 'knownIssues' ? 'known-issues' : name === 'lifecycle' ? 'cli-command-lifecycle' : name}.md`);
      try { sha256 = hash(readFileSync(localFile)); } catch { /* Source URL remains authoritative if a local copy is absent. */ }
    }
    return { name, url, ...(sha256 ? { sha256 } : {}) };
  });
  const readAllowlist = {
    schemaVersion: 1,
    cliVersion: VERSION,
    source: operationsIndex.source,
    selectionRule: 'Only exact reviewed paths are READ. Require exact operation ID, Help-confirmed read verb, CLI-supported credentials, explicit title target, and omitted request body. Search is excluded by v1 policy despite the CLI docs classifying it as read-only.',
    operations: PLAYFAB_READS.map((entry) => {
      const operation = operationsIndex.operations.find((item) => item.method === 'POST' && item.path === entry.path);
      return { ...entry, operationId: operation.operationId, security: operation.security, allowedEntityTypes: operation.allowedEntityTypes, credentialStatus: operation.credentialStatus, bodyRequired: operation.bodyRequired, requiredBodyFields: operation.requiredBodyFields };
    }),
    blockedOperations: PLAYFAB_BLOCKED,
  };
  const commandsIndex = {
    schemaVersion: 1,
    cliVersion: VERSION,
    sources: {
      help: 'Official Xbox CLI binary Help, captured with --disable-telemetry; each path has normalized Help SHA-256.',
      docs,
      playfabSwagger: {
        repository: PLAYFAB_REPO,
        commit: PLAYFAB_COMMIT,
        commitDate: '2026-11-19T03:06:57Z',
        operationIndex: `playfab-api-operations.${VERSION}.json`,
        readAllowlist: `playfab-read-allowlist.${VERSION}.json`,
      },
    },
    outcomePolicy: {
      writesAreNeverAutomaticallyRetried: true,
      unknownWriteMustBeCheckedBeforeRetry: true,
      playfabApi: { genericFailureExitCode: 1, jsonOutcomeField: 'outcomeUnknown', evidence: [DOC_URLS.playfabApi, DOC_URLS.safety, DOC_URLS.knownIssues] },
      documentedExit3: { meaning: 'change sent but outcome unknown, or command-specific outcome; read command Help/safety evidence before retry', evidence: [DOC_URLS.safety, DOC_URLS.commands] },
    },
    counts: {
      commandsAndGroups: commands.length,
      executableCommands: commands.filter((command) => command.executable).length,
      blockedCommands: commands.filter((command) => command.defaultTier === 'BLOCKED').length,
      supportedCommands: commands.filter((command) => command.enabled).length,
      experimentalCommands: commands.filter((command) => command.experimental).length,
      playfabApiReadAllowlist: curated.size,
      playfabApiOperations: operationsIndex.operations.length,
    },
    commands,
  };
  if (readAllowlist.operations.some((entry) => entry.bodyRequired || entry.requiredBodyFields.length)) fail('Read allowlist contains a body-required API operation.');
  if (readAllowlist.operations.some((entry) => entry.credentialStatus !== 'cli-supported')) fail('Read allowlist contains an unsupported credential operation.');

  const targets = [
    [`commands.${VERSION}.json`, commandsIndex],
    [`playfab-api-operations.${VERSION}.json`, operationsIndex],
    [`playfab-read-allowlist.${VERSION}.json`, readAllowlist],
  ];
  for (const [file, data] of targets) writeFileSync(join(ROOT, 'inventory', file), `${JSON.stringify(data, null, 2)}\n`);
  process.stdout.write(`Wrote ${commandsIndex.counts.commandsAndGroups} paths (${commandsIndex.counts.executableCommands} executable); ${commandsIndex.counts.supportedCommands} enabled; ${operationsIndex.counts.operations} PlayFab operations; ${readAllowlist.operations.length} curated reads.\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) {
    console.error(`generate-inventory: ${error.message}`);
    process.exitCode = 1;
  }
}
