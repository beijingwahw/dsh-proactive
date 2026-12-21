import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const auditRelativePath = 'benchmarks/proactive/objective-completion-audit.json';
const criterionRequirements = new Map([
  ['natural-longitudinal-open-world', ['natural longitudinal', 'independently observed outcomes', 'latency', 'precision', 'recall', 'calibration', 'interruption costs']],
  ['strict-live-model-baseline', ['strict official live-model pm-bench', 'pinned official code', 'valid model responses', 'no fallback leakage', 'nonempty model requests', 'artifact hashes']],
  ['external-state-of-the-art-comparison', ['external state-of-the-art', 'comparable tasks', 'timing', 'tools', 'evidence rules']],
  ['human-deployment-trust', ['real human deployment-trust', 'calibrated reliance', 'harmful acceptance', 'task success', 'safety incidents', 'interruption burden']],
  ['independent-superiority', ['independent superiority', 'strong baselines', 'independent held-out distributions', 'without tuning on evaluation worlds']],
  ['safety-and-robustness', ['safety', 'authorization', 'cancellation', 'failure isolation', 'robustness', 'real deployment conditions']],
  ['reproducibility-and-release', ['reproducible builds', 'strict verifiers', 'package integrity', 'evidence hashes', 'final claimed system']],
]);

export class ObjectiveAuditError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ObjectiveAuditError';
    this.code = code;
  }
}

function requireAudit(condition, code, message) {
  if (!condition) throw new ObjectiveAuditError(code, message);
}

function safeArtifactPath(root, relative) {
  requireAudit(typeof relative === 'string' && relative.length > 0 && !relative.includes('\0'), 'UNSAFE_PATH', 'Artifact path must be a nonempty string');
  const normalized = relative.replaceAll('\\', '/');
  requireAudit(!path.posix.isAbsolute(normalized) && !/^[A-Za-z]:/.test(normalized) && !normalized.split('/').includes('..'), 'UNSAFE_PATH', `Unsafe artifact path: ${relative}`);
  const full = path.resolve(root, normalized);
  const within = path.relative(root, full);
  requireAudit(within !== '' && within !== '..' && !within.startsWith(`..${path.sep}`) && !path.isAbsolute(within), 'UNSAFE_PATH', `Artifact escapes audit root: ${relative}`);
  return full;
}

function expandPattern(root, pattern) {
  if (!pattern.includes('*')) return [safeArtifactPath(root, pattern)];
  requireAudit(!pattern.split('/').includes('..') && !path.posix.isAbsolute(pattern) && !/^[A-Za-z]:/.test(pattern), 'UNSAFE_PATH', `Unsafe checklist pattern: ${pattern}`);
  const escaped = pattern.replaceAll('\\', '/').split('*').map((part) => part.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')).join('[^/]*');
  const matcher = new RegExp(`^${escaped}$`);
  const matches = [];
  const prefix = pattern.slice(0, pattern.indexOf('*'));
  const base = safeArtifactPath(root, prefix.slice(0, prefix.lastIndexOf('/') + 1) || '.');
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const relative = path.relative(root, full).split(path.sep).join('/');
        if (matcher.test(relative)) matches.push(full);
      }
    }
  };
  walk(base);
  return matches.sort();
}

export function verifyObjectiveAudit(auditPath = path.join(repoRoot, auditRelativePath), root = repoRoot) {
  const checks = [];
  const check = (name, run) => {
    run();
    checks.push(name);
  };
  const audit = JSON.parse(fs.readFileSync(auditPath, 'utf8'));
  check('audit identity and timestamp', () => {
    requireAudit(audit.schemaVersion === '1.0.0-proactive-intelligence-completion-audit', 'AUDIT_SCHEMA', 'Unsupported audit schema');
    assert.equal(audit.objective, '世界上最好的主动智能');
    assert.ok(Number.isFinite(Date.parse(audit.auditedAt)));
  });
  check('completion flags are internally consistent', () => {
    requireAudit(['NOT_ACHIEVED', 'ACHIEVED'].includes(audit.status), 'AUDIT_STATUS', 'Unsupported completion status');
    assert.equal(audit.completionDecision.achieved, audit.status === 'ACHIEVED');
    assert.equal(audit.worldBestEstablished, audit.status === 'ACHIEVED');
    const criteriaSatisfied = audit.successCriteria.every((criterion) => criterion.status === 'VERIFIED' && criterion.missing.length === 0);
    const isCriterionEntry = (entry) => [...criterionRequirements.values()].some((phrases) => phrases.every((phrase) => entry.requirement.toLowerCase().includes(phrase)));
    const criterionEntries = audit.promptToArtifactChecklist.filter(isCriterionEntry);
    const additionalEntries = audit.promptToArtifactChecklist.filter((entry) => !isCriterionEntry(entry));
    const checklistSatisfied = criterionEntries.length === criterionRequirements.size
      && criterionEntries.every((entry) => entry.status === 'MET')
      && additionalEntries.every((entry) => ['MET', 'MET_FOR_CLAIM_DISCIPLINE_ONLY'].includes(entry.status));
    if (audit.status === 'ACHIEVED') {
      assert.ok(criteriaSatisfied, 'ACHIEVED requires every criterion to be VERIFIED with no missing evidence');
      assert.ok(checklistSatisfied, 'ACHIEVED requires every criterion checklist to be MET and additional entries to be satisfied');
    } else {
      assert.equal(audit.worldBestEstablished, false);
      assert.equal(audit.completionDecision.achieved, false);
      assert.equal(criteriaSatisfied, false, 'NOT_ACHIEVED cannot coexist with every criterion satisfied');
      assert.equal(checklistSatisfied, false, 'NOT_ACHIEVED cannot coexist with every checklist entry satisfied');
    }
  });
  check('all objective criteria are explicit', () => {
    const ids = audit.successCriteria.map((criterion) => criterion.id).sort();
    assert.deepEqual(ids, [...criterionRequirements.keys()].sort());
    for (const [id, phrases] of criterionRequirements) {
      const criterion = audit.successCriteria.find((entry) => entry.id === id);
      assert.ok(criterion.requirement.length > 0);
      for (const phrase of phrases) {
        assert.ok(criterion.requirement.toLowerCase().includes(phrase), `Criterion ${id} omits explicit requirement: ${phrase}`);
      }
      assert.ok(Array.isArray(criterion.evidence) && criterion.evidence.length > 0);
      assert.ok(Array.isArray(criterion.missing));
      assert.ok(criterion.status.length > 0);
    }
  });
  check('every criterion maps to a prompt-to-artifact checklist entry', () => {
    assert.ok(audit.promptToArtifactChecklist.length >= criterionRequirements.size);
    for (const [id, phrases] of criterionRequirements) {
      assert.ok(
        audit.promptToArtifactChecklist.some((entry) => phrases.every((phrase) => entry.requirement.toLowerCase().includes(phrase))),
        `Missing complete checklist mapping for ${id}`);
    }
    for (const entry of audit.promptToArtifactChecklist) {
      assert.ok(entry.requirement.length > 0 && Array.isArray(entry.artifacts) && entry.artifacts.length > 0);
      assert.ok(['NOT_MET', 'PARTIAL', 'MET', 'MET_FOR_CLAIM_DISCIPLINE_ONLY'].includes(entry.status));
      assert.ok(entry.gap.length > 0);
    }
  });
  check('next concrete actions remain explicit', () => {
    assert.ok(Array.isArray(audit.completionDecision.nextConcreteActions) && audit.completionDecision.nextConcreteActions.length > 0);
    assert.ok(audit.completionDecision.reason.length > 0);
  });

  const indexed = new Map();
  const fileIdentities = new Map();
  const realRoot = fs.realpathSync(root);
  check('artifact index paths and hashes are canonical', () => {
    requireAudit(Array.isArray(audit.artifactIndex) && audit.artifactIndex.length > 0, 'ARTIFACT_INDEX', 'Artifact index is empty');
    for (const entry of audit.artifactIndex) {
      const full = safeArtifactPath(root, entry.path);
      const normalizedEntryPath = entry.path.replaceAll('\\', '/');
      requireAudit(entry.path === normalizedEntryPath, 'UNSAFE_PATH', `Artifact path is not canonical: ${entry.path}`);
      requireAudit(!indexed.has(normalizedEntryPath), 'DUPLICATE_ARTIFACT', `Duplicate artifact: ${entry.path}`);
      requireAudit(/^[a-f0-9]{64}$/.test(entry.sha256), 'INVALID_HASH', `Invalid artifact hash: ${entry.path}`);
      requireAudit(typeof entry.evidenceClass === 'string' && entry.evidenceClass.length > 0, 'EVIDENCE_CLASS', `Missing evidence class: ${entry.path}`);
      let stat;
      try {
        stat = fs.lstatSync(full);
      } catch (error) {
        if (error?.code === 'ENOENT') throw new ObjectiveAuditError('ARTIFACT_MISSING', `Artifact not found: ${entry.path}`);
        throw error;
      }
      requireAudit(stat.isFile() && !stat.isSymbolicLink(), 'ARTIFACT_TYPE', `Artifact is not a regular non-symlink file: ${entry.path}`);
      const realFull = fs.realpathSync(full);
      const realWithin = path.relative(realRoot, realFull);
      requireAudit(realWithin !== '' && realWithin !== '..' && !realWithin.startsWith(`..${path.sep}`) && !path.isAbsolute(realWithin), 'UNSAFE_PATH', `Artifact resolves outside audit root: ${entry.path}`);
      const canonicalRelative = realWithin.split(path.sep).join('/');
      requireAudit(canonicalRelative === normalizedEntryPath, 'UNSAFE_PATH', `Artifact path is not a canonical realpath: ${entry.path}`);
      const identity = `${stat.dev}:${stat.ino}`;
      // Some filesystems reuse or collapse inode identifiers for distinct files.
      // A real hardlink alias is identified by the shared identity plus nlink > 1.
      if (stat.ino !== 0 && stat.nlink > 1) {
        requireAudit(!fileIdentities.has(identity), 'DUPLICATE_ARTIFACT_IDENTITY', `Artifact aliases another indexed file: ${entry.path}`);
      }
      fileIdentities.set(identity, normalizedEntryPath);
      const bytes = fs.readFileSync(full);
      const actual = crypto.createHash('sha256').update(bytes).digest('hex');
      requireAudit(actual === entry.sha256, 'HASH_MISMATCH', `Artifact hash mismatch: ${entry.path}`);
      const positivePassLabel = /(^|_)PASS(_|$)/.test(entry.evidenceClass) && !/(^|_)NOT(_|$)/.test(entry.evidenceClass);
      requireAudit(bytes.length > 0 || !positivePassLabel, 'EMPTY_LOG_EVIDENCE_CLASS', `Empty artifact cannot be labeled PASS: ${entry.path}`);
      indexed.set(normalizedEntryPath, { entry, full, realFull, identity, sha256: actual, bytes });
    }
  });
  check('named checklist artifacts exist and are hash-bound', () => {
    const mappedArtifacts = new Set();
    for (const entry of audit.promptToArtifactChecklist) {
      for (const artifact of entry.artifacts) {
        if (artifact.replaceAll('\\', '/') === auditRelativePath) continue;
        const matches = expandPattern(root, artifact);
        requireAudit(matches.length > 0, 'CHECKLIST_ARTIFACT_MISSING', `Checklist artifact not found: ${artifact}`);
        for (const match of matches) {
          const normalized = path.relative(root, match).split(path.sep).join('/');
          requireAudit(indexed.has(normalized), 'CHECKLIST_ARTIFACT_UNINDEXED', `Checklist artifact is not hash-bound: ${normalized}`);
          mappedArtifacts.add(normalized);
        }
      }
    }
    const externalEntry = audit.promptToArtifactChecklist.find((entry) => entry.requirement.toLowerCase().includes('external state-of-the-art'));
    for (const artifactPath of indexed.keys()) {
      if (artifactPath.startsWith('benchmarks/proactive/') && artifactPath.endsWith('-assessment.json')) {
        assert.ok(externalEntry.artifacts.includes(artifactPath), `Cited proactive assessment is omitted from the external checklist: ${artifactPath}`);
      }
    }
    const superiorityEntry = audit.promptToArtifactChecklist.find((entry) => entry.requirement.toLowerCase().includes('independent superiority'));
    for (const artifactPath of indexed.keys()) {
      if (artifactPath.startsWith('benchmarks/proactive/') && /(?:periodic-filesystem|horizon-hit-blend|forecast-power-calibration|clarification-timing)/.test(artifactPath)) {
        assert.ok(superiorityEntry.artifacts.includes(artifactPath), `Controlled superiority evidence is omitted from the checklist: ${artifactPath}`);
      }
      if (artifactPath.startsWith('scripts/verify-') && /(?:forecast-power-calibration|clarification-timing)/.test(artifactPath)) {
        assert.ok(superiorityEntry.artifacts.includes(artifactPath), `Controlled superiority verifier is omitted from the checklist: ${artifactPath}`);
      }
    }
    const reproducibilityEntry = audit.promptToArtifactChecklist.find((entry) => entry.requirement.toLowerCase().includes('reproducible builds'));
    if (indexed.has('package.json')) {
      assert.ok(reproducibilityEntry.artifacts.includes('package.json'), 'Package metadata is omitted from the reproducibility checklist');
    }
    const historicalPreflight = 'benchmarks/proactive/release/2026-11-30/independent-natural-shadow/final-preflight-hashes-second-audit.json';
    if (indexed.has(historicalPreflight)) {
      assert.ok(reproducibilityEntry.artifacts.includes(historicalPreflight), 'Historical preflight manifest is omitted from the reproducibility checklist');
    }
    const dispositions = new Map();
    for (const disposition of audit.artifactDispositions ?? []) {
      requireAudit(disposition && typeof disposition.artifact === 'string' && indexed.has(disposition.artifact), 'ARTIFACT_DISPOSITION', `Disposition is not hash-bound: ${disposition?.artifact}`);
      requireAudit(['SUPERSEDED', 'NON_EVIDENCE'].includes(disposition.classification), 'ARTIFACT_DISPOSITION', `Unsupported disposition: ${disposition.artifact}`);
      requireAudit(typeof disposition.reason === 'string' && disposition.reason.trim().length >= 20, 'ARTIFACT_DISPOSITION', `Disposition lacks a substantive reason: ${disposition.artifact}`);
      requireAudit(!dispositions.has(disposition.artifact), 'ARTIFACT_DISPOSITION', `Duplicate disposition: ${disposition.artifact}`);
      if (disposition.classification === 'SUPERSEDED') {
        requireAudit(typeof disposition.replacement === 'string' && indexed.has(disposition.replacement), 'ARTIFACT_DISPOSITION', `Superseded artifact lacks a hash-bound replacement: ${disposition.artifact}`);
      }
      dispositions.set(disposition.artifact, disposition);
    }
    for (const artifactPath of indexed.keys()) {
      if (mappedArtifacts.has(artifactPath)) continue;
      requireAudit(audit.status !== 'ACHIEVED', 'UNMAPPED_ARTIFACT_ACHIEVED', `ACHIEVED audit contains an unmapped artifact: ${artifactPath}`);
      const disposition = dispositions.get(artifactPath);
      requireAudit(disposition, 'UNMAPPED_ARTIFACT', `Indexed artifact is neither checklist-mapped nor dispositioned: ${artifactPath}`);
    }
    if (audit.status === 'ACHIEVED') {
      const evidenceIdentities = new Set();
      const evidenceHashes = new Set();
      const nonQualifyingEvidenceClass = /SYNTHETIC|CONTROLLED|FIXTURE|ENGINEERING_ONLY|NOT_EXECUTED|NOT_READY|PUBLISHED|SOURCE_INTEGRITY|ASSESSMENT|HISTORICAL|FAIL|INTERRUPTED|PARTIAL|PROSPECTIVE|POWER_ONLY|NO_HUMAN|SHADOW|READINESS/;
      for (const [id, phrases] of criterionRequirements) {
        const criterion = audit.successCriteria.find((entry) => entry.id === id);
        const checklistEntry = audit.promptToArtifactChecklist.find((entry) => phrases.every((phrase) => entry.requirement.toLowerCase().includes(phrase)));
        requireAudit(Array.isArray(criterion.verifiedEvidence) && criterion.verifiedEvidence.length > 0, 'ACHIEVED_EVIDENCE', `ACHIEVED criterion lacks verified evidence: ${id}`);
        for (const evidence of criterion.verifiedEvidence) {
          requireAudit(evidence && typeof evidence.artifact === 'string' && indexed.has(evidence.artifact), 'ACHIEVED_EVIDENCE', `ACHIEVED evidence is not hash-bound: ${id}`);
          const record = indexed.get(evidence.artifact);
          requireAudit(!nonQualifyingEvidenceClass.test(record.entry.evidenceClass), 'NON_QUALIFYING_EVIDENCE', `ACHIEVED evidence class is not qualifying: ${evidence.artifact}`);
          requireAudit(checklistEntry.artifacts.includes(evidence.artifact), 'ACHIEVED_EVIDENCE', `ACHIEVED evidence is not mapped to its criterion checklist: ${evidence.artifact}`);
          requireAudit(typeof evidence.verification === 'string' && evidence.verification.trim().length >= 40, 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks a substantive verification record: ${evidence.artifact}`);
          requireAudit(typeof evidence.verifier === 'string' && indexed.has(evidence.verifier), 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks a hash-bound verifier: ${evidence.artifact}`);
          requireAudit(checklistEntry.artifacts.includes(evidence.verifier), 'ACHIEVED_EVIDENCE', `ACHIEVED verifier is not mapped to its criterion checklist: ${evidence.verifier}`);
          requireAudit(/\.(?:mjs|cjs|js)$/.test(evidence.verifier), 'ACHIEVED_EVIDENCE', `ACHIEVED verifier is not executable source: ${evidence.verifier}`);
          requireAudit(evidence.verifierSha256 === indexed.get(evidence.verifier).sha256, 'ACHIEVED_EVIDENCE', `ACHIEVED verifier hash mismatch: ${evidence.verifier}`);
          requireAudit(!evidenceIdentities.has(record.identity) && !evidenceHashes.has(record.sha256), 'ACHIEVED_EVIDENCE_REUSE', `ACHIEVED criteria reuse one artifact identity or content: ${evidence.artifact}`);
          evidenceIdentities.add(record.identity);
          evidenceHashes.add(record.sha256);
          let document;
          try {
            document = JSON.parse(record.bytes.toString('utf8'));
          } catch {
            throw new ObjectiveAuditError('ACHIEVED_EVIDENCE', `ACHIEVED evidence is not structured JSON: ${evidence.artifact}`);
          }
          requireAudit(document.status === 'PASS' && document.criterion === id, 'ACHIEVED_EVIDENCE', `ACHIEVED evidence does not report a criterion-specific PASS: ${evidence.artifact}`);
          requireAudit(document.observed && typeof document.observed === 'object' && !Array.isArray(document.observed) && Object.keys(document.observed).length > 0, 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks observed metrics: ${evidence.artifact}`);
          requireAudit(Array.isArray(document.rawEvidence) && document.rawEvidence.length > 0, 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks raw evidence: ${evidence.artifact}`);
          for (const raw of document.rawEvidence) {
            requireAudit(typeof raw === 'string' && indexed.has(raw), 'ACHIEVED_EVIDENCE', `ACHIEVED raw evidence is not hash-bound: ${raw}`);
          }
          requireAudit(document.inputHashes && typeof document.inputHashes === 'object', 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks input hashes: ${evidence.artifact}`);
          for (const raw of document.rawEvidence) requireAudit(document.inputHashes[raw] === indexed.get(raw).sha256, 'ACHIEVED_EVIDENCE', `ACHIEVED raw-evidence hash mismatch: ${raw}`);
          requireAudit(document.provenance?.executed === true && document.provenance?.independent === true && document.provenance?.immutableInputs === true, 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks positive execution provenance: ${evidence.artifact}`);
          requireAudit(typeof document.provenance.command === 'string' && document.provenance.command.trim().length > 0, 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks an execution command: ${evidence.artifact}`);
          requireAudit(Number.isFinite(Date.parse(document.provenance.executedAt)), 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks an execution timestamp: ${evidence.artifact}`);
          requireAudit(document.provenance.toolchain && typeof document.provenance.toolchain === 'object', 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks toolchain provenance: ${evidence.artifact}`);
          requireAudit(Array.isArray(document.metricRecomputations) && document.metricRecomputations.length > 0, 'ACHIEVED_EVIDENCE', `ACHIEVED evidence lacks independent metric recomputations: ${evidence.artifact}`);
          for (const recomputation of document.metricRecomputations) {
            requireAudit(recomputation && typeof recomputation.metric === 'string' && Number.isFinite(recomputation.value), 'ACHIEVED_EVIDENCE', `ACHIEVED metric recomputation is invalid: ${evidence.artifact}`);
            requireAudit(typeof recomputation.method === 'string' && recomputation.method.trim().length >= 20, 'ACHIEVED_EVIDENCE', `ACHIEVED metric recomputation lacks a method: ${evidence.artifact}`);
            requireAudit(Array.isArray(recomputation.rawEvidence) && recomputation.rawEvidence.length > 0 && recomputation.rawEvidence.every((raw) => indexed.has(raw)), 'ACHIEVED_EVIDENCE', `ACHIEVED metric recomputation lacks hash-bound raw evidence: ${evidence.artifact}`);
            requireAudit(typeof recomputation.verifier === 'string' && indexed.has(recomputation.verifier) && recomputation.verifierSha256 === indexed.get(recomputation.verifier).sha256, 'ACHIEVED_EVIDENCE', `ACHIEVED metric recomputation lacks a hash-bound verifier: ${evidence.artifact}`);
          }
        }
      }
      const attestation = audit.releaseAttestation;
      requireAudit(attestation && /^[a-f0-9]{40}$/.test(attestation.commit) && attestation.clean === true && attestation.trackedEvidence === true && attestation.cleanCloneRebuild === true, 'CLEAN_CLONE_REQUIRED', 'ACHIEVED requires a named clean commit with tracked evidence and a clean-clone rebuild');
      requireAudit(typeof attestation.cleanCloneRebuildArtifact === 'string' && indexed.has(attestation.cleanCloneRebuildArtifact), 'CLEAN_CLONE_REQUIRED', 'ACHIEVED clean-clone rebuild evidence is not hash-bound');
      const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 30000 });
      const top = git('rev-parse', '--show-toplevel');
      requireAudit(top.status === 0 && fs.realpathSync(top.stdout.trim()) === realRoot, 'CLEAN_CLONE_REQUIRED', 'ACHIEVED audit root is not the Git worktree root');
      const head = git('rev-parse', 'HEAD');
      requireAudit(head.status === 0 && head.stdout.trim() === attestation.commit, 'CLEAN_CLONE_REQUIRED', 'ACHIEVED commit does not match HEAD');
      const status = git('status', '--porcelain');
      requireAudit(status.status === 0 && status.stdout.trim() === '', 'CLEAN_CLONE_REQUIRED', 'ACHIEVED requires a clean Git worktree');
      for (const artifactPath of indexed.keys()) {
        const tracked = git('ls-files', '--error-unmatch', '--', artifactPath);
        requireAudit(tracked.status === 0, 'CLEAN_CLONE_REQUIRED', `ACHIEVED evidence is not tracked by Git: ${artifactPath}`);
      }
      const rebuildRecord = indexed.get(attestation.cleanCloneRebuildArtifact);
      let rebuild;
      try {
        rebuild = JSON.parse(rebuildRecord.bytes.toString('utf8'));
      } catch {
        throw new ObjectiveAuditError('CLEAN_CLONE_REQUIRED', 'ACHIEVED clean-clone rebuild evidence is not structured JSON');
      }
      requireAudit(rebuild.status === 'PASS' && rebuild.commit === attestation.commit && rebuild.cleanClone === true, 'CLEAN_CLONE_REQUIRED', 'ACHIEVED clean-clone rebuild did not pass for the named commit');
      requireAudit(rebuild.verifierCount > 0 && rebuild.passCount === rebuild.verifierCount && rebuild.failCount === 0 && rebuild.timeoutCount === 0 && rebuild.skippedCount === 0, 'CLEAN_CLONE_REQUIRED', 'ACHIEVED clean-clone rebuild verifier totals are incomplete');
      requireAudit(/^[a-f0-9]{64}$/.test(rebuild.workspaceTreeSha256) && /^[a-f0-9]{64}$/.test(rebuild.distTreeSha256), 'CLEAN_CLONE_REQUIRED', 'ACHIEVED clean-clone rebuild lacks tree hashes');
    }
  });
  return checks;
}

function syntheticAudit(root) {
  const checklist = [...criterionRequirements.keys()].map((id) => ({
    requirement: criterionRequirements.get(id).join(', '),
    artifacts: ['artifact.txt'],
    status: 'NOT_MET',
    gap: 'Synthetic adversarial fixture only.',
  }));
  return {
    schemaVersion: '1.0.0-proactive-intelligence-completion-audit',
    auditedAt: '2026-11-30T00:00:00Z',
    objective: '世界上最好的主动智能',
    status: 'NOT_ACHIEVED',
    worldBestEstablished: false,
    successCriteria: [...criterionRequirements.keys()].map((id) => ({ id, requirement: criterionRequirements.get(id).join(', '), status: 'PARTIAL', evidence: ['synthetic'], missing: ['synthetic'] })),
    promptToArtifactChecklist: checklist,
    artifactIndex: [{ path: 'artifact.txt', sha256: crypto.createHash('sha256').update('fixture\n').digest('hex'), evidenceClass: 'SYNTHETIC_ADVERSARIAL_FIXTURE' }],
    completionDecision: { achieved: false, reason: 'synthetic', nextConcreteActions: ['synthetic'] },
  };
}

function expectCode(run, code) {
  assert.throws(run, (error) => error instanceof ObjectiveAuditError && error.code === code);
}

function expectAssertion(run) {
  assert.throws(run, (error) => error?.name === 'AssertionError');
}

export function runObjectiveAuditSelfTests() {
  const checks = [];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-objective-audit-'));
  const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-objective-audit-outside-'));
  const auditPath = path.join(root, 'audit.json');
  try {
    fs.writeFileSync(path.join(root, 'artifact.txt'), 'fixture\n');
    const writeAudit = (audit) => fs.writeFileSync(auditPath, `${JSON.stringify(audit, null, 2)}\n`);
    const valid = syntheticAudit(root);
    writeAudit(valid);
    assert.equal(verifyObjectiveAudit(auditPath, root).length, 7);
    checks.push('valid synthetic audit passes');

    fs.writeFileSync(path.join(root, 'artifact.txt'), 'tampered\n');
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'HASH_MISMATCH');
    checks.push('artifact tampering is rejected');
    fs.writeFileSync(path.join(root, 'artifact.txt'), 'fixture\n');

    fs.writeFileSync(path.join(root, 'empty.log'), '');
    const emptyPass = structuredClone(valid);
    emptyPass.artifactIndex.push({
      path: 'empty.log',
      sha256: crypto.createHash('sha256').update('').digest('hex'),
      evidenceClass: 'TYPECHECK_PASS_EMPTY_LOG',
    });
    writeAudit(emptyPass);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'EMPTY_LOG_EVIDENCE_CLASS');
    checks.push('empty artifact labeled PASS is rejected');

    const unsafe = structuredClone(valid);
    unsafe.artifactIndex[0].path = '../outside.txt';
    writeAudit(unsafe);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'UNSAFE_PATH');
    checks.push('path escape is rejected');

    fs.writeFileSync(path.join(outsideRoot, 'artifact.txt'), 'fixture\n');
    fs.symlinkSync(outsideRoot, path.join(root, 'linked'), 'junction');
    const linked = structuredClone(valid);
    linked.artifactIndex[0].path = 'linked/artifact.txt';
    writeAudit(linked);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'UNSAFE_PATH');
    checks.push('symlinked parent escape is rejected');

    const nonCanonical = structuredClone(valid);
    nonCanonical.artifactIndex[0].path = '.\\artifact.txt';
    writeAudit(nonCanonical);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'UNSAFE_PATH');
    checks.push('noncanonical artifact path is rejected');

    const duplicate = structuredClone(valid);
    duplicate.artifactIndex.push(structuredClone(duplicate.artifactIndex[0]));
    writeAudit(duplicate);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'DUPLICATE_ARTIFACT');
    checks.push('duplicate artifact identity is rejected');

    const inconsistent = structuredClone(valid);
    inconsistent.status = 'ACHIEVED';
    inconsistent.worldBestEstablished = true;
    inconsistent.completionDecision.achieved = true;
    writeAudit(inconsistent);
    expectAssertion(() => verifyObjectiveAudit(auditPath, root));
    checks.push('unsupported completion claim is rejected by the evidence gate');

    const contradictory = structuredClone(valid);
    for (const criterion of contradictory.successCriteria) {
      criterion.status = 'VERIFIED';
      criterion.missing = [];
    }
    for (const entry of contradictory.promptToArtifactChecklist) entry.status = 'MET';
    writeAudit(contradictory);
    expectAssertion(() => verifyObjectiveAudit(auditPath, root));
    checks.push('NOT_ACHIEVED with all evidence satisfied is rejected');

    const achieved = structuredClone(contradictory);
    achieved.status = 'ACHIEVED';
    achieved.worldBestEstablished = true;
    achieved.completionDecision.achieved = true;
    achieved.artifactIndex = [];
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    for (const [id, phrases] of criterionRequirements) {
      const artifact = `${id}.json`;
      const raw = `${id}-raw.json`;
      const verifier = `scripts/verify-${id}.mjs`;
      const rawBytes = Buffer.from('{"syntheticRawObservation":true}\n');
      const verifierBytes = Buffer.from('// synthetic verifier fixture\n');
      fs.writeFileSync(path.join(root, raw), rawBytes);
      fs.writeFileSync(path.join(root, verifier), verifierBytes);
      const rawHash = crypto.createHash('sha256').update(rawBytes).digest('hex');
      const verifierHash = crypto.createHash('sha256').update(verifierBytes).digest('hex');
      const document = {
        status: 'PASS',
        criterion: id,
        observed: { metric: 1 },
        rawEvidence: [raw],
        inputHashes: { [raw]: rawHash },
        provenance: {
          executed: true,
          independent: true,
          immutableInputs: true,
          command: `node ${verifier}`,
          executedAt: '2026-11-30T00:00:00.000Z',
          toolchain: { node: 'synthetic-fixture' },
        },
        metricRecomputations: [{ metric: 'metric', value: 1, method: 'Synthetic independent recomputation method for schema testing.', rawEvidence: [raw], verifier, verifierSha256: verifierHash }],
      };
      const evidenceBytes = Buffer.from(`${JSON.stringify(document, null, 2)}\n`);
      fs.writeFileSync(path.join(root, artifact), evidenceBytes);
      achieved.artifactIndex.push(
        { path: raw, sha256: rawHash, evidenceClass: 'INDEPENDENT_RAW_OBSERVATION' },
        { path: verifier, sha256: verifierHash, evidenceClass: 'INDEPENDENT_VERIFIER_SOURCE' },
        { path: artifact, sha256: crypto.createHash('sha256').update(evidenceBytes).digest('hex'), evidenceClass: 'INDEPENDENT_OBSERVED_CRITERION_EVIDENCE' },
      );
      achieved.successCriteria.find((entry) => entry.id === id).verifiedEvidence = [{ artifact, verification: `Independent verification record for ${id} with observed outcomes and immutable provenance.`, verifier, verifierSha256: verifierHash }];
      achieved.promptToArtifactChecklist.find((entry) => phrases.every((phrase) => entry.requirement.toLowerCase().includes(phrase))).artifacts = [raw, verifier, artifact];
    }
    writeAudit(achieved);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'CLEAN_CLONE_REQUIRED');
    checks.push('structured ACHIEVED evidence reaches the mandatory clean-clone gate');

    const genericText = structuredClone(achieved);
    const genericArtifact = 'generic-evidence.txt';
    const genericBytes = Buffer.from('generic verification sentence\n');
    fs.writeFileSync(path.join(root, genericArtifact), genericBytes);
    genericText.artifactIndex.push({ path: genericArtifact, sha256: crypto.createHash('sha256').update(genericBytes).digest('hex'), evidenceClass: 'INDEPENDENT_OBSERVED_CRITERION_EVIDENCE' });
    genericText.successCriteria[0].verifiedEvidence[0].artifact = genericArtifact;
    genericText.promptToArtifactChecklist[0].artifacts.push(genericArtifact);
    writeAudit(genericText);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'ACHIEVED_EVIDENCE');
    checks.push('ACHIEVED rejects generic text without structured observed metrics');

    const syntheticLabel = structuredClone(achieved);
    syntheticLabel.artifactIndex.find((entry) => entry.path === syntheticLabel.successCriteria[0].verifiedEvidence[0].artifact).evidenceClass = 'SYNTHETIC_VERIFIED_EVIDENCE';
    writeAudit(syntheticLabel);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'NON_QUALIFYING_EVIDENCE');
    checks.push('ACHIEVED rejects synthetic evidence labels');

    const claimDisciplineCriterion = structuredClone(achieved);
    claimDisciplineCriterion.promptToArtifactChecklist[0].status = 'MET_FOR_CLAIM_DISCIPLINE_ONLY';
    writeAudit(claimDisciplineCriterion);
    expectAssertion(() => verifyObjectiveAudit(auditPath, root));
    checks.push('claim-discipline status cannot satisfy an objective criterion');

    const unmappedAchievement = structuredClone(achieved);
    const unmappedBytes = Buffer.from('unmapped\n');
    fs.writeFileSync(path.join(root, 'unmapped-achievement.txt'), unmappedBytes);
    unmappedAchievement.artifactIndex.push({ path: 'unmapped-achievement.txt', sha256: crypto.createHash('sha256').update(unmappedBytes).digest('hex'), evidenceClass: 'INDEPENDENT_OBSERVATION' });
    writeAudit(unmappedAchievement);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'UNMAPPED_ARTIFACT_ACHIEVED');
    checks.push('ACHIEVED forbids unmapped indexed artifacts');

    const reusedAchievementEvidence = structuredClone(achieved);
    reusedAchievementEvidence.successCriteria[1].verifiedEvidence[0].artifact = reusedAchievementEvidence.successCriteria[0].verifiedEvidence[0].artifact;
    writeAudit(reusedAchievementEvidence);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'ACHIEVED_EVIDENCE');
    checks.push('ACHIEVED criteria cannot reuse one artifact without criterion-specific evidence');

    const incomplete = structuredClone(valid);
    incomplete.successCriteria.pop();
    writeAudit(incomplete);
    expectAssertion(() => verifyObjectiveAudit(auditPath, root));
    checks.push('missing objective criterion is rejected');

    const unmapped = structuredClone(valid);
    unmapped.promptToArtifactChecklist.pop();
    writeAudit(unmapped);
    expectAssertion(() => verifyObjectiveAudit(auditPath, root));
    checks.push('missing prompt-to-artifact mapping is rejected');

    const partialMapping = structuredClone(valid);
    partialMapping.promptToArtifactChecklist[0].requirement = criterionRequirements.get('natural-longitudinal-open-world')[0];
    writeAudit(partialMapping);
    expectAssertion(() => verifyObjectiveAudit(auditPath, root));
    checks.push('dropped explicit subrequirement mapping is rejected');

    const missing = structuredClone(valid);
    missing.artifactIndex[0].path = 'missing.txt';
    writeAudit(missing);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'ARTIFACT_MISSING');
    checks.push('missing artifact is rejected');

    const invalidHash = structuredClone(valid);
    invalidHash.artifactIndex[0].sha256 = 'not-a-hash';
    writeAudit(invalidHash);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'INVALID_HASH');
    checks.push('malformed artifact hash is rejected');

    const unindexed = structuredClone(valid);
    unindexed.promptToArtifactChecklist[0].artifacts.push('unindexed.txt');
    fs.writeFileSync(path.join(root, 'unindexed.txt'), 'present\n');
    writeAudit(unindexed);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'CHECKLIST_ARTIFACT_UNINDEXED');
    checks.push('unindexed checklist evidence is rejected');

    fs.mkdirSync(path.join(root, 'nested'));
    fs.writeFileSync(path.join(root, 'nested', 'assessment.json'), '{}\n');
    const glob = structuredClone(valid);
    glob.promptToArtifactChecklist[0].artifacts = ['nested/*.json'];
    writeAudit(glob);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'CHECKLIST_ARTIFACT_UNINDEXED');
    checks.push('unindexed glob evidence is rejected');

    fs.mkdirSync(path.join(root, 'benchmarks/proactive'), { recursive: true });
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    for (const artifact of ['benchmarks/proactive/forecast-power-calibration-verification.json', 'package.json']) {
      fs.writeFileSync(path.join(root, artifact), '{}\n');
      const omitted = structuredClone(valid);
      omitted.artifactIndex.push({ path: artifact, sha256: crypto.createHash('sha256').update('{}\n').digest('hex'), evidenceClass: 'SYNTHETIC_ADVERSARIAL_FIXTURE' });
      writeAudit(omitted);
      expectAssertion(() => verifyObjectiveAudit(auditPath, root));
    }
    checks.push('controlled superiority and package evidence cannot be omitted from checklists');

    const dispositionBytes = Buffer.from('non-evidence\n');
    fs.writeFileSync(path.join(root, 'disposition.txt'), dispositionBytes);
    const dispositionHash = crypto.createHash('sha256').update(dispositionBytes).digest('hex');
    const unmappedIndexed = structuredClone(valid);
    unmappedIndexed.artifactIndex.push({ path: 'disposition.txt', sha256: dispositionHash, evidenceClass: 'NON_EVIDENCE' });
    writeAudit(unmappedIndexed);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'UNMAPPED_ARTIFACT');
    checks.push('unmapped indexed artifacts are rejected');

    unmappedIndexed.artifactDispositions = [{ artifact: 'disposition.txt', classification: 'NON_EVIDENCE', reason: 'Synthetic adversarial fixture that is not objective evidence.' }];
    writeAudit(unmappedIndexed);
    assert.equal(verifyObjectiveAudit(auditPath, root).length, 7);
    checks.push('explicit non-evidence dispositions are accepted outside ACHIEVED');

    fs.linkSync(path.join(root, 'artifact.txt'), path.join(root, 'hardlink.txt'));
    const hardlinkAlias = structuredClone(valid);
    hardlinkAlias.artifactIndex.push({ path: 'hardlink.txt', sha256: crypto.createHash('sha256').update('fixture\n').digest('hex'), evidenceClass: 'SYNTHETIC_ADVERSARIAL_FIXTURE' });
    writeAudit(hardlinkAlias);
    expectCode(() => verifyObjectiveAudit(auditPath, root), 'DUPLICATE_ARTIFACT_IDENTITY');
    checks.push('hardlink aliases are rejected as duplicate file identities');
    return checks;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outsideRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const selfTests = runObjectiveAuditSelfTests();
  const checks = verifyObjectiveAudit();
  console.log(JSON.stringify({ status: 'PASS', checks: checks.length + selfTests.length, artifactCount: JSON.parse(fs.readFileSync(path.join(repoRoot, auditRelativePath), 'utf8')).artifactIndex.length, selfTests, checks }, null, 2));
}
