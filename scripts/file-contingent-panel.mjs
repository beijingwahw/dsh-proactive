// Scorer only. Freeze the action-dependent inspection study before evaluation.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crossPanels,disjointPanels} from './file-cross-panel.mjs';
import {marginalPanels} from './file-marginal-panel.mjs';
import {filterPanels} from './file-filter-panel.mjs';

const base=new URL('../benchmarks/proactive/evidence-upgrade/contingent-v1/',import.meta.url);
const path=new URL('panels.json',base);
function generate(){
  const cross=crossPanels(),marginal=marginalPanels(),filter=filterPanels();
  assert.equal(filter.sha256,'330ff17edf235d0a0ea448481e772fd21c5e97da1b43b00d89d8e6b7a656ed1f');
  const additional=[...cross.panels,...marginal.panels,...filter.panels];
  assert.equal(additional.length,24);
  const tasks=disjointPanels('file-contingent.v1',{
    additional,
    primary:'contingent minus baseline, evaluation work credits with equal ordinary training and paid read allowance',
    roles:'contingent, free, frozen, sparse, sparseFree and sparseFrozen lock the action distribution first. Before seeing outcomes they condition the optional inspection on the actual action draw and may inspect only the other file. sparse, sparseFree and sparseFrozen assign one eighth of link prior mass to cross-role links. frozen and sparseFrozen freeze the training posterior between groups and condition on observations within the group. prior runs evidence-marginal-local.v1. baseline runs evidence-joint-filter.v1. All policies allow paid reads except free and sparseFree.',
    sampling:'Reject complete tape collisions against all thirty-seven earlier panels and preceding accepted panels. Try the base prefix first, then /retry-1, /retry-2 and so on in ascending order until the first disjoint panel.'
  });
  const {primary,roles,sampling,unit,verification,thresholds}=tasks.protocol;
  return {...tasks,protocol:{
    primary,transfer:'contingent minus prior',acquisition:'contingent minus free',online:'contingent minus frozen',
    shrinkage:'sparse minus contingent',sparseTransfer:'sparse minus prior',
    sparseAcquisition:'sparse minus sparseFree',sparseOnline:'sparse minus sparseFrozen',
    policies:['contingent','free','frozen','prior','sparse','sparseFree','sparseFrozen','baseline'],
    roles,sampling,unit,verification,thresholds,
    diagnostics:'Report contrasts by panel, mechanism and position in the three-window group. Count disagreements, verified goal wins and losses, paid inspections and inspections duplicating the action. For eligible windows where contingent declines inspection, report the closest rejected quote relative to declining conditional on the action drawn. These diagnostics do not change the acceptance criteria.'
  }};
}

export function contingentPanels(){
  const expected=generate(),raw=readFileSync(path);
  assert.ok(raw.equals(Buffer.from(JSON.stringify(expected,null,2)+'\n')),'frozen contingent panels changed');
  return {...expected,sha256:createHash('sha256').update(raw).digest('hex')};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--freeze'){
    mkdirSync(base,{recursive:true});
    writeFileSync(path,JSON.stringify(generate(),null,2)+'\n',{flag:'wx'});
  }
  const {sha256,panels,retries}=contingentPanels();
  console.log(JSON.stringify({sha256,panels:panels.length,rows:panels.flat().length,retries}));
}
