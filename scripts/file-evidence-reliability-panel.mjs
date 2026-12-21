// Scorer only. Do not expose trial, row, seeds or unreleased labels to the agent.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateEvidencePanel,panel,confirmation} from './file-evidence-investment-panel.mjs';
import {streamPanel} from './file-evidence-stream-panel.mjs';

const root=new URL('../benchmarks/proactive/evidence-upgrade/',import.meta.url);
const directory=new URL('evidence-reliability-v1/',root);
const file=new URL('panel.json',directory);
const version='file-evidence-reliability.v1';
const prefixes=['trial-1','trial-2'].map(trial=>version+'/'+trial);
const prior=[
  ['evidence-investment-v1/panel.json',panel],
  ['evidence-investment-v1/confirmation.json',confirmation],
  ['evidence-stream-v1/panel.json',streamPanel],
];

function generate(){
  const batches=prefixes.map(generateEvidencePanel);
  const {generator,templates,design}=batches[0];
  const panels=batches.map(batch=>batch.rows);
  const seeds=batches.map(batch=>batch.seeds);
  const earlier=prior.map(([path,expected])=>{
    const archived=JSON.parse(readFileSync(new URL(path,root),'utf8'));
    assert.ok(JSON.stringify(archived.rows)===JSON.stringify(expected()),'earlier panel changed');
    return archived;
  });
  const allSeeds=[...earlier,...batches].flatMap(batch=>
    Object.values(batch.seeds).flatMap(pair=>[pair.train,pair.eval]));
  assert.equal(allSeeds.length,40);
  assert.equal(new Set(allSeeds).size,allSeeds.length);
  const seen=new Set();
  for(const batch of [...earlier,...batches]){
    // Mirror rows intentionally repeat whole tapes inside a single panel.
    const tapes=new Set(batch.rows.flatMap(({trainA,trainB,evalA,evalB})=>[trainA,trainB,evalA,evalB]));
    for(const tape of tapes){
      assert.ok(!seen.has(tape),'a complete sequence is shared by different panels');
      seen.add(tape);
    }
  }
  return {version,generator,design,templates,prefixes,seeds,
    protocol:'Both panels are frozen together before evaluation. Keep row IDs local to each panel. Compare policies within each row and report both panels separately.',
    panels};
}

export function reliabilityPanels(){return generate().panels;}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const artifact=generate();
  const expected=Buffer.from(JSON.stringify(artifact,null,2)+'\n');
  if(process.argv[2]==='--freeze'){
    mkdirSync(directory,{recursive:true});
    writeFileSync(file,expected,{flag:'wx'});
  }
  const bytes=readFileSync(file);
  assert.ok(expected.equals(bytes),'frozen reliability panels changed');
  const sha256=createHash('sha256').update(bytes).digest('hex');
  console.log(JSON.stringify({status:'PASS',version,templates:artifact.templates.length,
    rows:artifact.panels.map(rows=>rows.length),train:32,eval:36,previousPanels:prior.length,sharedSequences:0,sha256}));
}
