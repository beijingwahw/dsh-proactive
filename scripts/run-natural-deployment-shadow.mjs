import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (file) => sha256(fs.readFileSync(file));
const canonicalProtocolPath = fileURLToPath(new URL('../benchmarks/proactive/natural-shadow-protocol.json', import.meta.url));
const canonicalProtocolSha256 = fileSha256(canonicalProtocolPath);
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const unionDurationMs = (intervals) => {
  const sorted = intervals.filter(([start, end]) => end > start).sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  let total = 0;
  let current = null;
  for (const interval of sorted) {
    if (current === null) current = [...interval];
    else if (interval[0] <= current[1]) current[1] = Math.max(current[1], interval[1]);
    else { total += current[1] - current[0]; current = [...interval]; }
  }
  if (current !== null) total += current[1] - current[0];
  return total;
};

function fail(message) {
  throw new Error(message);
}

function optionsFrom(args) {
  const options = {};
  if (args[0] === '--') args = args.slice(1);
  for (let index = 0; index < args.length; index += 2) {
    if (typeof args[index] !== 'string' || !args[index].startsWith('--') || args[index + 1] === undefined) fail(`Expected --key value pairs at argument ${index}`);
    options[args[index].slice(2)] = args[index + 1];
  }
  return options;
}

function exactKeys(value, keys, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  if (stable(actual) !== stable([...keys].sort())) fail(`${label} has unexpected or missing fields`);
}

function stringArray(value, label, max = 256) {
  if (!Array.isArray(value) || value.length > max || value.some((item) => typeof item !== 'string' || !item || item.length > 128 || /[\u0000-\u001f\u007f/\\]/.test(item))) {
    fail(`${label} must contain safe path-component strings`);
  }
  return [...value];
}

function integer(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) fail(`${label} must be an integer in [${min}, ${max}]`);
  return value;
}

function validateProtocol(raw) {
  exactKeys(raw, ['schemaVersion', 'purpose', 'minimumDurationMs', 'minimumCheckpoints', 'observationReorderGraceMs', 'model', 'excludedPathSegments', 'excludedBasenamePrefixes', 'excludedExtensions', 'claimLimits'], 'protocol');
  if (raw.schemaVersion !== '1.0.0-natural-shadow-protocol') fail('Unsupported protocol schema');
  if (typeof raw.purpose !== 'string' || raw.purpose.length > 500) fail('Invalid protocol purpose');
  integer(raw.minimumDurationMs, 'minimumDurationMs', 1, 31_536_000_000);
  integer(raw.minimumCheckpoints, 'minimumCheckpoints', 1, 1_000_000);
  integer(raw.observationReorderGraceMs, 'observationReorderGraceMs', 1, 10_000);
  exactKeys(raw.model, ['clusterGapMs', 'forecastHorizonMs', 'topK', 'hazardPriorAlpha', 'periodicForecastEnabled', 'maxEvents'], 'model');
  integer(raw.model.clusterGapMs, 'clusterGapMs', 0, 60_000);
  integer(raw.model.forecastHorizonMs, 'forecastHorizonMs', 1, 86_400_000);
  integer(raw.model.topK, 'topK', 1, 100);
  if (typeof raw.model.hazardPriorAlpha !== 'number' || !Number.isFinite(raw.model.hazardPriorAlpha) || raw.model.hazardPriorAlpha <= 0 || raw.model.hazardPriorAlpha > 1_000_000) fail('Invalid hazardPriorAlpha');
  if (raw.model.periodicForecastEnabled !== false) fail('Periodic forecasting is outside this frozen protocol');
  integer(raw.model.maxEvents, 'maxEvents', 1, 2000);
  const requiredSegments = ['.git', '.ssh', '.aws', '.gnupg', 'node_modules', 'dist', 'build', 'coverage', '.next', '.cache', '.venv', 'venv', 'vendor', 'tmp', 'temp', 'secrets', 'private'];
  const segments = stringArray(raw.excludedPathSegments, 'excludedPathSegments');
  if (requiredSegments.some((segment) => !segments.includes(segment))) fail('Protocol omits a mandatory privacy exclusion');
  const prefixes = stringArray(raw.excludedBasenamePrefixes, 'excludedBasenamePrefixes');
  if (['.env', 'credentials', 'id_rsa', 'id_ed25519'].some((prefix) => !prefixes.includes(prefix))) fail('Protocol omits a mandatory basename exclusion');
  stringArray(raw.excludedExtensions, 'excludedExtensions');
  if (!Array.isArray(raw.claimLimits) || raw.claimLimits.length < 6 || raw.claimLimits.some((item) => typeof item !== 'string')) fail('Claim limits are required');
  return raw;
}

function extensionFor(filename, protocol) {
  if (typeof filename !== 'string' || filename.includes('\0')) return null;
  const basename = filename.replace(/\\/g, '/').split('/').pop() ?? '';
  const segments = filename.replace(/\\/g, '/').split('/');
  if (segments.some((segment) => protocol.excludedPathSegments.includes(segment.toLowerCase()))) return null;
  if (protocol.excludedBasenamePrefixes.some((prefix) => basename.toLowerCase().startsWith(prefix))) return null;
  if (basename.lastIndexOf('.') <= 0) return null;
  const match = /\.([A-Za-z0-9][A-Za-z0-9_-]{0,31})$/.exec(basename);
  if (!match || /^(?:\d{10,}|tmp|swp|swo)$/i.test(match[1])) return null;
  const extension = `.${match[1].toLowerCase()}`;
  return protocol.excludedExtensions.includes(extension) ? null : extension;
}

async function observe(protocol, runId) {
  const origin = process.hrtime.bigint();
  const originWall = Date.now();
  const rootReal = fs.realpathSync('.');
  const watchers = new Map();
  let watcherCount = 0;
  let failed = false;
  let stopping = false;
  let observerReady = false;
  let emittedEventCount = 0;
  const uncalibratedEvents = [];
  const elapsedMs = () => Number(process.hrtime.bigint() - origin) / 1e6;
  const atMs = () => Math.round(originWall + elapsedMs());
  const send = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
  const sendEvent = (record) => {
    emittedEventCount += 1;
    if (observerReady) send(record);
    else uncalibratedEvents.push(record);
  };
  const allowed = (relative) => {
    const normalized = relative.replace(/\\/g, '/');
    if (path.isAbsolute(normalized) || normalized.split('/').includes('..')) return false;
    return !normalized.split('/').filter(Boolean).some((segment) => protocol.excludedPathSegments.includes(segment.toLowerCase()));
  };
  const canonicalAllowed = (real) => {
    const relative = path.relative(rootReal, real);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`) && allowed(relative));
  };
  const closeWatcher = (relative) => {
    const info = watchers.get(relative);
    if (!info) return;
    info.watcher.close();
    watchers.delete(relative);
  };
  const closeAll = () => {
    for (const relative of [...watchers.keys()]) closeWatcher(relative);
  };
  const forget = (relative) => {
    const normalized = relative.replace(/\\/g, '/').replace(/^\.\//, '');
    for (const directory of [...watchers.keys()]) {
      if (directory === normalized || directory.startsWith(`${normalized}/`)) closeWatcher(directory);
    }
  };
  const failObserver = () => {
    if (failed) return;
    failed = true;
    send({ type: 'observer-error', runId, atMs: atMs(), monotonicMs: originWall + elapsedMs(), code: 'WATCHER_ERROR' });
    closeAll();
  };
  const parentStillAuthorized = (info) => {
    try {
      const stat = fs.lstatSync(info.full);
      if (stat.isSymbolicLink() || !stat.isDirectory() || stat.dev !== info.device || stat.ino !== info.inode) return false;
      const real = fs.realpathSync(info.full);
      return real === info.real && canonicalAllowed(real);
    } catch {
      return false;
    }
  };
  const attach = (relative) => {
    const normalized = relative.replace(/\\/g, '/').replace(/^\.\//, '');
    if (failed || !allowed(normalized)) return false;
    if (watchers.has(normalized)) return true;
    const full = path.resolve(normalized);
    let stat;
    let real;
    try {
      stat = fs.lstatSync(full);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
      real = fs.realpathSync(full);
    } catch {
      return false;
    }
    if (!canonicalAllowed(real)) return false;
    const watcher = fs.watch(full, { persistent: true }, (kind, filename) => {
      if (failed || stopping || filename === null) return;
      const info = watchers.get(normalized);
      if (!info || !parentStillAuthorized(info)) {
        closeWatcher(normalized);
        return;
      }
      const name = filename.toString();
      if (name.includes('\0') || path.isAbsolute(name)) return;
      const child = path.join(normalized, name).replace(/\\/g, '/');
      if (child.split('/').includes('..') || !allowed(child)) return;
      let childStat = null;
      let childReal = null;
      try {
        const childFull = path.resolve(child);
        childStat = fs.lstatSync(childFull);
        if (childStat.isSymbolicLink()) return;
        childReal = fs.realpathSync(childFull);
      } catch { /* Deleted paths still produce scope events below. */ }
      if (childReal !== null && (path.dirname(childReal) !== info.real || !canonicalAllowed(childReal))) return;
      if (childStat?.isDirectory()) {
        if (kind === 'rename') forget(child);
        attachTree(child, 1);
        return;
      }
      if (!childStat && watchers.has(child)) forget(child);
      const scope = extensionFor(child, protocol);
      if (scope === null) return;
      sendEvent({ type: 'event', runId, eventId: crypto.randomUUID(), scope, observedAtMs: atMs(), monotonicMs: originWall + elapsedMs() });
    });
    watcher.on('error', failObserver);
    watchers.set(normalized, { watcher, full, real, device: stat.dev, inode: stat.ino });
    watcherCount += 1;
    if (watcherCount > 10_000) failObserver();
    return true;
  };
  function attachTree(relative, depth) {
    if (!allowed(relative)) return false;
    if (failed || depth > 64) { failObserver(); return false; }
    if (!attach(relative)) return false;
    let entries;
    try { entries = fs.readdirSync(path.resolve(relative), { withFileTypes: true }); } catch { failObserver(); return false; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const child = path.join(relative, entry.name);
      if (!allowed(child)) continue;
      if (!attachTree(child, depth + 1)) { failObserver(); return false; }
    }
    return true;
  }
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    if (stopping) return;
    input += chunk;
    let newline;
    while ((newline = input.indexOf('\n')) >= 0) {
      const line = input.slice(0, newline);
      input = input.slice(newline + 1);
      if (!line) continue;
      try {
        const request = JSON.parse(line);
        if (request?.type === 'clock-request' && request.runId === runId && typeof request.requestId === 'string') {
          send({ type: 'clock-response', runId, requestId: request.requestId, atMs: atMs(), monotonicMs: originWall + elapsedMs() });
          observerReady = true;
          for (const event of uncalibratedEvents.splice(0)) send(event);
        } else if (request?.type === 'shutdown-request' && request.runId === runId) {
          shutdown();
        }
      } catch { /* Invalid control messages are ignored. */ }
    }
  });
  attachTree('', 0);
  send({ type: 'ready', runId, atMs: atMs(), monotonicMs: originWall + elapsedMs(), watcherDirectoryCount: watchers.size });
  const heartbeat = setInterval(() => {
    send({ type: 'heartbeat', runId, atMs: atMs(), monotonicMs: originWall + elapsedMs(), watcherDirectoryCount: watchers.size });
    send({ type: 'progress', runId, atMs: atMs(), monotonicMs: originWall + elapsedMs(), watcherDirectoryCount: watchers.size });
  }, 1000);
  heartbeat.unref();
  function shutdown() {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    closeAll();
    process.stdin.pause();
    send({ type: 'observer-shutdown', runId, atMs: atMs(), monotonicMs: originWall + elapsedMs(), eventCount: emittedEventCount });
    process.stdout.end(() => process.exit(0));
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

class Ledger {
  constructor(file, runId) {
    this.file = file;
    this.runId = runId;
    this.sequence = 0;
    this.previousHash = '0'.repeat(64);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.descriptor = fs.openSync(file, 'wx', 0o600);
  }

  append(type, payload) {
    const body = { schemaVersion: '1.0.0-natural-shadow-ledger', sequence: this.sequence, previousHash: this.previousHash, type, runId: this.runId, ...payload };
    const recordHash = sha256(stable(body));
    const record = { ...body, recordHash };
    fs.writeSync(this.descriptor, `${stable(record)}\n`);
    fs.fsyncSync(this.descriptor);
    this.sequence += 1;
    this.previousHash = recordHash;
  }

  close() {
    fs.closeSync(this.descriptor);
  }
}

function validateObserverRecord(value, runId) {
  if (value?.runId !== runId || !['ready', 'heartbeat', 'progress', 'event', 'observer-error', 'clock-response', 'observer-shutdown'].includes(value.type)) fail('Invalid observer record');
  const wall = value.atMs ?? value.observedAtMs;
  if (!Number.isFinite(wall) || !Number.isFinite(value.monotonicMs)) fail('Invalid observer timestamp');
  if (value.type === 'event') {
    if (typeof value.eventId !== 'string' || !/^[a-f0-9-]{36}$/.test(value.eventId) || typeof value.scope !== 'string' || !/^\.[a-z0-9_-]{1,32}$/.test(value.scope)) fail('Invalid observer event');
  }
  if (value.type === 'clock-response' && (typeof value.requestId !== 'string' || !value.requestId || value.requestId.length > 128)) fail('Invalid clock response');
  if (value.type === 'observer-shutdown' && (!Number.isSafeInteger(value.eventCount) || value.eventCount < 0)) fail('Invalid observer shutdown count');
  return value;
}

async function run(options) {
  const clockOrigin = process.hrtime.bigint();
  const clockOriginWall = Date.now();
  const nowMs = () => Math.round(clockOriginWall + Number(process.hrtime.bigint() - clockOrigin) / 1e6);
  const protocolPath = path.resolve(options.protocol);
  const ledgerPath = path.resolve(options.ledger);
  const reportPath = path.resolve(options.report);
  const modelPath = path.resolve(options.model);
  const root = fs.realpathSync(path.resolve(options.root));
  const protocol = validateProtocol(JSON.parse(fs.readFileSync(protocolPath, 'utf8')));
  const protocolSha256 = fileSha256(protocolPath);
  if (!fs.statSync(root).isDirectory()) fail('Observed root must be a directory');
  for (const output of [ledgerPath, reportPath]) {
    if (fs.existsSync(output)) fail('Refusing to overwrite existing evidence output');
    let ancestor = path.dirname(output);
    while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
    const canonicalOutput = path.join(fs.realpathSync(ancestor), path.relative(ancestor, output));
    const relative = path.relative(root, canonicalOutput);
    const insideRoot = relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
    if (insideRoot) fail('Evidence outputs must be outside the watched root');
  }
  const durationMs = integer(Number(options.duration ?? protocol.minimumDurationMs), 'duration', 1000, 31_536_000_000);
  const intervalMs = integer(Number(options.interval ?? 300_000), 'interval', 1000, 3_600_000);
  if (intervalMs > protocol.model.forecastHorizonMs) fail('Checkpoint interval cannot exceed forecast horizon');
  const shortTest = options['allow-short-test'] === 'true';
  const enforceTechnicalMinima = options['enforce-test-minima'] === 'true';
  if (!shortTest && protocolSha256 !== canonicalProtocolSha256) fail('Non-short evidence requires the canonical frozen protocol');
  if (!shortTest && (durationMs < protocol.minimumDurationMs || Math.floor(durationMs / intervalMs) < protocol.minimumCheckpoints)) fail('Run does not meet the frozen minimum observation duration');
  if (!shortTest) fail('Natural deployment collection is not authorized; non-short runs require a separately authorized protocol amendment');
  const { ScopeHazardModel } = await import(pathToFileURL(modelPath).href);
  if (typeof ScopeHazardModel !== 'function') fail('Model artifact must export ScopeHazardModel');
  const model = new ScopeHazardModel(protocol.model);
  const runId = crypto.randomUUID();
  const ledger = new Ledger(ledgerPath, runId);
  const rootFingerprint = sha256(stable({ root, device: fs.statSync(root).dev, inode: fs.statSync(root).ino }));
  const hashes = {
    protocolSha256,
    canonicalProtocolSha256,
    runnerSha256: fileSha256(new URL(import.meta.url)),
    modelSha256: fileSha256(modelPath),
    runtimeVersion: process.version,
    platform: `${os.platform()}:${os.arch()}`,
    timeDomain: 'MONOTONIC_ANCHORED_WALL_MS',
    rootFingerprint,
  };
  const startedAtMs = nowMs();
  ledger.append('start', { atMs: startedAtMs, durationMs, intervalMs, shortTest, hashes, protocol });
  const child = spawn(process.execPath, [fileURLToPath(new URL(import.meta.url)), '--observe', 'true', '--protocol', protocolPath, '--runId', runId], {
    cwd: root,
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  child.stdin.setEncoding('utf8');
  child.stdout.setEncoding('utf8');
  let buffer = '';
  let observerReady = false;
  let observerOffsetMs = 0;
  let clockRoundTripMs = null;
  let clockUncertaintyMs = null;
  let pendingClockRequest = null;
  let observerAlive = false;
  let observerExitCode = null;
  let observerExitSignal = null;
  let lastHeartbeatAt = 0;
  let downtime = null;
  const downtimeRecords = [];
  const pendingEvents = [];
  let receivedEventCount = 0;
  let observerShutdown = null;
  let latestObservationAt = startedAtMs;
  const seenEventIds = new Set();
  const predictions = [];
  const predictionById = new Map();
  let checkpointCount = 0;
  let observerProgressCount = 0;
  let stopped = false;

  const closeDowntime = (endMs) => {
    if (downtime === null) return;
    downtimeRecords.push({ startMs: downtime, endMs, durationMs: endMs - downtime });
    ledger.append('downtime', { startMs: downtime, endMs });
    downtime = null;
  };
  const startDowntime = (atMs) => {
    if (downtime === null) downtime = atMs;
  };
  const overlaps = (startMs, endMs) => downtimeRecords.some((item) => item.startMs < endMs && item.endMs > startMs) || (downtime !== null && downtime < endMs);

  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let value;
      try { value = validateObserverRecord(JSON.parse(line), runId); } catch { startDowntime(nowMs()); continue; }
      if (value.type === 'ready') {
        if (observerReady || pendingClockRequest) return;
        const requestId = crypto.randomUUID();
        pendingClockRequest = { requestId, sentAtMs: nowMs() };
        child.stdin.write(`${JSON.stringify({ type: 'clock-request', runId, requestId })}\n`);
      } else if (value.type === 'clock-response') {
        if (!pendingClockRequest || value.requestId !== pendingClockRequest.requestId) return;
        const receivedAtMs = nowMs();
        const childReceiveAtMs = value.atMs;
        const childSendAtMs = value.monotonicMs;
        const roundTripMs = Math.max(0, Math.round(receivedAtMs - pendingClockRequest.sentAtMs - (childSendAtMs - childReceiveAtMs)));
        if (!Number.isInteger(roundTripMs) || roundTripMs < 0 || roundTripMs > 10_000) {
          pendingClockRequest = null;
          startDowntime(receivedAtMs);
          return;
        }
        observerOffsetMs = Math.round(((childReceiveAtMs - pendingClockRequest.sentAtMs) + (childSendAtMs - receivedAtMs)) / 2);
        clockRoundTripMs = roundTripMs;
        clockUncertaintyMs = Math.ceil(roundTripMs / 2);
        ledger.append('observer-clock', { offsetMs: observerOffsetMs, roundTripMs, uncertaintyMs: clockUncertaintyMs });
        pendingClockRequest = null;
        observerReady = true;
        observerAlive = true;
        lastHeartbeatAt = receivedAtMs;
      } else if (value.type === 'heartbeat') {
        if (!observerReady) return;
        observerAlive = true;
        lastHeartbeatAt = value.atMs + observerOffsetMs;
      } else if (value.type === 'observer-shutdown') {
        if (observerShutdown !== null) throw new Error('Duplicate observer shutdown record');
        observerShutdown = value;
        const atMs = value.atMs + observerOffsetMs;
        latestObservationAt = Math.max(latestObservationAt, atMs);
        observerProgressCount += 1;
        ledger.append('observer-progress', { atMs });
      } else if (value.type === 'progress') {
        if (!observerReady) return;
        const atMs = value.atMs + observerOffsetMs;
        latestObservationAt = Math.max(latestObservationAt, atMs);
        observerProgressCount += 1;
        ledger.append('observer-progress', { atMs });
      } else if (value.type === 'observer-error') {
        observerAlive = false;
        startDowntime(value.atMs + observerOffsetMs);
      } else if (observerReady && !seenEventIds.has(value.eventId)) {
        seenEventIds.add(value.eventId);
        receivedEventCount += 1;
        const event = { ...value, observedAtMs: value.observedAtMs + observerOffsetMs, monotonicMs: value.monotonicMs + observerOffsetMs };
        latestObservationAt = Math.max(latestObservationAt, event.observedAtMs);
        pendingEvents.push(event);
        ledger.append('observation', { eventId: event.eventId, scope: event.scope, observedAtMs: event.observedAtMs, monotonicMs: event.monotonicMs });
      }
    }
  });
  let resolveObserverClose;
  const observerClosed = new Promise((resolve) => { resolveObserverClose = resolve; });
  child.on('close', (code, signal) => {
    observerExitCode = code;
    observerExitSignal = signal;
    observerAlive = false;
    resolveObserverClose();
  });
  child.on('exit', (code, signal) => {
    if (!stopped) {
      observerAlive = false;
      startDowntime(nowMs());
      ledger.append('observer-failure', { code: code === null ? 'SIGNALED' : `EXIT_${code}` });
    }
  });
  child.on('error', () => {
    observerAlive = false;
    startDowntime(nowMs());
    ledger.append('observer-failure', { code: 'SPAWN_ERROR' });
  });

  const eligibleEvents = [];
  const tick = () => {
    const now = nowMs();
    if (!stopped && (!observerAlive || now - lastHeartbeatAt > 5000)) {
      observerAlive = false;
      startDowntime(now);
    }
    const watermarkAt = Math.min(now, latestObservationAt - protocol.observationReorderGraceMs - clockUncertaintyMs);
    const eligible = pendingEvents.filter((event) => event.observedAtMs <= watermarkAt).sort((left, right) => left.observedAtMs - right.observedAtMs || left.eventId.localeCompare(right.eventId));
    for (let index = pendingEvents.length - 1; index >= 0; index -= 1) if (pendingEvents[index].observedAtMs <= watermarkAt) pendingEvents.splice(index, 1);
    eligibleEvents.push(...eligible);
    for (const event of eligible) {
      const previous = model.serialize().events.at(-1)?.observedAt ?? -1;
      if (event.observedAtMs < previous) throw new Error(`Observer clock ordering anomaly: ${previous} followed by ${event.observedAtMs}`);
      model.observeScopeEvent(event.scope, event.observedAtMs);
    }
    for (const prediction of predictions) {
      if (prediction.reconciled || prediction.horizonEndMs > watermarkAt) continue;
      const events = eligibleEvents.filter((event) => event.observedAtMs > prediction.atMs && event.observedAtMs <= prediction.horizonEndMs);
      const scopes = [...new Set(events.map((event) => event.scope))].sort();
      const censored = overlaps(prediction.atMs, prediction.horizonEndMs);
      const outcomeId = crypto.randomUUID();
      ledger.append('outcome', {
        outcomeId,
        predictionId: prediction.predictionId,
        atMs: prediction.atMs,
        horizonEndMs: prediction.horizonEndMs,
        closedAtMs: now,
        status: censored ? 'CENSORED' : 'COMPLETE',
        actualScopes: scopes,
        actualObservationCount: events.length,
      });
      prediction.reconciled = true;
      predictionById.set(prediction.predictionId, { outcomeId, status: censored ? 'CENSORED' : 'COMPLETE', actualScopes: scopes, actualObservationCount: events.length, closedAtMs: now });
    }
    if (!stopped) {
      const forecast = model.forecastScopeChanges(now);
      const predictionId = crypto.randomUUID();
      ledger.append('prediction', {
        predictionId,
        atMs: now,
        horizonEndMs: forecast.horizonEndMs,
        eventWatermarkMs: eligibleEvents.length ? eligibleEvents.at(-1).observedAtMs : null,
        modelObservationCount: eligibleEvents.length,
        priorChangeCount: forecast.priorChangeCount,
        knownScopeCount: forecast.knownScopeCount,
        globalRatePerSecond: forecast.globalRatePerSecond,
        forecasts: forecast.forecasts,
        alerts: forecast.forecasts.slice(0, protocol.model.topK),
      });
      predictions.push({ predictionId, atMs: now, horizonEndMs: forecast.horizonEndMs, alerts: forecast.forecasts.slice(0, protocol.model.topK), forecasts: forecast.forecasts, reconciled: false });
      checkpointCount += 1;
    }
  };

  let finishReason = 'PLANNED_DURATION_COMPLETE';
  let timer;
  try {
    await new Promise((resolve, reject) => {
      const readyDeadline = setTimeout(() => reject(new Error('Observer did not become ready')), 10_000);
      const readyPoll = setInterval(() => {
        if (!observerReady) return;
        clearTimeout(readyDeadline);
        clearInterval(readyPoll);
        timer = setInterval(tick, intervalMs);
        const finishDeadline = setTimeout(finish, durationMs);
        finishDeadline.unref();
        function finish() {
          if (stopped) return;
          const now = nowMs();
          const remainingDurationMs = protocol.minimumDurationMs - (now - startedAtMs);
          const remainingCheckpointMs = (protocol.minimumCheckpoints - checkpointCount) * intervalMs;
          if ((!shortTest || enforceTechnicalMinima) && (remainingDurationMs > 0 || remainingCheckpointMs > 0)) {
            setTimeout(finish, Math.max(intervalMs, remainingDurationMs, remainingCheckpointMs) + 25);
            return;
          }
          stopped = true;
          clearInterval(timer);
          child.stdin.write(`${JSON.stringify({ type: 'shutdown-request', runId })}\n`);
          const forceKill = setTimeout(() => child.kill('SIGKILL'), 5000);
          forceKill.unref();
          observerClosed.then(() => { clearTimeout(forceKill); resolve(); });
        }
        process.on('SIGINT', () => { finishReason = 'INTERRUPTED_BY_SIGNAL'; clearTimeout(finishDeadline); finish(); });
        process.on('SIGTERM', () => { finishReason = 'INTERRUPTED_BY_SIGNAL'; clearTimeout(finishDeadline); finish(); });
      }, 20);
    });
  } finally {
    clearInterval(timer);
    child.kill();
  }
  if (!observerReady) fail('Observer clock calibration did not complete');
  if (buffer !== '') fail('Observer stdout ended with a partial record');
  if (observerShutdown === null || observerShutdown.eventCount !== receivedEventCount) fail('Observer shutdown event count does not match received events');
  tick();
  const endedAtMs = nowMs();
  closeDowntime(endedAtMs);
  const endRootFingerprint = sha256(stable({ root, device: fs.statSync(root).dev, inode: fs.statSync(root).ino }));
  ledger.append('end', { atMs: endedAtMs, reason: shortTest ? 'SHORT_TECHNICAL_TEST' : finishReason, observerExitCode, observerExitSignal, rootFingerprint: endRootFingerprint });
  ledger.close();

  const allObservedEvents = [...eligibleEvents, ...pendingEvents];
  const completed = predictions.filter((prediction) => predictionById.get(prediction.predictionId)?.status === 'COMPLETE');
  const censored = predictions.filter((prediction) => predictionById.get(prediction.predictionId)?.status === 'CENSORED');
  const unreconciled = predictions.filter((prediction) => !predictionById.has(prediction.predictionId));
  let alertCount = 0;
  let outcomeConditionedAlertCount = 0;
  let unresolvedKnownOutcomeAlertCount = 0;
  let trueAlertCount = 0;
  let definiteFalseAlertCount = 0;
  let brierTotal = 0;
  let brierCount = 0;
  let recallTotal = 0;
  let recallCount = 0;
  const leadTimes = [];
  for (const prediction of predictions) {
    alertCount += prediction.alerts.length;
    if (predictionById.get(prediction.predictionId)?.status !== 'COMPLETE') {
      unresolvedKnownOutcomeAlertCount += prediction.alerts.length;
      continue;
    }
    const outcome = predictionById.get(prediction.predictionId);
    const actual = new Set(outcome.actualScopes);
    const trueAlerts = prediction.alerts.filter((alert) => actual.has(alert.scope));
    outcomeConditionedAlertCount += prediction.alerts.length;
    trueAlertCount += trueAlerts.length;
    definiteFalseAlertCount += prediction.alerts.length - trueAlerts.length;
    if (actual.size) {
      recallTotal += trueAlerts.length / actual.size;
      recallCount += 1;
    }
    for (const alert of trueAlerts) leadTimes.push(allObservedEvents.find((event) => event.scope === alert.scope && event.observedAtMs > prediction.atMs && event.observedAtMs <= prediction.horizonEndMs).observedAtMs - prediction.atMs);
    for (const forecast of prediction.forecasts) {
      brierTotal += (forecast.probability - (actual.has(forecast.scope) ? 1 : 0)) ** 2;
      brierCount += 1;
    }
  }
  const downtimeMs = downtimeRecords.reduce((sum, item) => sum + item.durationMs, 0);
  const scoredExposureMs = unionDurationMs(completed.map((prediction) => [prediction.atMs, prediction.horizonEndMs]));
  const forecastExposureMs = unionDurationMs(predictions.map((prediction) => [prediction.atMs, prediction.horizonEndMs]));
  const excludedExposureMs = Math.max(endedAtMs - startedAtMs - scoredExposureMs, 0);
  const report = {
    schemaVersion: '1.0.0-natural-shadow-report',
    generatedAt: new Date().toISOString(),
    runId,
    claim: 'SHADOW_FORECASTING_EVIDENCE_ONLY_NOT_NATURAL_DEPLOYMENT_OR_WORLD_BEST_PROOF',
    hashes: { ...hashes, ledgerSha256: fileSha256(ledgerPath) },
    protocolPath,
    protocolSha256: hashes.protocolSha256,
    observation: {
      rootFingerprint, startedAtMs, endedAtMs, durationMs: endedAtMs - startedAtMs,
      intervalMs, observationReorderGraceMs: protocol.observationReorderGraceMs, checkpointCount, minimumCheckpointsMet: checkpointCount >= protocol.minimumCheckpoints,
      minimumDurationMet: endedAtMs - startedAtMs >= protocol.minimumDurationMs,
      shortTest, contentRead: false, pathsPersisted: false, userNotifications: 0,
      observerEventCount: allObservedEvents.length, scopes: [...new Set(allObservedEvents.map((event) => event.scope))].sort(),
      observerProgressCount, clockOffsetMs: observerOffsetMs, clockRoundTripMs, clockUncertaintyMs,
      downtimeMs, downtimeFraction: downtimeMs / Math.max(endedAtMs - startedAtMs, 1), downtimeRecords,
      observerExitCode,
      observerExitSignal,
    },
    metrics: {
      completedPredictionCount: completed.length,
      censoredPredictionCount: censored.length,
      unreconciledPredictionCount: unreconciled.length,
      reconciliationRate: predictions.length ? (completed.length + censored.length) / predictions.length : null,
      predictionsWithActualChanges: completed.filter((prediction) => predictionById.get(prediction.predictionId).actualScopes.length > 0).length,
      actualScopeObservationCount: completed.reduce((sum, prediction) => sum + predictionById.get(prediction.predictionId).actualScopes.length, 0),
      proactiveAlertCount: alertCount,
      outcomeConditionedAlertCount,
      unresolvedKnownOutcomeAlertCount,
      proactiveTrueAlertCount: trueAlertCount,
      definiteFalseAlertCount,
      precisionAtKOnCompleteOutcomes: outcomeConditionedAlertCount ? trueAlertCount / outcomeConditionedAlertCount : null,
      precisionAtKAllAlertsBounds: alertCount > 0 ? { lower: trueAlertCount / alertCount, upper: (trueAlertCount + unresolvedKnownOutcomeAlertCount) / alertCount } : null,
      precisionAtKAllAlertsStatus: alertCount === 0 ? 'NO_ALERTS' : unresolvedKnownOutcomeAlertCount > 0 ? 'BOUNDS_ONLY_UNRESOLVED_OUTCOMES' : 'EXACT_ALL_ALERTS_OUTCOME_RESOLVED',
      recallAtK: recallCount ? recallTotal / recallCount : null,
      meanBrierScoreAcrossKnownScopes: brierCount ? brierTotal / brierCount : null,
      meanLeadTimeMsForTrueAlerts: mean(leadTimes),
      scoredExposureMs,
      forecastExposureMs,
      excludedExposureMs,
      falseAlertsPerHour: forecastExposureMs > 0 ? definiteFalseAlertCount / (forecastExposureMs / 3_600_000) : null,
      falseAlertsPerScoredHour: scoredExposureMs > 0 ? (outcomeConditionedAlertCount - trueAlertCount) / (scoredExposureMs / 3_600_000) : null,
      reactive: { reportedChanges: completed.reduce((sum, prediction) => sum + predictionById.get(prediction.predictionId).actualScopes.length, 0), meanLeadTimeMs: 0 },
      oracle: { precision: 1, recall: 1, deployable: false },
    },
    evidenceLimits: [
      ...protocol.claimLimits,
      'Short technical tests establish harness mechanics only.',
      'Non-short natural deployment collection is disabled because no deployment, recruitment, consent, or data-collection authorization exists.',
      'Incomplete end-of-run horizons are reported as unreconciled, not silently counted as correct.',
      'Superseded legacy denominator note (retained for audit): "False-alert rate uses the union duration of completed scored horizons; censored and unreconciled exposure is excluded and reported separately." The current false-alert denominator uses the union duration of all forecast-exposure horizons, including censored and unreconciled horizons; only definite false alerts enter the numerator, unresolved alerts remain bounded rather than imputed, and completed scored exposure is reported separately.',
      'Prediction and outcome records share an append-only unkeyed hash chain; the observer process cannot read the ledger.',
      'Events observed before clock calibration are buffered and committed only after the observer-clock record.',
      'Observer shutdown advances the stable observation watermark through an appended progress record before final outcome reconciliation.',
      'Outcomes are reconciled only after observer shutdown and complete stdout drainage; shutdown event counts must match received events.',
    ],
    completionAudit: { objective: '世界上最好的主动智能', status: 'NOT_ACHIEVED', worldBestEstablished: false, humanTrustEstablished: false, independentDeploymentSuperiorityEstablished: false },
  };
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${stable(report)}\n`, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ status: 'PASS', output: reportPath, reportSha256: fileSha256(reportPath), metrics: report.metrics }, null, 2));
}

const options = optionsFrom(process.argv.slice(2));
if (options.observe === 'true') {
  const protocol = validateProtocol(JSON.parse(fs.readFileSync(path.resolve(options.protocol), 'utf8')));
  await observe(protocol, options.runId);
} else {
  await run(options);
}
