// Scorer only. Freeze tasks and paired contrasts before running any policy.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crossPanels,disjointPanels} from './file-cross-panel.mjs';

const base=new URL('../benchmarks/proactive/evidence-upgrade/marginal-v1/',import.meta.url);
const path=new URL('panels.json',base);
function generate(){
  const {panels,sha256}=crossPanels();
  assert.equal(sha256,'e8898c87b2899f6f4bb4aa9aedd68db90ac2d715d9e2a2d3a4de975dd984fcfc');
  assert.equal(panels.length,8);
  return disjointPanels('file-marginal.v1',{
    additional:panels,
    primary:'cross minus baseline, evaluation work credits with equal ordinary training and paid read allowance. This isolates within-group joint marginalization.',
    roles:'The first six policies jointly marginalize hidden labels within each three-window group. Between groups the learning rule for visible pairs is unchanged. cross and free learn across roles. source and sourceFree freeze the cross-role training posterior. local and localFree restrict learning to each role separately. The first policy in each pair allows paid reads and the second forbids them. baseline runs evidence-cross-role.v1 with paid reads and online updates.',
    sampling:'Reject complete tape collisions against all twenty-one earlier panels and preceding accepted panels. Try the base prefix first, then /retry-1, /retry-2 and so on in ascending order until the first disjoint panel.'
  });
}

export function marginalPanels(){
  const expected=generate(),raw=readFileSync(path);
  assert.ok(raw.equals(Buffer.from(JSON.stringify(expected,null,2)+'\n')),'frozen marginal panels changed');
  return {...expected,sha256:createHash('sha256').update(raw).digest('hex')};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--freeze'){
    mkdirSync(base,{recursive:true});
    writeFileSync(path,JSON.stringify(generate(),null,2)+'\n',{flag:'wx'});
  }
  const {sha256,panels,retries}=marginalPanels();
  console.log(JSON.stringify({sha256,panels:panels.length,rows:panels.flat().length,retries}));
}
