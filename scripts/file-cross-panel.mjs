// Scorer-only mechanism tests. Fix all panels before scoring any policy.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateEvidencePanel,panel,confirmation} from './file-evidence-investment-panel.mjs';
import {streamPanel} from './file-evidence-stream-panel.mjs';
import {reliabilityPanels} from './file-evidence-reliability-panel.mjs';
import {jointPanels} from './file-joint-panel.mjs';

const base=new URL('../benchmarks/proactive/evidence-upgrade/cross-role-v1/',import.meta.url);
const path=new URL('panels.json',base);
export function disjointPanels(version,{additional=[],primary,roles,sampling}){
  const seen=new Set();
  function admit(rows){
    // Mirrors share tapes within a panel. Only update seen on full admission.
    const tapes=new Set(rows.flatMap(r=>[r.trainA,r.trainB,r.evalA,r.evalB]));
    for(const tape of tapes)if(seen.has(tape))return false;
    for(const tape of tapes)seen.add(tape);
    return true;
  }
  const earlier=[panel(),confirmation(),streamPanel(),...reliabilityPanels(),...jointPanels().panels];
  assert.equal(earlier.length,13);
  for(const rows of [...earlier,...additional])assert.ok(admit(rows),'complete tape reused between earlier panels');
  const prefixes=[],retries=[],batches=[];
  for(let test=1;test<=8;test++){
    const initial=version+'/test-'+test;
    for(let retry=0;;retry++){
      const prefix=retry?initial+'/retry-'+retry:initial;
      const batch=generateEvidencePanel(prefix);
      if(!admit(batch.rows))continue;
      prefixes.push(prefix);
      retries.push(retry);
      batches.push(batch);
      break;
    }
  }
  const {generator,design,templates}=batches[0];
  return {version,generator,design,templates,prefixes,retries,
    protocol:{
      primary,
      acquisition:'cross minus free',transfer:'cross minus local',online:'cross minus source',
      freeTransfer:'free minus localFree',freeOnline:'free minus sourceFree',
      policies:['cross','free','source','sourceFree','local','localFree','baseline'],
      roles,sampling,
      unit:'Eight panels of four mechanism pairs. Mirrors are dependent. Report each panel and all mechanisms.',
      verification:'Run the first panel on disk and compare all its decisions to independent sequential simulation. Simulate all eight panels and count the first panel only once in the pooled result.',
      thresholds:'Require strictly positive primary, acquisition, transfer and online contrasts both on the first panel run on disk and across all eight pooled panels. No automatic promotion.'
    },panels:batches.map(b=>b.rows)};
}

function generate(){
  return disjointPanels('file-cross-role.v1',{
    primary:'cross minus baseline, evaluation work credits with equal ordinary training',
    roles:'cross and free use cross-role evidence with joint action planning. source and sourceFree freeze the cross-role training posterior. local and localFree limit each role to its own evidence. The first policy in each pair allows paid reads and the second forbids them. baseline uses the previous fixed training posterior evidence-joint-action-source.v1 without paid reads.',
    sampling:'Reject complete tape collisions against all thirteen earlier panels and preceding accepted panels. Try the base prefix first, then /retry-1, /retry-2 and so on in ascending order until the first disjoint panel.'
  });
}

export function crossPanels(){
  const expected=generate(),raw=readFileSync(path);
  assert.ok(raw.equals(Buffer.from(JSON.stringify(expected,null,2)+'\n')),'frozen cross-role panels changed');
  return {...expected,sha256:createHash('sha256').update(raw).digest('hex')};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--freeze'){
    mkdirSync(base,{recursive:true});
    writeFileSync(path,JSON.stringify(generate(),null,2)+'\n',{flag:'wx'});
  }
  const {sha256,panels,retries}=crossPanels();
  console.log(JSON.stringify({sha256,panels:panels.length,rows:panels.flat().length,retries}));
}
