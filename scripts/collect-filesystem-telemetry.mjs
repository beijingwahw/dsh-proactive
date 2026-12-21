import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);

function parseArgs(args) {
  const options = { intervalMs: 60000, maxSnapshots: 0, ignored: ['.git', 'node_modules', '.verifier-tmp', '.scheduler', 'dist'] };
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!flag?.startsWith('--') || value === undefined) throw new Error('Expected --key value pairs');
    const key = flag.slice(2);
    if (key === 'interval-ms') options.intervalMs = Number(value);
    else if (key === 'max-snapshots') options.maxSnapshots = Number(value);
    else if (key === 'ignore') options.ignored.push(value);
    else if (key === 'root' || key === 'out') options[key] = value;
    else throw new Error(`Unknown option: ${key}`);
  }
  if (!options.root || !options.out) throw new Error('--root and --out are required');
  if (options.ignored.some((value) => typeof value !== 'string' || value.length === 0 || value === '.' || value === '..' || /[\\/\u0000-\u001f\u007f]/.test(value))) throw new Error('ignore values must be single safe path segments');
  if (!Number.isInteger(options.intervalMs) || options.intervalMs < 1000 || options.intervalMs > 86400000) throw new Error('interval-ms must be an integer in [1000, 86400000]');
  if (!Number.isInteger(options.maxSnapshots) || options.maxSnapshots < 0) throw new Error('max-snapshots must be a nonnegative integer');
  options.root = path.resolve(options.root);
  options.out = path.resolve(options.out);
  return options;
}

function scopeFor(name) {
  const basename = path.basename(name);
  if (basename.lastIndexOf('.') <= 0) return null;
  const match = /\.([A-Za-z0-9][A-Za-z0-9_-]{0,31})$/.exec(basename);
  if (!match || /^(?:\d{10,}|tmp|swp)$/i.test(match[1])) return null;
  return `.${match[1].toLowerCase()}`;
}

function scan(root, ignored) {
  const files = new Map();
  const visit = (directory) => {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!ignored.has(entry.name)) visit(absolute);
      } else if (entry.isFile()) {
        const stat = fs.statSync(absolute);
        files.set(absolute, { size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
  };
  visit(root);
  return files;
}

function aggregate(files) {
  const scopes = new Map();
  let totalBytes = 0;
  for (const [absolute, metadata] of files) {
    const scope = scopeFor(absolute);
    if (scope === null) continue;
    const current = scopes.get(scope) ?? { scope, fileCount: 0, totalBytes: 0 };
    current.fileCount += 1;
    current.totalBytes += metadata.size;
    totalBytes += metadata.size;
    scopes.set(scope, current);
  }
  return {
    fileCount: [...scopes.values()].reduce((sum, value) => sum + value.fileCount, 0),
    totalBytes,
    scopes: [...scopes.values()].sort((left, right) => left.scope.localeCompare(right.scope)),
  };
}

function changesBetween(previous, current) {
  const changes = new Map();
  const bump = (scope, field, amount) => {
    if (scope === null) return;
    const value = changes.get(scope) ?? { scope, added: 0, removed: 0, modified: 0, sizeDelta: 0 };
    value[field] += amount;
    changes.set(scope, value);
  };
  for (const [absolute, metadata] of current) {
    const prior = previous.get(absolute);
    const scope = scopeFor(absolute);
    if (prior === undefined) {
      bump(scope, 'added', 1);
      bump(scope, 'sizeDelta', metadata.size);
    } else if (prior.size !== metadata.size || prior.mtimeMs !== metadata.mtimeMs) {
      bump(scope, 'modified', 1);
      bump(scope, 'sizeDelta', metadata.size - prior.size);
    }
  }
  for (const [absolute, metadata] of previous) {
    if (current.has(absolute)) continue;
    bump(scopeFor(absolute), 'removed', 1);
    bump(scopeFor(absolute), 'sizeDelta', -metadata.size);
  }
  return [...changes.values()]
    .filter((value) => value.added || value.removed || value.modified || value.sizeDelta)
    .sort((left, right) => left.scope.localeCompare(right.scope));
}

const options = parseArgs(process.argv.slice(2));
if (!fs.existsSync(options.root) || !fs.statSync(options.root).isDirectory()) throw new Error('root must be an existing directory');
if (fs.existsSync(options.out)) throw new Error(`Refusing to overwrite existing evidence: ${options.out}`);
const relativeOut = path.relative(options.root, options.out);
if (relativeOut === '' || (!relativeOut.startsWith(`..${path.sep}`) && relativeOut !== '..' && !path.isAbsolute(relativeOut))) throw new Error('out must be outside root');
fs.mkdirSync(path.dirname(options.out), { recursive: true });
const ignored = new Set(options.ignored);
const startedAt = new Date().toISOString();
const startedMs = Date.now();
let previous = scan(options.root, ignored);
let sequence = 0;
let previousHash = 'GENESIS';
let stopping = false;
let timer = null;

function append(record) {
  const body = { ...record, sequence, previousSha256: previousHash };
  const recordSha256 = sha256(stable(body));
  fs.appendFileSync(options.out, `${stable({ ...body, recordSha256 })}\n`, 'utf8');
  previousHash = recordSha256;
  sequence += 1;
}

function stop(signal) {
  if (stopping) return;
  stopping = true;
  if (timer !== null) clearTimeout(timer);
  append({ type: 'stop', observedAt: new Date().toISOString(), elapsedMs: Date.now() - startedMs, payload: { signal } });
}

process.once('SIGINT', () => stop('SIGINT'));
process.once('SIGTERM', () => stop('SIGTERM'));
append({ type: 'start', observedAt: startedAt, elapsedMs: 0, payload: { rootSha256: sha256(options.root), intervalMs: options.intervalMs, ignored: [...ignored].sort(), privacy: 'extension-aggregates-only-no-paths-no-content', integrity: 'unkeyed-sha256-chain-detects-accidental-tampering-not-adversarial-forgery' } });
append({ type: 'baseline', observedAt: new Date().toISOString(), elapsedMs: Date.now() - startedMs, payload: { ...aggregate(previous), changes: [] } });
let snapshots = 0;

function poll() {
  if (stopping) return;
  try {
    const current = scan(options.root, ignored);
    append({ type: 'snapshot', observedAt: new Date().toISOString(), elapsedMs: Date.now() - startedMs, payload: { ...aggregate(current), changes: changesBetween(previous, current) } });
    previous = current;
    snapshots += 1;
    if (options.maxSnapshots > 0 && snapshots >= options.maxSnapshots) {
      stop('MAX_SNAPSHOTS');
      return;
    }
    timer = setTimeout(poll, options.intervalMs);
  } catch (error) {
    append({ type: 'scan-error', observedAt: new Date().toISOString(), elapsedMs: Date.now() - startedMs, payload: { errorClass: error instanceof Error ? error.name : 'UNKNOWN_ERROR' } });
    stop('SCAN_ERROR');
    process.exitCode = 1;
  }
}

timer = setTimeout(poll, options.intervalMs);
