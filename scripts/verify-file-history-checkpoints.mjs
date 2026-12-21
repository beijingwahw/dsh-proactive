import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FileChangeDomain } from '../dist/index.mjs';
import { auditFileFiniteControlState } from '../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs';

const noDraw = () => { throw Error('recovery requested new random evidence'); };
const totals = [];
for (const folder of process.argv.slice(2)) {
  const root = path.resolve(folder), p = JSON.parse(fs.readFileSync(path.join(root, 'protocol.json')));
  let recovered = 0, pairs = 0;
  for (const c of p.cases) {
    const dir = path.join(root, c.id), file = path.join(dir, 'state.json');
    const bytes = fs.readFileSync(file), prior = JSON.parse(bytes), cfg = prior.config;
    const domain = new FileChangeDomain({ ...cfg, root: dir, now: () => prior.records.at(-1).observation.at,
      actionEntropy: { ...cfg.actionEntropy, draw: noDraw },
      ...(cfg.finiteFeedbackEntropy ? { finiteFeedbackEntropy: { ...cfg.finiteFeedbackEntropy, draw: noDraw } } : {}) });
    const restored = domain.snapshot();
    assert.deepEqual(restored, prior);
    assert.deepEqual(fs.readFileSync(file), bytes);
    pairs += auditFileFiniteControlState(restored).pairs; recovered++;
  }
  totals.push({ world: p.config.finiteEvidence.world.version, recovered, pairs });
}
console.log(JSON.stringify({ node: process.version, totals }));
