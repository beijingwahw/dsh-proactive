// Post-hoc coupled-memory controls. No inspection, partition inference or disk actions.
// node --import tsx scripts/file-partition-controls.mjs [--write]
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {FileTaskMemory} from '../src/runtime/file-task-memory.ts';
import {sampleFileAction} from '../src/runtime/file-action-sampling.ts';
import {investmentDraw} from './file-investment-score.mjs';
import {partitionPanels} from './file-partition-panel.mjs';
import {reviewControls} from './check-file-partition-controls.mjs';

const roles=['a','b'];
const policies=['full','frozen','reset','shuffled','static'];
const fresh=()=>new FileTaskMemory(roles,{version:'coupled-task-evidence.v1',halfLifeTasks:4});
const expected=p=>10*p-.2-.1-1-.4-.5*(1-p);

// The only source of feedback is the selected role, after the law is locked.
// In this fixture every revision changes. The world retains 32 observations.
function simulate(memory,policy,release){
  const training=policy==='train',frozen=policy==='frozen'||policy==='static';
  const tape=[];
  let locked;
  for(let i=0;i<(training?32:36);i++){
    const at=(training?1_000_000:1_200_000)+3000*i;
    if(policy==='reset')memory=fresh();
    if(!frozen)memory.advance(at);
    const seen=training?i:policy==='reset'?0:32;
    const [a,b]=roles.map(s=>(1+seen)/(2+seen)*memory.predict(s,frozen));
    const preferred=expected(b)>expected(a)?'b':'a';
    if(policy==='static')locked??=preferred;
    const draw=investmentDraw((training?'train':'eval')+'-'+i,'action');
    const {chosen,probabilities}=sampleFileAction(roles,locked??preferred,draw);
    const cell=Object.freeze([a,b,chosen,'-',probabilities.a,draw]);
    tape.push(cell);
    const outcome=release(cell);
    const target=policy==='shuffled'?(chosen==='a'?'b':'a'):chosen;
    if(!frozen)memory.observe(target,outcome,at);
  }
  return tape;
}

function execute(row,policy,memory){
  const phase=policy==='train'?'train':'eval';
  const released=[];
  const tape=simulate(memory,policy,cell=>{
    const i=released.length;
    released.push(cell);
    return row[phase+cell[2].toUpperCase()][i]==='1';
  });
  assert.deepEqual(released,tape);
  return tape;
}
function run(row){
  const source=fresh();
  const training=execute(row,'train',source);
  const checkpoint=source.snapshot();
  const tapes=Object.fromEntries(policies.map(policy=>{
    const memory=fresh();
    memory.restore(checkpoint);
    return [policy,execute(row,policy,memory)];
  }));
  return {id:row.id,training,tapes};
}

// Certify simulation semantics on both archived real runner trials. The
// confirmation controls below are still simulations on disjoint panels.
function checkArchive(){
  const root=new URL('../benchmarks/proactive/evidence-upgrade/evidence-reliability-v1/',import.meta.url);
  const load=name=>JSON.parse(readFileSync(new URL(name+'.json',root),'utf8'));
  const {panels}=load('panel');
  for(const [index,rows] of panels.entries()){
    const {runs}=load('trial-'+(index+1));
    assert.deepEqual(runs.map(r=>r.id),rows.map(r=>r.id));
    for(const [i,row] of rows.entries()){
      const {training,tapes}=run(row);
      assert.deepEqual(training,runs[i].training);
      for(const p of policies)assert.deepEqual(tapes[p],runs[i].scores[p].tape);
    }
  }
}
assert.deepEqual(process.argv.slice(2),process.argv[2]?['--write']:[]);
checkArchive();
const {panels}=partitionPanels();
const batches=panels.map(panel=>panel.map(run));
const result=reviewControls(batches);
if(process.argv[2]==='--write'){
  const file=new URL('../benchmarks/proactive/evidence-upgrade/partition-confirmation-v1/controls.json',import.meta.url);
  writeFileSync(file,JSON.stringify(result)+'\n',{flag:'wx'});
}
console.log(JSON.stringify(result.summary));
