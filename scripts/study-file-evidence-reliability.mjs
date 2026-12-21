// Both panels, controls and comparisons are fixed before running either panel.
// node --import tsx scripts/study-file-evidence-reliability.mjs [--panel=1|2] [--row=0] [--dist]
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {reliabilityPanels} from './file-evidence-reliability-panel.mjs';
import {runWindows} from './file-evidence-fixture.mjs';
import {investmentDraw,scoreInvestment} from './file-investment-score.mjs';

const args=process.argv.slice(2);
assert.ok(args.every(x=>/^(?:--panel=[12]|--row=[0-7]|--dist)$/.test(x)),'invalid study option');
assert.equal(new Set(args.map(x=>x.split('=')[0])).size,args.length,'duplicate study option');
const panel=Number(args.find(s=>s.startsWith('--panel='))?.slice(8)??1);
const index=args.find(s=>s.startsWith('--row='))?.slice(6);
const raw=readFileSync(new URL('../benchmarks/proactive/evidence-upgrade/evidence-reliability-v1/panel.json',import.meta.url));
const panelSha256=createHash('sha256').update(raw).digest('hex');
assert.equal(panelSha256,'ce8faf25d080bb50e23f2f57018095153c85da2bd726bab02553dae57d5ab75f');
const panels=reliabilityPanels();
assert.ok(JSON.stringify(panels)===JSON.stringify(JSON.parse(raw).panels),'frozen tasks changed');
const rows=panels[panel-1];
const comparisons={
  primary:['guard','oldPassive'],
  guardVsPassive:['guard','passive'],
  guardVsLearn:['guard','learn'],
  learnVsPassive:['learn','passive'],
  passiveVsFixedPassive:['passive','fixedPassive'],
  learnVsFixed:['learn','fixed'],
  passiveVsOldPassive:['passive','oldPassive'],
  guardVsFull:['guard','full'],
  passiveVsJointPassive:['passive','jointPassive'],
  learnVsJoint:['learn','joint'],
  jointPassiveVsOldPassive:['jointPassive','oldPassive'],
};
const design={
  kind:'synthetic-mechanism-holdout',panel,panelSha256,
  primary:'guard minus oldPassive, verified evaluation work credits, equal ordinary training',
  comparisons,controls:'Same source, 12 groups with at most one read each, same draws, no promotion',
  guardCounts:'Count each nominal read proposal as blocked if no read was chosen and enabled if a read was chosen.',
  tape:'One ordered row per task: original P(a), original P(b), action, read, original P(choose a), action draw. Read is - for none. Goals come from the frozen panel.',
  identifiableCausalEffect:false,independentRows:false,
};
const versions={
  guard:'evidence-reliability-guard.v1',
  learn:'evidence-reliability.v1',passive:'evidence-reliability.v1',
  fixed:'evidence-reliability-source.v1',fixedPassive:'evidence-reliability-source.v1',
  stream:'evidence-stream.v1',oldPassive:'evidence-stream.v1',
  joint:'evidence-stream-joint.v1',jointPassive:'evidence-stream-joint.v1',
};
const policies=[...Object.keys(versions),'full','frozen','reset','shuffled','static'];
const sum=xs=>Number(xs.reduce((x,y)=>x+y,0).toFixed(6));
const aggregate=(rows,keys)=>Object.fromEntries(keys.map(k=>[k,sum(rows.map(row=>row[k]))]));
function groupScore(group,policy){
  assert.equal(group.length,3);
  const goals=group.filter(e=>e.outcome==='goal-verified').length;
  const reads=group.filter(e=>e.queryReceipt.chosenModel!=='none').length;
  assert.ok(reads<=1);
  if(policy!=='guard')return {goals,reads};
  let blocked=0,enabled=0;
  for(const {queryReceipt:q} of group){
    const guard=q.context.learningRollout.guard;
    assert.ok(guard&&q.candidates.includes(guard.nominal),'missing or invalid guard decision');
    if(guard.nominal!=='none'){
      if(q.chosenModel==='none')blocked++;
      else enabled++;
    }
  }
  assert.equal(enabled,reads);
  return {goals,reads,blocked,enabled};
}
const counts=(policy,rows)=>policy==='guard'?aggregate(rows,['blocked','enabled']):{};
function tape(events){
  return events.map(({originalReceipt:p,receipt:a,queryReceipt:q})=>[
    p.predictions.a,p.predictions.b,a.chosenModel,q.chosenModel==='none'?'-':q.chosenModel.slice(8),
    p.behaviorProbabilities.a,a.context.actionRandomization.numerator
  ]);
}
async function evaluate(row){
  const root=mkdtempSync(join(tmpdir(),'dsh-reliability-test-'));
  const scores={};
  try{
    const source=await runWindows(root,row.trainA,row.trainB,{draw:investmentDraw});
    for(const policy of policies){
      const trial=await runWindows(root,row.evalA,row.evalB,{source,
        lookahead:versions[policy]??'locked-successor.v1',tenant:'continuation',
        mode:versions[policy]?'full':policy,
        information:['guard','learn','fixed','stream','joint'].includes(policy)?'value':'none',
        episodes:12,draw:investmentDraw});
      const score=scoreInvestment({row,source,trial,training:'ordinary',policy,study:'reliability'});
      const groups=Array.from({length:12},(_,k)=>groupScore(trial.exported.events.slice(3*k,3*k+3),policy));
      assert.equal(sum(groups.map(g=>g.goals)),score.goals);
      assert.equal(sum(groups.map(g=>g.reads)),score.reads);
      const reviews=policy==='guard'?trial.exported.events.flatMap(({queryReceipt:q},i)=>{
        const {guard,returns}=q.context.learningRollout;
        if(guard.nominal==='none')return [];
        return [{i,nominal:guard.nominal,returns,deltas:guard.deltas}];
      }):undefined;
      scores[policy]={...score,...counts(policy,groups),groups,tape:tape(trial.exported.events),reviews};
    }
    return {id:row.id,training:tape(source.training.events),scores};
  }finally{rmSync(root,{recursive:true,force:true});}
}
if(index!==undefined){
  console.log(JSON.stringify(await evaluate(rows[Number(index)])));
}else{
  const runs=[],launch=promisify(execFile);
  let next=0;
  async function worker(){
    while(next<rows.length){
      const i=next++;
      const child=['--import','tsx',fileURLToPath(import.meta.url),'--panel='+panel,'--row='+i];
      if(args.includes('--dist'))child.push('--dist');
      const {stdout}=await launch(process.execPath,child,{windowsHide:true});
      runs[i]=JSON.parse(stdout);
      assert.equal(runs[i].id,rows[i].id);
      console.error('Verified panel '+panel+' '+runs[i].id);
    }
  }
  await Promise.all(Array.from({length:4},worker));
  const totals={};
  for(const policy of policies){
    const scores=runs.map(r=>r.scores[policy]);
    const summary=aggregate(scores,['trainGoals','trainNet','goals','reads','net','total']);
    const periods=[0,4,8].map(t=>{
      const groups=scores.flatMap(s=>s.groups.slice(t,t+4));
      const {goals,reads}=aggregate(groups,['goals','reads']);
      return {goals,reads,net:sum([10.5*goals,-2.2*groups.length*3,-.4*reads]),...counts(policy,groups)};
    });
    assert.equal(sum(periods.map(p=>p.net)),summary.net);
    assert.equal(sum([summary.trainNet,summary.net]),summary.total);
    totals[policy]={...summary,...counts(policy,scores),periods};
  }
  const contrasts=Object.fromEntries(Object.entries(comparisons).map(([k,[a,b]])=>
    [k,sum([totals[a].net,-totals[b].net])]));
  console.log(JSON.stringify({design,contrasts,totals,runs},null,2)
    .replace(/\[\s+([\d.e+\-]+),\s+([\d.e+\-]+),\s+"([ab])",\s+"([ab-])",\s+([\d.e+\-]+),\s+(\d+)\s+\]/g,'[$1, $2, "$3", "$4", $5, $6]'));
}
