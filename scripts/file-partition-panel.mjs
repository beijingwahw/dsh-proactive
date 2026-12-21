// Disjoint synthetic confirmation. The policy has no access to the generator or mechanism names.
import {contingentPanels} from './file-contingent-panel.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crossPanels,disjointPanels} from './file-cross-panel.mjs';
import {marginalPanels} from './file-marginal-panel.mjs';
import {filterPanels} from './file-filter-panel.mjs';

const base=new URL('../benchmarks/proactive/evidence-upgrade/partition-confirmation-v1/',import.meta.url);
const path=new URL('panels.json',base);
function generate(){
  const cross=crossPanels(),marginal=marginalPanels(),filter=filterPanels();
  const contingent=contingentPanels();
  assert.equal(contingent.sha256,'7effbd56c140003a18f30a7d2ef62001d189e7b876585dff1ccb9bb1fbad4e44');
  const additional=[...cross.panels,...marginal.panels,...filter.panels,...contingent.panels];
  assert.equal(additional.length,32);
  const tasks=disjointPanels('file-partition-confirmation.v1',{
    additional,
    primary:'partition minus baseline, net evaluation credits',
    roles:'All policies lock the action draw before any optional peer inspection. partition uses a signed partition posterior with hazard mixture (0,1/16,1/4). stable and fixed use only 0 and 1/16. baseline uses the previous contingent posterior. frozen and prior freeze partition and baseline at the end of ordinary training between episodes but condition within each episode. free, baselineFree, priorFree disable inspections in partition, baseline, prior respectively.',
    sampling:'Exclude all complete tapes in the 45 preceding panels and earlier accepted panels. Try prefixes in ascending retry order starting at zero.'
  });
  const {primary,roles,sampling,unit,verification}=tasks.protocol;
  return {...tasks,protocol:{
    primary,transfer:'partition minus prior',acquisition:'partition minus free',online:'partition minus frozen',
    adaptive:'partition minus fixed',drift:'partition minus stable',passive:'free minus baselineFree',
    previousAcquisition:'baseline minus baselineFree',previousOnline:'baseline minus prior',
    previousFrozenAcquisition:'prior minus priorFree',
    policies:['partition','free','frozen','stable','fixed','baseline','prior','baselineFree','priorFree'],
    roles,sampling,unit,verification,
    thresholds:'Require strictly positive primary, transfer, acquisition, online, adaptive and drift both on the first disk panel and pooled. Report each mechanism even on failure. No automatic promotion.'
  }};
}

export function partitionPanels(){
  const expected=generate(),raw=readFileSync(path);
  assert.ok(raw.equals(Buffer.from(JSON.stringify(expected,null,2)+'\n')),'frozen partition panels changed');
  return {...expected,sha256:createHash('sha256').update(raw).digest('hex')};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--freeze'){
    mkdirSync(base,{recursive:true});
    writeFileSync(path,JSON.stringify(generate(),null,2)+'\n',{flag:'wx'});
  }
  const {sha256,panels,retries}=partitionPanels();
  console.log(JSON.stringify({sha256,panels:panels.length,rows:panels.flat().length,retries}));
}
