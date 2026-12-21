import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parse } from 'yuku-parser';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceFile = path.join(repoRoot, 'src', 'index.ts');
const distFile = path.join(repoRoot, 'dist', 'index.mjs');
const declarationFile = path.join(repoRoot, 'dist', 'index.d.mts');
const defaultSnapshotFile = path.join(os.tmpdir(), 'dsh-proactive-public-abi.json');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const skippedKeys = new Set(['start', 'end', 'loc', 'range', 'comments', 'tokens']);
const functionTypes = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);

const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

const stableObject = (value) => {
  if (Array.isArray(value)) return value.map(stableObject);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableObject(value[key])]));
  }
  return value;
};

const normalizeText = (value) => value
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|\s)\/\/[^\n]*/g, '$1')
  .replace(/\s+/g, ' ')
  .replace(/\s*([<>,;|&=?\[\]{}():])\s*/g, '$1')
  .replace(/;}/g, '}')
  .trim();

const parseFile = (file, lang) => {
  const source = fs.readFileSync(file, 'utf8');
  const result = parse(source, { lang });
  if (result.diagnostics.length > 0) throw new Error(`Parser diagnostics: ${path.relative(repoRoot, file).replaceAll('\\', '/')}`);
  return { source, program: result.program };
};

const topLevelDeclaration = (program, name, allowedTypes) => {
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (declaration?.id?.name === name && allowedTypes.includes(declaration.type)) return declaration;
  }
  throw new Error(`Missing declaration: ${name}`);
};

const typeText = (node, source) => node ? normalizeText(source.slice(node.start, node.end)) : null;

const parameterShape = (parameter, source) => {
  const target = parameter.type === 'AssignmentPattern' ? parameter.left : parameter;
  const rest = parameter.type === 'RestElement';
  const name = target.type === 'Identifier' ? target.name : source.slice(target.start, target.end).split('=')[0].trim();
  return {
    name: normalizeText(name),
    optional: parameter.optional === true || parameter.type === 'AssignmentPattern',
    rest,
    type: typeText(target.typeAnnotation?.typeAnnotation, source),
  };
};

const callableShape = (node, source, name = node.key?.name ?? node.key?.value ?? '<anonymous>') => ({
  kind: node.type === 'TSCallSignatureDeclaration' ? 'call' : 'method',
  name,
  optional: node.optional === true,
  static: node.static === true,
  parameters: node.params.map((parameter) => parameterShape(parameter, source)),
  returnType: typeText(node.returnType?.typeAnnotation, source),
});

const memberOrder = (a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.kind.localeCompare(b.kind);

const interfaceShape = (declaration, source) => {
  const members = declaration.body.body.map((member) => {
    if (member.type === 'TSPropertySignature') {
      return {
        kind: 'property',
        name: member.key.name ?? member.key.value,
        optional: member.optional === true,
        readonly: member.readonly === true,
        type: typeText(member.typeAnnotation?.typeAnnotation, source),
      };
    }
    if (member.type === 'TSMethodSignature' || member.type === 'TSCallSignatureDeclaration') return callableShape(member, source);
    throw new Error(`Unsupported interface member: ${member.type}`);
  });
  return stableObject(members.sort(memberOrder));
};

const classShape = (declaration, source) => {
  const members = [];
  for (const member of declaration.body.body) {
    if (member.accessibility === 'private' || member.accessibility === 'protected') continue;
    if (member.type === 'MethodDefinition') {
      if (member.kind === 'constructor') {
        members.push({ kind: 'constructor', parameters: member.value.params.map((parameter) => parameterShape(parameter, source)) });
      } else {
        members.push(callableShape(member.value, source, member.key.name ?? member.key.value));
      }
    } else if (member.type === 'PropertyDefinition') {
      members.push({
        kind: 'property',
        name: member.key.name ?? member.key.value,
        optional: member.optional === true,
        readonly: member.readonly === true,
        static: member.static === true,
        type: typeText(member.typeAnnotation?.typeAnnotation, source),
      });
    } else {
      throw new Error(`Unsupported class member: ${member.type}`);
    }
  }
  return stableObject(members.sort((a, b) => a.kind === 'constructor' ? -1 : b.kind === 'constructor' ? 1 : memberOrder(a, b)));
};

const declarationShapes = ({ source, program }) => {
  const service = topLevelDeclaration(program, 'SchedulerService', ['TSInterfaceDeclaration']);
  const registry = topLevelDeclaration(program, 'ToolRegistry', ['ClassDeclaration']);
  const toolDefinition = topLevelDeclaration(program, 'ToolDefinition', ['TSInterfaceDeclaration']);
  return {
    schedulerService: interfaceShape(service, source),
    toolRegistry: classShape(registry, source),
    toolDefinition: interfaceShape(toolDefinition, source),
  };
};

const propertyName = (property) => {
  if (property.computed) return '<computed>';
  if (property.key?.type === 'Identifier') return property.key.name;
  if (property.key?.type === 'Literal' && ['string', 'number'].includes(typeof property.key.value)) return String(property.key.value);
  throw new Error(`Unsupported property key: ${property.key?.type ?? 'missing'}`);
};

const objectFields = (node) => {
  if (node.type !== 'ObjectExpression') throw new Error(`Expected object literal, found ${node.type}`);
  const fields = new Map();
  for (const property of node.properties) {
    if (property.type !== 'Property' || property.method) throw new Error(`Unsupported object member: ${property.type}`);
    const name = propertyName(property);
    if (fields.has(name)) throw new Error(`Duplicate object field: ${name}`);
    fields.set(name, property.value);
  }
  return fields;
};

const staticString = (node) => {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticString(node.left);
    const right = staticString(node.right);
    return left === null || right === null ? null : left + right;
  }
  return null;
};

const safeLiteral = (value) => {
  if (typeof value === 'string' && (/\b(?:api[_-]?key|authorization|bearer|credential|secret|token|password)\b\s*[:=]/i.test(value) || /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/.test(value))) {
    return '<redacted-sensitive-literal>';
  }
  return value;
};

const uniqueByStable = (values) => {
  const unique = new Map(values.map((value) => [stableStringify(value), value]));
  return [...unique.values()].sort((a, b) => stableStringify(a).localeCompare(stableStringify(b)));
};

const structuralDifferences = (left, right, prefix = '') => {
  if (stableStringify(left) === stableStringify(right)) return [];
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) {
    return [`${prefix || '<root>'}: ${stableStringify(left)} !== ${stableStringify(right)}`];
  }
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
  if (Array.isArray(left) && left.length !== right.length) return [`${prefix}.length: ${left.length} !== ${right.length}`];
  return keys.flatMap((key) => structuralDifferences(left[key], right[key], prefix ? `${prefix}.${key}` : key)).slice(0, 40);
};

const outputShape = (node) => {
  if (!node) return { kind: 'void' };
  if (['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ChainExpression', 'AwaitExpression', 'SequenceExpression'].includes(node.type)) {
    return outputShape(node.type === 'SequenceExpression' ? node.expressions.at(-1) : node.expression);
  }
  if (node.type === 'Literal') {
    if (node.value === null) return { kind: 'null' };
    if (typeof node.value === 'string') return { kind: 'string', literal: safeLiteral(node.value) };
    if (typeof node.value === 'number') return { kind: 'number', literal: node.value };
    if (typeof node.value === 'boolean') return { kind: 'boolean', literal: node.value };
    return { kind: typeof node.value };
  }
  if (node.type === 'TemplateLiteral') {
    return node.expressions.length === 0
      ? { kind: 'string', literal: safeLiteral(node.quasis.map((quasi) => quasi.value.cooked).join('')) }
      : { kind: 'string', dynamic: true };
  }
  if (node.type === 'ObjectExpression') {
    const fields = node.properties.map((property) => {
      if (property.type === 'SpreadElement') return { name: '<spread>', dynamic: true };
      return { name: propertyName(property), value: property.method ? { kind: 'function' } : outputShape(property.value) };
    });
    return { kind: 'object', fields: stableObject(fields.sort((a, b) => a.name.localeCompare(b.name))) };
  }
  if (node.type === 'ArrayExpression') {
    const elements = node.elements.filter((element) => element !== null).map(outputShape);
    return { kind: 'array', elementCount: node.elements.length, elementShapes: uniqueByStable(elements) };
  }
  if (node.type === 'ConditionalExpression' || node.type === 'LogicalExpression') {
    return { kind: 'union', variants: uniqueByStable([outputShape(node.consequent ?? node.left), outputShape(node.alternate ?? node.right)]) };
  }
  if (node.type === 'BinaryExpression') {
    if (node.operator === '+') {
      const left = staticString(node.left);
      const right = staticString(node.right);
      if (left !== null && right !== null) return { kind: 'string', literal: safeLiteral(left + right) };
      return { kind: 'dynamic', operator: node.operator };
    }
    if (['-', '*', '/', '%', '**', '<<', '>>', '>>>', '&', '|', '^'].includes(node.operator)) return { kind: 'number', operator: node.operator };
    if (['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof'].includes(node.operator)) return { kind: 'boolean', operator: node.operator };
  }
  if (node.type === 'UnaryExpression') {
    if (node.operator === '!') return { kind: 'boolean', operator: node.operator };
    if (['+', '-', '~'].includes(node.operator)) return { kind: 'number', operator: node.operator };
    if (node.operator === 'typeof') return { kind: 'string', operator: node.operator };
  }
  if (node.type === 'NewExpression') return { kind: 'object', dynamic: true };
  if (functionTypes.has(node.type)) return { kind: 'function' };
  return { kind: 'dynamic', expressionType: node.type };
};

const handlerOutputFixture = (handler) => {
  const returns = [];
  const visit = (node, root = false) => {
    if (!node || typeof node !== 'object') return;
    if (!root && functionTypes.has(node.type)) return;
    if (node.type === 'ReturnStatement') returns.push(outputShape(node.argument));
    if (root && handler.type === 'ArrowFunctionExpression' && handler.body.type !== 'BlockStatement') returns.push(outputShape(handler.body));
    for (const [key, value] of Object.entries(node)) {
      if (skippedKeys.has(key)) continue;
      if (Array.isArray(value)) value.forEach((child) => visit(child));
      else visit(value);
    }
  };
  visit(handler, true);
  return {
    capture: 'static-possible-return-shapes',
    runtimeOutputsExercised: false,
    returnStatementCount: returns.length,
    shapes: uniqueByStable(returns),
  };
};

const runtimeFixtureCase = (name, args, recordedArgs = args) => ({ name, args, recordedArgs });
const runtimeFixtureCases = [
  runtimeFixtureCase('autonomous_execute', { task: 'ABI fixture task', urgency: 0.5 }),
  runtimeFixtureCase('model_dashboard', {}),
  ...[
    'overview', 'patterns', 'model-profile', 'feedback', 'strategies', 'lessons', 'trends',
    'decision-stats', 'goals', 'health', 'evolution', 'autonomy-status', 'world-model',
    'curiosity', 'governance', 'introspect', 'keys', 'topology', 'influence',
  ].map((query_type) => runtimeFixtureCase('query_memory', { query_type, limit: 3 })),
  runtimeFixtureCase('query_memory', { query_type: 'not-a-query-type' }),
  runtimeFixtureCase('query_experience', {}),
  runtimeFixtureCase('distill_knowledge', {}),
  runtimeFixtureCase('mental_report', { action: 'history', limit: 2 }),
  runtimeFixtureCase('mental_report', { action: 'trend' }),
  runtimeFixtureCase('self_knowledge', {}),
  runtimeFixtureCase('meta_cognition', { action: 'status', limit: 2 }),
  runtimeFixtureCase('maintain_memory', { action: 'status' }),
  runtimeFixtureCase('manage_tenants', { action: 'list' }),
  runtimeFixtureCase('manage_tenants', { action: 'stats' }),
  runtimeFixtureCase('manage_tenants', { action: 'match', filePath: 'C:\\fixture\\tenant\\file.ts' }),
  runtimeFixtureCase('manage_encryption', { action: 'check-status' }),
  runtimeFixtureCase('memory_migration', (root) => ({ action: 'export', filePath: path.join(root, 'migration.json') }), { action: 'export', filePath: '<temporary>' }),
  runtimeFixtureCase('memory_migration', (root) => ({ action: 'dry-run', filePath: path.join(root, 'migration.json') }), { action: 'dry-run', filePath: '<temporary>' }),
  runtimeFixtureCase('manage_sync', { action: 'status' }),
  runtimeFixtureCase('manage_consensus', { action: 'status' }),
  runtimeFixtureCase('run_benchmark', { action: 'list-scenarios' }),
  runtimeFixtureCase('run_benchmark', { action: 'list-reports' }),
  runtimeFixtureCase('manage_hot_reload', { action: 'status' }),
  runtimeFixtureCase('manage_autonomy', { action: 'status' }),
  runtimeFixtureCase('manage_autonomy', { action: 'list-goals' }),
  runtimeFixtureCase('manage_autonomy', { action: 'introspect' }),
  runtimeFixtureCase('manage_keys', { action: 'list' }),
  runtimeFixtureCase('prospective_memory', { action: 'list' }),
];
const conditionalRuntimeFixtureCases = [
  runtimeFixtureCase('sheaf_consensus', {
    vertices: [{ id: 'left', dim: 1 }, { id: 'right', dim: 1 }],
    edges: [{ a: 'left', b: 'right' }],
    observations: [{ id: 'left', values: [0.8] }, { id: 'right', values: [0.8] }],
  }),
];
const reviewWindow = Date.UTC(2024, 0, 7);
const reviewTenant = 'abi-review';
const reviewFixtureCases = [runtimeFixtureCase('review_release', {provider: 'lib', at: reviewWindow})];

const createReviewCatalog = (root) => {
  const catalogRoot = path.join(root, 'catalog');
  for (const dir of ['members', 'offers']) fs.mkdirSync(path.join(catalogRoot, dir), {recursive: true});
  const member = {name: 'client', version: '1.0.0'};
  const bytes = JSON.stringify({...member, dependencies: {lib: '^1.0.0'}});
  const digest = sha256(bytes);
  const key = sha256(JSON.stringify([reviewTenant, 'lib', reviewWindow]));
  fs.writeFileSync(path.join(catalogRoot, 'members', digest + '.json'), bytes);
  fs.writeFileSync(path.join(catalogRoot, 'offers', key + '.json'), JSON.stringify({
    schema: 'release-offer.v1', tenant: reviewTenant, provider: 'lib', at: reviewWindow,
    upstream: '1.1.0', candidates: [{...member, digest}],
  }));
  return {catalogRoot, calibrateThrough: reviewWindow};
};

const invokeReviewFixture = async (plugin, tools, args) => {
  const contexts = tools.gateway.contexts;
  const handle = contexts.issue({
    scope: 'tenant', tenantId: reviewTenant, principal: {kind: 'agent', id: 'abi-fixture'},
    capabilities: ['tool:invoke:review_release'], budget: {tokens: 0, cost: 1, wallClockMs: 60_000},
    expiresAt: Date.now() + 60_000, audience: 'tool-execute', purpose: 'abi-fixture',
  });
  try {
    return await plugin.runWithExecutionContext(handle, () => tools.invoke('review_release', args));
  } finally {
    contexts.revoke(handle, 'done');
  }
};

const runtimeStringShape = (value, key = '') => {
  if (safeLiteral(value) !== value) return '<redacted-sensitive-literal>';
  if (/^(?:[A-Za-z]:[\\/]|\\\\|\/|\.{1,2}[\\/])/.test(value) || /(?:^|[\s"'(=])(?:[A-Za-z]:[\\/]|\\\\)/.test(value) || /(?:path|file|directory|folder)/i.test(key) && /[\\/]/.test(value)) return '<path>';
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return '<timestamp>';
  if (/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i.test(value)) return '<id>';
  if (/^(?:signal|goal|report|tenant|node|model)-/i.test(value) || /(?:^|_)id$/i.test(key) || /Id$/.test(key)) return '<id>';
  if (value.includes('\n') || value.length > 200) return '<text>';
  return value;
};

const runtimeOutputShape = (value, key = '') => {
  if (value === null) return { kind: 'null' };
  if (Array.isArray(value)) {
    const elements = value.map((entry) => runtimeOutputShape(entry));
    return { kind: 'array', length: value.length, elementShapes: uniqueByStable(elements) };
  }
  if (typeof value === 'object') {
    return {
      kind: 'object',
      fields: stableObject(Object.fromEntries(Object.entries(value).map(([field, entry]) => [field, runtimeOutputShape(entry, field)]))),
    };
  }
  if (typeof value === 'string') return { kind: 'string', literal: runtimeStringShape(value, key) };
  if (typeof value === 'number') return { kind: 'number' };
  if (typeof value === 'boolean') return { kind: 'boolean', literal: value };
  return { kind: typeof value };
};

const runtimeErrorShape = (error) => ({
  name: error instanceof Error ? error.name : 'UnknownError',
  message: runtimeStringShape(error instanceof Error ? error.message : String(error), 'message'),
});

const runtimeProfileConfig = (root, sheafConsensus = false) => ({
  enableProgress: false,
  experienceStorePath: path.join(root, 'memory.json'),
  dataDir: path.join(root, 'data'),
  models: [{ id: 'fixture-model', endpoint: 'http://127.0.0.1:1' }],
  llm: { fetchImpl: async () => { throw new Error('Runtime fixture network access is disabled'); } },
  nodeRunner: async () => ({ success: true, output: 'fixture' }),
  sentinel: { watchCodeChanges: false, watchErrors: false, watchPerformance: false, aggregationWindow: 60, signalSources: [] },
  autonomy: { enabled: false, ...(sheafConsensus ? { sheafConsensus: { enabled: true } } : {}) },
  encryption: { enabled: false },
  sync: { localNodeId: 'fixture-node', peers: [] },
  consensus: { enabled: false },
  hotReload: { enabled: false },
  tenants: [],
});

const runRuntimeFixtureProfile = async (root, profile, cases) => {
  const { Context } = await import('@deepseek-ai/cordis');
  const plugin = await import(pathToFileURL(distFile).href);
  const profileRoot = path.join(root, profile);
  fs.mkdirSync(profileRoot, { recursive: true });
  const ctx = new Context();
  try {
    const config = runtimeProfileConfig(profileRoot, profile === 'sheaf-consensus');
    if (profile === 'release-review') config.releaseReview = createReviewCatalog(profileRoot);
    plugin.apply(ctx, config);
    const tools = ctx.get('schedulerTools');
    const registeredTools = tools.list().map((tool) => tool.name).sort();
    const fixtures = [];
    for (const fixtureCase of cases) {
      const args = typeof fixtureCase.args === 'function' ? fixtureCase.args(profileRoot) : fixtureCase.args;
      try {
        const output = fixtureCase.name === 'review_release'
          ? await invokeReviewFixture(plugin, tools, args)
          : await tools.invoke(fixtureCase.name, args);
        const jsonOutput = JSON.stringify(output);
        fixtures.push({
          name: fixtureCase.name,
          args: stableObject(fixtureCase.recordedArgs),
          outcome: 'returned',
          output: runtimeOutputShape(jsonOutput === undefined ? undefined : JSON.parse(jsonOutput)),
        });
      } catch (error) {
        fixtures.push({ name: fixtureCase.name, args: stableObject(fixtureCase.recordedArgs), outcome: 'threw', error: runtimeErrorShape(error) });
      }
    }
    return { profile, registeredTools, fixtures };
  } finally {
    await ctx.fiber.dispose();
    fs.rmSync(profileRoot, { recursive: true, force: true });
  }
};

const runtimeFixtureChildEnvironment = (root) => {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  Object.assign(env, {
    HOME: root,
    USERPROFILE: root,
    APPDATA: path.join(root, 'appdata'),
    LOCALAPPDATA: path.join(root, 'localappdata'),
    TEMP: root,
    TMP: root,
    TMPDIR: root,
    NO_COLOR: '1',
  });
  return env;
};

const runRuntimeFixtureChild = async (root) => {
  const resultFile = path.join(root, 'result.json');
  try {
    const profiles = [
      await runRuntimeFixtureProfile(root, 'default', runtimeFixtureCases),
      await runRuntimeFixtureProfile(root, 'sheaf-consensus', conditionalRuntimeFixtureCases),
      await runRuntimeFixtureProfile(root, 'release-review', reviewFixtureCases),
    ];
    fs.writeFileSync(resultFile, `${JSON.stringify({ status: 'PASS', profiles })}\n`);
  } catch (error) {
    fs.writeFileSync(resultFile, `${JSON.stringify({ status: 'FAIL', error: runtimeErrorShape(error) })}\n`);
    process.exitCode = 1;
  }
};

const captureRuntimeFixtures = (expectedToolNames) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-public-abi-runtime-'));
  try {
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), `--runtime-fixture-child=${root}`], {
      cwd: repoRoot,
      env: runtimeFixtureChildEnvironment(root),
      stdio: 'ignore',
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
    });
    const resultFile = path.join(root, 'result.json');
    if (!fs.existsSync(resultFile)) throw new Error(`Runtime fixture child produced no result (exit ${run.status ?? 'null'})`);
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    if (run.status !== 0 || result.status !== 'PASS') throw new Error(`Runtime fixture child failed: ${stableStringify(result.error ?? { exitCode: run.status })}`);
    const coveredTools = [...new Set(result.profiles.flatMap((profile) => profile.fixtures.map((fixture) => fixture.name)))].sort();
    if (stableStringify(coveredTools) !== stableStringify([...expectedToolNames].sort())) throw new Error('Runtime fixtures do not cover every declared tool exactly');
    const [defaults, consensus, reviews] = result.profiles;
    if (defaults.registeredTools.length !== 19 || consensus.registeredTools.length !== 20 ||
        reviews.registeredTools.length !== 20 || defaults.registeredTools.includes('review_release') ||
        !reviews.registeredTools.includes('review_release')) throw new Error('Runtime fixture profile tool counts changed');
    const review = reviews.fixtures[0];
    if (review?.outcome !== 'returned' || review.output?.fields?.declarationStatus?.literal !== 'allowed') {
      throw new Error('Tenant release review did not verify the registered fixture');
    }
    const content = { schemaVersion: '1.0.0', capture: 'real-apply-isolated-temporary-state', profiles: result.profiles };
    return { ...content, sha256: sha256(stableStringify(content)) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};

const extractParameters = (node) => {
  const result = {};
  for (const [name, specNode] of objectFields(node)) {
    const spec = objectFields(specNode);
    const type = staticString(spec.get('type'));
    const description = staticString(spec.get('description'));
    if (type === null || description === null) throw new Error(`Dynamic parameter metadata: ${name}`);
    const value = { type, description };
    if (spec.has('required')) {
      if (spec.get('required').type !== 'Literal' || typeof spec.get('required').value !== 'boolean') throw new Error(`Dynamic required flag: ${name}`);
      value.required = spec.get('required').value;
    }
    if (spec.has('enum')) {
      const enumNode = spec.get('enum');
      if (enumNode.type !== 'ArrayExpression' || enumNode.elements.some((element) => staticString(element) === null)) throw new Error(`Dynamic enum: ${name}`);
      value.enum = enumNode.elements.map(staticString);
    }
    for (const key of spec.keys()) if (!['type', 'description', 'required', 'enum'].includes(key)) throw new Error(`Unsupported parameter metadata: ${name}.${key}`);
    result[name] = value;
  }
  return stableObject(result);
};

const extractTools = ({ source, program }) => {
  const registrations = [];
  const visit = (node, conditions = []) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'IfStatement') {
      const condition = normalizeText(source.slice(node.test.start, node.test.end));
      visit(node.test, conditions);
      visit(node.consequent, [...conditions, condition]);
      visit(node.alternate, [...conditions, `!(${condition})`]);
      return;
    }
    if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression' && node.callee.object?.type === 'Identifier' && node.callee.object.name === 'tools' && node.callee.property?.type === 'Identifier' && node.callee.property.name === 'register') {
      if (node.arguments.length !== 1) throw new Error('Tool registration must have exactly one literal argument');
      const fields = objectFields(node.arguments[0]);
      const name = staticString(fields.get('name'));
      const description = staticString(fields.get('description'));
      const handler = fields.get('handler');
      if (name === null || description === null || !handler || !functionTypes.has(handler.type)) throw new Error('Tool registration must use static metadata and a literal handler');
      registrations.push({
        name,
        description,
        parameters: extractParameters(fields.get('parameters')),
        registrationCondition: conditions.at(-1) ?? null,
        registrationIndex: registrations.length,
        outputFixture: handlerOutputFixture(handler),
      });
    }
    for (const [key, value] of Object.entries(node)) {
      if (skippedKeys.has(key)) continue;
      if (Array.isArray(value)) value.forEach((child) => visit(child, conditions));
      else visit(value, conditions);
    }
  };
  visit(program);
  const names = registrations.map((tool) => tool.name);
  if (new Set(names).size !== names.length) throw new Error('Duplicate tool registration name');
  return registrations.sort((a, b) => a.name.localeCompare(b.name));
};

const buildSnapshot = async (includeRuntimeFixtures = false) => {
  for (const file of [sourceFile, distFile, declarationFile]) if (!fs.existsSync(file)) throw new Error(`Missing ABI input: ${path.relative(repoRoot, file)}`);
  const source = parseFile(sourceFile, 'ts');
  const declarations = parseFile(declarationFile, 'dts');
  const sourceShapes = declarationShapes(source);
  const declarationShapesForDist = declarationShapes(declarations);
  const declarationDifferences = Object.keys(sourceShapes).flatMap((key) => structuralDifferences(sourceShapes[key], declarationShapesForDist[key], key));
  const sourceDeclarationMatchesDist = declarationDifferences.length === 0;
  const root = await import(pathToFileURL(distFile).href);
  const exportNames = Object.keys(root).sort();
  if (exportNames.length !== 1271) throw new Error(`Expected 1271 root runtime exports, found ${exportNames.length}`);
  for (const name of [
    'ToolRegistry',
    'ProspectiveMemoryRuntime',
    'ProspectiveObservationBridge',
    'observationFromSignal',
    'ContinuousMultimodalLifecycle',
    'validateMultimodalContent',
    'validateObservation',
    'validateBatch',
    'observationDigest',
    'evaluateInterventionValue',
    'isInterventionValue',
    'isDecisionEvidence',
  ]) {
    if (typeof root[name] !== 'function') throw new Error(`Required runtime export is missing: ${name}`);
  }

  const sourceTools = extractTools(source);
  if (sourceTools.length !== 21 || sourceTools.filter((tool) => tool.registrationCondition === null).length !== 19) {
    throw new Error(`Expected 21 declared tools and 19 default tools, found ${sourceTools.length}/${sourceTools.filter((tool) => tool.registrationCondition === null).length}`);
  }
  if (sourceShapes.schedulerService.filter((member) => member.kind === 'property').length !== 29) throw new Error('Expected 29 SchedulerService properties');

  const registry = new root.ToolRegistry({ now: () => 0 });
  for (const tool of sourceTools) registry.register({ name: tool.name, description: tool.description, parameters: tool.parameters, handler: () => { throw new Error('ABI snapshot handlers are inert'); } });
  const listedTools = registry.list();
  const schemas = new Map(registry.schemas().map((tool) => [tool.name, tool.schema]));
  const runtimePrototypeMethods = Object.getOwnPropertyNames(root.ToolRegistry.prototype).filter((name) => name !== 'constructor').sort();
  const declaredPublicMethods = sourceShapes.toolRegistry.filter((member) => member.kind === 'method').map((member) => member.name).sort();
  if (declaredPublicMethods.some((name) => !runtimePrototypeMethods.includes(name))) throw new Error('Declared ToolRegistry method is absent at runtime');
  if (stableStringify(listedTools) !== stableStringify(sourceTools.map(({ name, description, parameters }) => ({ name, description, parameters })))) {
    throw new Error('ToolRegistry.list() does not match static tool metadata');
  }

  const definitions = sourceTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    registrationCondition: tool.registrationCondition,
    jsonSchema: schemas.get(tool.name),
    outputFixture: tool.outputFixture,
  }));
  const tools = {
    declaredCount: definitions.length,
    defaultCount: definitions.filter((tool) => tool.registrationCondition === null).length,
    conditionalCount: definitions.filter((tool) => tool.registrationCondition !== null).length,
    registrationOrder: [...sourceTools].sort((a, b) => a.registrationIndex - b.registrationIndex).map((tool) => tool.name),
    definitions,
  };
  const abi = {
    rootRuntimeExports: { count: exportNames.length, names: exportNames },
    schedulerService: { members: sourceShapes.schedulerService },
    schedulerTools: {
      members: sourceShapes.toolRegistry,
      declaredPublicMethods,
      runtimePrototypeMethods,
      declaredPublicMethodsPresentAtRuntime: true,
    },
    tools,
  };
  const runtimeOutputFixtures = includeRuntimeFixtures
    ? captureRuntimeFixtures(sourceTools.map((tool) => tool.name))
    : null;
  const snapshot = {
    schemaVersion: '1.1.0',
    abi,
    runtimeOutputFixtures,
  };
  return {
    ...snapshot,
    abiSha256: sha256(stableStringify(abi)),
    snapshotSha256: sha256(stableStringify(snapshot)),
    provenance: {
      sourceSha256: fileSha256(sourceFile),
      distSha256: fileSha256(distFile),
      declarationSha256: fileSha256(declarationFile),
      sourceDeclarationMatchesDist,
      sourceDeclarationDifferences: declarationDifferences,
      captureMode: includeRuntimeFixtures
        ? 'static-types-inert-registry-plus-isolated-real-apply-fixtures'
        : 'static-types-and-inert-tool-registry',
      runtimeOutputFixtureStatus: includeRuntimeFixtures ? 'EXERCISED_ISOLATED_REAL_APPLY' : 'NOT_EXERCISED_REQUIRES_REAL_APPLY',
      runtimeFixtureIsolation: includeRuntimeFixtures
        ? 'temporary data roots; sanitized environment; network-blocked fetch; no host tool registry; bounded child process; structural outputs only; temporary copy removed; not an OS or network sandbox'
        : null,
      rawOutputPersisted: false,
    },
  };
};

const parseArguments = (args) => {
  let mode = null;
  let output = defaultSnapshotFile;
  let allowStaleDist = false;
  let runtimeFixtures = false;
  for (const argument of args) {
    if (argument === '--allow-stale-dist') allowStaleDist = true;
    else if (argument === '--runtime-fixtures') runtimeFixtures = true;
    else if (argument.startsWith('--write=')) {
      if (mode) throw new Error('Choose exactly one of --write or --check');
      mode = 'write';
      output = argument.slice('--write='.length);
    } else if (argument === '--write') {
      if (mode) throw new Error('Choose exactly one of --write or --check');
      mode = 'write';
    } else if (argument.startsWith('--check=')) {
      if (mode) throw new Error('Choose exactly one of --write or --check');
      mode = 'check';
      output = argument.slice('--check='.length);
    } else if (argument === '--check') {
      if (mode) throw new Error('Choose exactly one of --write or --check');
      mode = 'check';
    } else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!mode || !output) throw new Error('Usage: node scripts/snapshot-public-abi.mjs (--write|--check) [--runtime-fixtures] [--allow-stale-dist]');
  if (allowStaleDist && mode !== 'write') throw new Error('--allow-stale-dist is valid only with --write');
  return { mode, output: path.resolve(output), allowStaleDist, runtimeFixtures };
};

const main = async () => {
  const childArgument = process.argv.slice(2).find((argument) => argument.startsWith('--runtime-fixture-child='));
  if (childArgument) {
    await runRuntimeFixtureChild(path.resolve(childArgument.slice('--runtime-fixture-child='.length)));
    return;
  }
  const options = parseArguments(process.argv.slice(2));
  const expected = options.mode === 'check' ? JSON.parse(fs.readFileSync(options.output, 'utf8')) : null;
  const includeRuntimeFixtures = options.runtimeFixtures || expected?.runtimeOutputFixtures != null;
  const snapshot = await buildSnapshot(includeRuntimeFixtures);
  if (!snapshot.provenance.sourceDeclarationMatchesDist && !options.allowStaleDist) {
    throw new Error(`Source and dist declarations differ (${snapshot.provenance.sourceDeclarationDifferences.join('; ')}); rebuild or explicitly capture with --write --allow-stale-dist`);
  }
  if (options.mode === 'write') {
    fs.mkdirSync(path.dirname(options.output), { recursive: true });
    fs.writeFileSync(options.output, `${stableStringify(stableObject(snapshot))}\n`);
    console.log(JSON.stringify({
      status: 'PASS',
      mode: 'write',
      output: options.output,
      abiSha256: snapshot.abiSha256,
      snapshotSha256: snapshot.snapshotSha256,
      runtimeFixtureSha256: snapshot.runtimeOutputFixtures?.sha256 ?? null,
      rootRuntimeExportCount: snapshot.abi.rootRuntimeExports.count,
      schedulerPropertyCount: snapshot.abi.schedulerService.members.filter((member) => member.kind === 'property').length,
      schedulerMethodCount: snapshot.abi.schedulerService.members.filter((member) => member.kind === 'method').length,
      toolCount: snapshot.abi.tools.declaredCount,
      defaultToolCount: snapshot.abi.tools.defaultCount,
      sourceDeclarationMatchesDist: snapshot.provenance.sourceDeclarationMatchesDist,
      runtimeOutputFixtureStatus: snapshot.provenance.runtimeOutputFixtureStatus,
      rawOutputPersisted: false,
    }, null, 2));
    return;
  }
  const matches = expected.schemaVersion === snapshot.schemaVersion
    && expected.abiSha256 === snapshot.abiSha256
    && expected.snapshotSha256 === snapshot.snapshotSha256
    && stableStringify(expected.abi) === stableStringify(snapshot.abi)
    && stableStringify(expected.runtimeOutputFixtures ?? null) === stableStringify(snapshot.runtimeOutputFixtures);
  const sections = ['rootRuntimeExports', 'schedulerService', 'schedulerTools', 'tools', 'runtimeOutputFixtures'];
  const changedSections = sections.filter((section) => stableStringify(expected.abi?.[section] ?? expected[section] ?? null) !== stableStringify(snapshot.abi?.[section] ?? snapshot[section] ?? null));
  console.log(JSON.stringify({
    status: matches ? 'PASS' : 'FAIL',
    mode: 'check',
    expectedAbiSha256: expected.abiSha256 ?? null,
    actualAbiSha256: snapshot.abiSha256,
    expectedSnapshotSha256: expected.snapshotSha256 ?? null,
    actualSnapshotSha256: snapshot.snapshotSha256,
    expectedRuntimeFixtureSha256: expected.runtimeOutputFixtures?.sha256 ?? null,
    actualRuntimeFixtureSha256: snapshot.runtimeOutputFixtures?.sha256 ?? null,
    changedSections,
    sourceDeclarationMatchesDist: snapshot.provenance.sourceDeclarationMatchesDist,
    runtimeOutputFixtureStatus: snapshot.provenance.runtimeOutputFixtureStatus,
    rawOutputPersisted: false,
  }, null, 2));
  if (!matches) process.exitCode = 1;
};

main().catch((error) => {
  console.log(JSON.stringify({ status: 'FAIL', mode: 'snapshot', fatalError: error instanceof Error ? error.message : 'UNKNOWN_ERROR', rawOutputPersisted: false }, null, 2));
  process.exitCode = 1;
});
