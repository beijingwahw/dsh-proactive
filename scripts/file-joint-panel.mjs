// Lock an expansion before scoring. Driver sees only the current task's
// public timing and role names. Never pass these seeds or labels to a model.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateEvidencePanel,panel,confirmation} from './file-evidence-investment-panel.mjs';
import {streamPanel} from './file-evidence-stream-panel.mjs';
import {reliabilityPanels} from './file-evidence-reliability-panel.mjs';

const base=new URL('../benchmarks/proactive/evidence-upgrade/joint-action-v1/',import.meta.url);
const path=new URL('panels.json',base);
function generate(){
  const version='file-joint-action.v1';
  const seen=new Set();
  function disjoint(rows){
    const group=new Set(rows.flatMap(r=>[r.trainA,r.trainB,r.evalA,r.evalB]));
    for(const bits of group)assert.ok(!seen.has(bits),'cross-panel collision');
    for(const bits of group)seen.add(bits);
  }
  for(const rows of [panel(),confirmation(),streamPanel(),...reliabilityPanels()])disjoint(rows);
  const prefixes=Array.from({length:8},(_,i)=>version+'/test-'+(i+1));
  const batches=prefixes.map(generateEvidencePanel);
  for(const batch of batches)disjoint(batch.rows);
  const {design,templates,generator}=batches[0];
  return {version,generator,design,templates,prefixes,
    protocol:{
      primary:'combined minus oldPassive, evaluation work-credit; ordinary training held equal',
      acquisition:'combined minus free',online:'combined minus source',
      planning:'combined minus learn',freePlanning:'free minus passive',
      staticSource:'free minus sourceFree',comparison:'learn minus passive',
      unit:'Eight panels, four mechanism pairs each. Mirror orientations are dependent. Report each panel and all mechanisms.',
      roles:'combined/free optimize the action and optional read jointly with/without paid reads. source/sourceFree fix the training posterior. learn/passive use immediate rankings with/without paid reads. oldPassive uses the previous signed-pair stream without reads.',
      verification:'Use full disk-backed runs on panel one. Cross-check every recorded action against independent sequential simulation. Simulate all eight panels without external effects.',
      thresholds:'Positive primary, acquisition, online and planning on both the disk panel and pooled suite required to support a joint improvement. No automatic promotion.'
    },panels:batches.map(b=>b.rows)};
}
export function jointPanels(){
  const expected=generate(),raw=readFileSync(path);
  assert.deepEqual(JSON.parse(raw),expected);
  return {...expected,sha256:createHash('sha256').update(raw).digest('hex')};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--freeze'){
    mkdirSync(base,{recursive:true});
    writeFileSync(path,JSON.stringify(generate(),null,2)+'\n',{flag:'wx'});
  }
  const {sha256,panels}=jointPanels();
  console.log(JSON.stringify({sha256,panels:panels.length,rows:panels.flat().length}));
}
