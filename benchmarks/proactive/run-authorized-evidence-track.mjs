import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertEvidenceExecutionAuthorized, EvidenceAuthorizationError } from './evidence-execution-authorization.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const defaultPackagePath = path.join(repoRoot, 'benchmarks/proactive/evidence-execution-authorization-package.json');
const fileSha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

export class EvidenceTrackRunnerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EvidenceTrackRunnerError';
    this.code = code;
  }
}

export async function runAuthorizedEvidenceTrack(options = {}) {
  const packagePath = path.resolve(options.packagePath ?? defaultPackagePath);
  const track = options.track;
  const outputPath = path.resolve(options.outputPath);
  const rawDir = path.resolve(options.rawOutputDir);
  const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  assertEvidenceExecutionAuthorized(packageJson, track);
  const trackConfig = packageJson.tracks[track];
  const runnerPath = path.join(repoRoot, trackConfig.runner.path);
  if (fileSha256(runnerPath) !== trackConfig.runner.sha256) throw new EvidenceTrackRunnerError('EVIDENCE_RUNNER_HASH_MISMATCH', 'Authorized runner hash mismatch');
  if (fs.existsSync(outputPath)) throw new EvidenceTrackRunnerError('EVIDENCE_OUTPUT_EXISTS', 'Refusing to overwrite existing evidence output');
  if (fs.existsSync(rawDir) && fs.readdirSync(rawDir).length > 0) throw new EvidenceTrackRunnerError('EVIDENCE_RAW_OUTPUT_EXISTS', 'Refusing to overwrite nonempty raw output directory');
  fs.mkdirSync(rawDir, { recursive: true });
  const started = performance.now();
  const result = spawnSync(process.execPath, [
    runnerPath,
    '--authorization', packagePath,
    '--track', track,
    '--output', outputPath,
    '--raw-dir', rawDir,
  ], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: packageJson.common.maxWallClockMs,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  const durationMs = performance.now() - started;
  if (result.status !== 0 || result.error) throw new EvidenceTrackRunnerError('EVIDENCE_TRACK_RUN_FAILED', `Evidence track failed with ${result.error?.code ?? `exit-${result.status}`}`);
  if (!fs.existsSync(outputPath)) throw new EvidenceTrackRunnerError('EVIDENCE_TRACK_OUTPUT_MISSING', 'Evidence track did not produce an output');
  const output = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
  if (output.status !== 'PASS' || output.track !== track) throw new EvidenceTrackRunnerError('EVIDENCE_TRACK_OUTPUT_INVALID', 'Evidence track output status or track is invalid');
  if (fs.readdirSync(rawDir).length === 0) throw new EvidenceTrackRunnerError('EVIDENCE_TRACK_RAW_OUTPUT_MISSING', 'Evidence track raw output is missing');
  const metadataPath = `${outputPath}.metadata.json`;
  if (fs.existsSync(metadataPath)) throw new EvidenceTrackRunnerError('EVIDENCE_METADATA_EXISTS', 'Refusing to overwrite existing metadata');
  const metadata = {
    schemaVersion: '1.0.0-authorized-evidence-track-run',
    status: 'PASS',
    track,
    packagePath: path.relative(repoRoot, packagePath).replaceAll('\\', '/'),
    packageSha256: fileSha256(packagePath),
    runnerPath: path.relative(repoRoot, runnerPath).replaceAll('\\', '/'),
    runnerSha256: fileSha256(runnerPath),
    outputPath: path.relative(repoRoot, outputPath).replaceAll('\\', '/'),
    outputSha256: fileSha256(outputPath),
    rawOutputDirectory: path.relative(repoRoot, rawDir).replaceAll('\\', '/'),
    rawOutputFileCount: fs.readdirSync(rawDir).length,
    durationMs,
    exitCode: result.status,
    liveExecutionAuthorized: true,
    fallbackUsed: false,
  };
  fs.writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, { flag: 'wx' });
  return { status: 'PASS', track, outputPath, metadataPath, durationMs, rawOutputFileCount: metadata.rawOutputFileCount };
}

function optionsFrom(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index].replace(/^--/, '');
    const value = argv[index + 1];
    if (!key || value === undefined) throw new EvidenceTrackRunnerError('EVIDENCE_TRACK_ARGUMENT_INVALID', `Invalid argument: ${argv[index]}`);
    options[key] = value;
  }
  for (const key of ['package', 'track', 'out', 'raw-dir']) if (!options[key]) throw new EvidenceTrackRunnerError('EVIDENCE_TRACK_ARGUMENT_MISSING', `Missing --${key}`);
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(scriptPath)) {
  try {
    const options = optionsFrom(process.argv.slice(2));
    const result = await runAuthorizedEvidenceTrack({ packagePath: options.package, track: options.track, outputPath: options.out, rawOutputDir: options['raw-dir'] });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.log(JSON.stringify({ status: 'FAIL', errorCode: error?.code ?? 'EVIDENCE_TRACK_ERROR', errorClass: error?.name ?? 'Error', reasons: error?.details?.reasons ?? [] }, null, 2));
    process.exitCode = 1;
  }
}
