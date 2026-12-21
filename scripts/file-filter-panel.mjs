// Scorer only. Freeze tasks, contrasts and diagnostics together before evaluation.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crossPanels,disjointPanels} from './file-cross-panel.mjs';
import {marginalPanels} from './file-marginal-panel.mjs';

const base=new URL('../benchmarks/proactive/evidence-upgrade/joint-filter-v1/',import.meta.url);
const path=new URL('panels.json',base);
function generate(){
  const cross=crossPanels(),marginal=marginalPanels();
  assert.equal(cross.sha256,'e8898c87b2899f6f4bb4aa9aedd68db90ac2d715d9e2a2d3a4de975dd984fcfc');
  assert.equal(marginal.sha256,'a6185a4576f605292e26ffe7e33cfb2971cafe49b906301054c26263fdba5789');
  assert.equal(cross.panels.length,8);
  assert.equal(marginal.panels.length,8);
  const tasks=disjointPanels('file-joint-filter.v1',{
    additional:[...cross.panels,...marginal.panels],
    primary:'filter minus baseline, evaluation work credits with equal ordinary training and paid read allowance',
    roles:'filter and free jointly update both roles across groups. frozen keeps the training posterior and conditions on observations within each group. local uses the joint update with only local links. prior runs evidence-marginal-local.v1. sparse and sparseFree use the joint update with one eighth of the link prior mass assigned to cross-role links. baseline runs evidence-marginal.v1. All policies allow paid reads except free and sparseFree.',
    sampling:'Reject complete tape collisions against all twenty-nine earlier panels and preceding accepted panels. Try the base prefix first, then /retry-1, /retry-2 and so on in ascending order until the first disjoint panel.'
  });
  const {primary,roles,sampling,unit,verification,thresholds}=tasks.protocol;
  return {...tasks,protocol:{
    primary,transfer:'filter minus prior',acquisition:'filter minus free',online:'filter minus frozen',
    restriction:'filter minus local',precision:'local minus prior',shrinkage:'sparse minus filter',
    sparseTransfer:'sparse minus prior',sparseAcquisition:'sparse minus sparseFree',
    policies:['filter','free','frozen','local','prior','sparse','sparseFree','baseline'],
    roles,sampling,unit,verification,thresholds,
    diagnostics:'Report all contrasts by panel and mechanism. For filter against prior and baseline, count action disagreements, verified goal wins and losses and paid read differences by position in the three-window group. For eligible windows where filter declines inspection, report the closest rejected read quote relative to declining. These diagnostics do not change the acceptance criteria.'
  }};
}

export function filterPanels(){
  const expected=generate(),raw=readFileSync(path);
  assert.ok(raw.equals(Buffer.from(JSON.stringify(expected,null,2)+'\n')),'frozen joint filter panels changed');
  return {...expected,sha256:createHash('sha256').update(raw).digest('hex')};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--freeze'){
    mkdirSync(base,{recursive:true});
    writeFileSync(path,JSON.stringify(generate(),null,2)+'\n',{flag:'wx'});
  }
  const {sha256,panels,retries}=filterPanels();
  console.log(JSON.stringify({sha256,panels:panels.length,rows:panels.flat().length,retries}));
}
