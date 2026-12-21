import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { verifyObjectiveAudit } from '../../verify-objective-completion-audit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here,'../../../..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'dsh-replay-controls-'));
const bench = 'benchmarks/proactive';
const correction = bench+'/evidence-upgrade/sign-test-correction';
const load = f => JSON.parse(fs.readFileSync(f));
const digest = b => createHash('sha256').update(b).digest('hex');
const checks = {};

function copy(file) {
  fs.mkdirSync(path.dirname(path.join(temp,file)),{recursive:true});
  fs.copyFileSync(path.join(repo,file),path.join(temp,file));
}
function restore(file, bytes, expected) {
  assert.equal(digest(bytes),expected,file);
  fs.writeFileSync(path.join(temp,file),bytes);
}
function run(script,...args) {
  return execFileSync(process.execPath,[script,...args],{cwd:temp,windowsHide:true,encoding:'utf8',timeout:240000});
}
const verify = name => run('scripts/verify-'+name+'.mjs');
function compareReport(file, omitted) {
  const original = load(path.join(repo,file)), fresh = load(path.join(temp,file));
  for (const field of omitted) { delete original[field]; delete fresh[field]; }
  assert.deepEqual(fresh,original,file);
}
try {
  const scripts = ['forecast-power-calibration','forecast-power-calibration-replication','mutable-filesystem',
    'trust-aware-arbitration','counterfactual-intervention-value-e4','long-horizon'];
  for (const script of scripts) copy('scripts/verify-'+script+'.mjs');
  const sources = ['src/world-model.ts','src/scope-hazard.ts','src/runtime/scope-hazard-policy.ts','src/decision-engine.ts',
    'src/runtime/intervention-value-gate.ts','src/runtime/counterfactual-trust-arbitrator.ts','src/prospective-memory.ts',
    'src/runtime/prospective-memory-runtime.ts','src/runtime/prospective-observation.ts','src/index.ts','dist/index.mjs','package.json'];
  for (const file of sources) copy(file);
  for (const f of fs.readdirSync(path.join(repo,bench),{withFileTypes:true})) {
    if (f.isFile() && /\.(mjs|json|gz)$/.test(f.name)) copy(bench+'/'+f.name);
  }
  fs.cpSync(path.join(repo,bench,'superseded-temporal-defect-v1'),path.join(temp,bench,'superseded-temporal-defect-v1'),{recursive:true});
  fs.symlinkSync(path.join(repo,'node_modules'),path.join(temp,'node_modules'),process.platform==='win32'?'junction':'dir');
  const calibration = load(path.join(repo,bench,'forecast-power-calibration-report.json'));
  const trust = load(path.join(repo,bench,'trust-aware-arbitration-report.json'));
  const old = name => gunzipSync(fs.readFileSync(path.join(here,'replay',name+'.gz')));
  restore('src/world-model.ts',old('world-model.ts'),calibration.codeHashes['src/world-model.ts']);
  restore('dist/index.mjs',old('index.mjs'),trust.codeHashes['dist/index.mjs']);
  restore(bench+'/trust-aware-arbitration.mjs',old('trust-aware-arbitration.mjs'),trust.codeHashes[bench+'/trust-aware-arbitration.mjs']);
  restore('src/decision-engine.ts',fs.readFileSync(path.resolve(here,'../phase3-batch12/experiment-v1/source-snapshot/src/decision-engine.ts')),
    trust.codeHashes['src/decision-engine.ts']);
  for (const name of scripts.slice(0,4)) {
    const result = verify(name);
    checks['archived/'+name] = name === 'mutable-filesystem' ? result.trim() : JSON.parse(result).checks;
  }

  for (const file of [...sources,bench+'/trust-aware-arbitration.mjs']) copy(file);
  for (const suffix of ['','-replication','-adversarial']) {
    const name = 'counterfactual-intervention-value'+suffix;
    const file = correction+'/'+name+'-report.json';
    run(bench+'/counterfactual-intervention-value.mjs','--protocol',bench+'/'+name+'.protocol.json','--out',file);
    compareReport(file,['codeHashes','generatedAt']);
  }
  checks['fresh/counterfactual-intervention-value-e4'] = JSON.parse(verify('counterfactual-intervention-value-e4')).checks;
  const trustFile = bench+'/trust-aware-arbitration-report.json';
  fs.unlinkSync(path.join(temp,trustFile));
  run(bench+'/trust-aware-arbitration.mjs','--protocol',bench+'/trust-aware-arbitration.protocol.json','--out',trustFile);
  compareReport(trustFile,['codeHashes','generatedAt','protocolPath']);
  checks['fresh/trust-aware-arbitration'] = JSON.parse(verify('trust-aware-arbitration')).checks;
  const longFile = bench+'/long-horizon-report.json', trajectory = bench+'/long-horizon-trajectories.json.gz';
  for (const file of [longFile,trajectory]) fs.unlinkSync(path.join(temp,file));
  run(bench+'/long-horizon.mjs');
  checks['fresh/long-horizon'] = verify('long-horizon').trim();
  assert.deepEqual(gunzipSync(fs.readFileSync(path.join(temp,trajectory))),gunzipSync(fs.readFileSync(path.join(repo,trajectory))));
  const facts = base => {
    const {reportId,runtime,freeze,...outcomes} = load(path.join(base,longFile));
    const {codeHashes,...taskBinding} = freeze;
    return {taskBinding,outcomes};
  };
  assert.deepEqual(facts(temp),facts(repo));
  const objectiveRoot = path.join(temp,'historical-objective');
  const objectiveFile = bench+'/objective-completion-audit.json';
  const audit = load(path.join(repo,objectiveFile));
  const historical = JSON.parse(old('legacy-index-members.json'));
  historical['scripts/verify-long-horizon.mjs'] ??= old('verify-long-horizon.mjs').toString('base64');
  for (const entry of audit.artifactIndex) {
    const target = path.resolve(objectiveRoot,entry.path);
    const relative = path.relative(objectiveRoot,target);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    const data = Object.hasOwn(historical,entry.path) ? Buffer.from(historical[entry.path],'base64') : fs.readFileSync(path.join(repo,entry.path));
    assert.equal(digest(data),entry.sha256,entry.path);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,data,{flag:'wx'});
  }
  fs.copyFileSync(path.join(repo,objectiveFile),path.join(objectiveRoot,objectiveFile));
  checks['archived/objective-index-members'] = audit.artifactIndex.length;
  checks['archived/objective-audit'] = verifyObjectiveAudit(path.join(objectiveRoot,objectiveFile),objectiveRoot).length;
  console.log(JSON.stringify({checks, currentBuildSha256:digest(fs.readFileSync(path.join(repo,'dist/index.mjs')))},null,2));
} finally {
  fs.rmSync(temp,{recursive:true,force:true});
}
