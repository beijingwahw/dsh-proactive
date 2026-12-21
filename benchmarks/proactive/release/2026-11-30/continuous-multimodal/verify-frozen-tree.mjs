import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const [mode, repoRoot, auditOrManifest, output] = process.argv.slice(2);
if (!mode || !repoRoot || !auditOrManifest) throw new Error('Usage: snapshot <repo> <audit-log> <out> | finalize <repo> <manifest> <out>');
const root = path.resolve(repoRoot);
const ignoredNames = new Set(['.git', 'node_modules', '.scheduler', '.verifier-tmp']);
const bookkeeping = new Set([
  'README.md',
  'README.en.md',
  'benchmarks/proactive/objective-completion-audit.json',
  'benchmarks/proactive/release/2026-11-30/continuous-multimodal/preflight-provenance.json',
  'benchmarks/proactive/release/2026-11-30/continuous-multimodal/pack-dry-run.json',
  'benchmarks/proactive/release/2026-11-30/continuous-multimodal/verify-full-audit.mjs',
  'benchmarks/proactive/release/2026-11-30/continuous-multimodal/verify-frozen-tree.mjs',
  'benchmarks/proactive/release/2026-11-30/continuous-multimodal/verify-all-200-final-amended.independent.json',
  'benchmarks/proactive/release/2026-11-30/continuous-multimodal/frozen-tree-recheck.json',
  'benchmarks/external/comparator-refresh-2026-11-30/assessment.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verify-assessment.mjs',
  'benchmarks/external/comparator-refresh-2026-11-30/sources/arxiv-2609.39446.md',
  'benchmarks/external/comparator-refresh-2026-11-30/sources/github-duplexact-bench.md',
  'benchmarks/external/comparator-refresh-2026-11-30/sources/arxiv-2609.37559.md',
  'benchmarks/external/comparator-refresh-2026-11-30/sources/github-apm-bench.md',
  'benchmarks/external/comparator-refresh-2026-11-30/sources/arxiv-2610.01508.md',
  'benchmarks/external/comparator-refresh-2026-11-30/sources/arxiv-html-2610.01508v1.md',
  'benchmarks/external/comparator-refresh-2026-11-30/sources/duplexact-project-page.md',
  'benchmarks/external/comparator-refresh-2026-11-30/new-candidates-assessment.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/manifest.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/verification.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/heartbeat-scorer-reproduction.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/realtime-venus-verification.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/omni-life-verification.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/omni-life-aggregate-recomputation.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/recompute-omni-life-aggregates.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/verify.mjs',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/executions/missing-prediction.metrics.cases.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/executions/missing-prediction.metrics.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/executions/missing-prediction.stdout.log',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/executions/mixed-settings.stdout.log',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/executions/predictions-missing.jsonl',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/executions/predictions-mixed-settings.jsonl',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/executions/released-examples.metrics.cases.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/executions/released-examples.metrics.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/executions/released-examples.stdout.log',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/LICENSE',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/packs.json',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/README.md',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/eval/__init__.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/eval/audio.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/eval/common.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/eval/metrics.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/eval/omnipro_parser.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/eval/omnipro_rules.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/eval/score.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/eval/video.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/examples/predictions.jsonl',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/heartbeat/Track 2/examples/references.jsonl',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/omni-life/README.md',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/omni-life/LICENSE',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/omni-life/evaluation/README.md',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/omni-life/evaluation/reproduce.py',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/realtime-venus/README.md',
  'benchmarks/external/comparator-refresh-2026-11-30/verified-candidates-2026-11-30/sources/realtime-venus/LICENSE',
  'benchmarks/proactive/release/2026-11-30/continuous-multimodal/verified-candidates-adversarial-tests.json',
  'benchmarks/proactive/release/2026-11-30/continuous-multimodal/frozen-tree-post-comparator-recheck.json',
]);
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const isIgnored = (name) => ignoredNames.has(name) || name === '.env' || name.startsWith('.env.') || name.endsWith('.log');
const filesUnder = (base, exclude = new Set()) => {
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (isIgnored(entry.name)) continue;
      const full = path.join(current, entry.name);
      const relative = path.relative(root, full).split(path.sep).join('/');
      if (exclude.has(relative)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(relative);
    }
  };
  walk(base);
  return files.sort();
};
const capture = (base, exclude = new Set()) => {
  const files = filesUnder(base, exclude).map((relative) => {
    const bytes = fs.readFileSync(path.join(root, relative));
    return { path: relative, bytes: bytes.length, sha256: sha256(bytes) };
  });
  return {
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    treeSha256: sha256(files.map((file) => `${file.path}\0${file.sha256}\n`).join('')),
  };
};
const captureDistAuditTree = () => {
  const distRoot = path.join(root, 'dist');
  const files = filesUnder(distRoot).map((relative) => {
    const bytes = fs.readFileSync(path.join(root, relative));
    const auditPath = path.relative(distRoot, path.join(root, relative)).split(path.sep).join('/');
    return { path: auditPath, bytes: bytes.length, sha256: sha256(bytes) };
  }).sort((a, b) => a.path.localeCompare(b.path));
  return {
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    treeSha256: sha256(files.map((file) => `${file.path}\0${file.sha256}\n`).join('')),
    files,
  };
};
const workspace = capture(root);
const dist = capture(path.join(root, 'dist'));
const distAuditTree = captureDistAuditTree();
const core = capture(root, new Set([...bookkeeping, ...[...filesUnder(path.join(root, 'dist'))].map((relative) => relative)]));
const common = {
  schemaVersion: '1.0.0-frozen-tree-recheck',
  repoRoot: root.split(path.sep).join('/'),
  ignoredNames: [...ignoredNames].sort(),
  bookkeepingExclusions: [...bookkeeping].sort(),
  coreExcludesDist: true,
  core,
  dist,
  distAuditTree,
};
if (mode === 'snapshot') {
  const audit = JSON.parse(fs.readFileSync(path.resolve(auditOrManifest), 'utf8'));
  const checks = {
    auditStatusPass: audit.status === 'PASS',
    workspaceTreeMatches: audit.workspaceTreeSha256 === workspace.treeSha256,
    originalDistTreeMatches: audit.originalDist?.treeSha256 === distAuditTree.treeSha256,
  };
  const result = {
    ...common,
    capturedAt: new Date().toISOString(),
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    checks,
    fullAuditLog: path.resolve(auditOrManifest).split(path.sep).join('/'),
    fullAuditLogSha256: sha256(fs.readFileSync(auditOrManifest)),
    reportedWorkspaceTreeSha256: audit.workspaceTreeSha256,
    reportedOriginalDistTreeSha256: audit.originalDist?.treeSha256 ?? null,
    workspace,
  };
  if (!output) throw new Error('snapshot requires an output path');
  fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'PASS') process.exitCode = 1;
} else if (mode === 'finalize') {
  const previous = JSON.parse(fs.readFileSync(path.resolve(auditOrManifest), 'utf8'));
  const checks = {
    coreTreeUnchanged: previous.core.treeSha256 === core.treeSha256,
    distTreeUnchanged: previous.dist.treeSha256 === dist.treeSha256,
    distAuditTreeUnchanged: previous.distAuditTree?.treeSha256 === distAuditTree.treeSha256,
  };
  const result = {
    ...common,
    capturedAt: new Date().toISOString(),
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    checks,
    preBookkeeping: {
      capturedAt: previous.capturedAt,
      workspace: previous.workspace,
      reportedWorkspaceTreeSha256: previous.reportedWorkspaceTreeSha256,
      reportedOriginalDistTreeSha256: previous.reportedOriginalDistTreeSha256,
      fullAuditLogSha256: previous.fullAuditLogSha256,
      core: previous.core,
      dist: previous.dist,
      distAuditTree: previous.distAuditTree,
    },
    postBookkeeping: { workspace, core, dist, distAuditTree },
    scope: 'Post-release README, audit, preflight, comparator-assessment, verified-comparator-bundle, adversarial-evidence, and evidence-bookkeeping changes only; source, verifier, benchmark, and dist trees must remain unchanged.',
  };
  if (!output) throw new Error('finalize requires an output path');
  fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'PASS') process.exitCode = 1;
} else {
  throw new Error(`Unknown mode: ${mode}`);
}
