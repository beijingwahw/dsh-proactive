// Prospective scoring protocol for the third, previously unused panel.
// node --import tsx scripts/study-file-evidence-stream.mjs [--dist]
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {streamPanel} from './file-evidence-stream-panel.mjs';
import {runWindows} from './file-evidence-fixture.mjs';
import {investmentDraw,scoreInvestment} from './file-investment-score.mjs';

const raw=readFileSync(new URL('../benchmarks/proactive/evidence-upgrade/evidence-stream-v1/panel.json',import.meta.url));
const panelSha256=createHash('sha256').update(raw).digest('hex');
assert.equal(panelSha256,'277e5a00128598f47c9751573ead54afc6425fbb0bf63eb43a6e4989db2fda25');
const rows=streamPanel();
assert.deepEqual(rows,JSON.parse(raw).rows);
const design={
  kind:'synthetic-mechanism-holdout',panelSha256,
  primary:'stream minus full, verified evaluation work credits, equal ordinary training',
  acquisition:'stream minus passive',continuedLearning:'stream minus fixed',
  controls:'Same source, 12 groups with at most one read each, same draws, no promotion',
  identifiableCausalEffect:false,independentRows:false,
};
const versions={stream:'evidence-stream.v1',passive:'evidence-stream.v1',
  fixed:'evidence-stream-source.v1',fixedPassive:'evidence-stream-source.v1',
  myopic:'evidence-renewal-myopic.v1',blind:'evidence-renewal-myopic.v1'};
const policies=[...Object.keys(versions),'full','successor','frozen','reset','shuffled','static'];
const sum=xs=>Number(xs.reduce((x,y)=>x+y,0).toFixed(6));
async function evaluate(row){
  const root=mkdtempSync(join(tmpdir(),'dsh-stream-test-'));
  const scores={};
  try{
    const source=await runWindows(root,row.trainA,row.trainB,{draw:investmentDraw});
    for(const policy of policies){
      const trial=await runWindows(root,row.evalA,row.evalB,{source,
        lookahead:versions[policy]??'locked-successor.v1',tenant:'continuation',
        mode:versions[policy]||policy==='successor'?'full':policy,
        information:['stream','fixed','myopic','successor'].includes(policy)?'value':'none',
        episodes:12,draw:investmentDraw});
      const score=scoreInvestment({row,source,trial,training:'ordinary',policy,study:'stream'});
      const groups=Array.from({length:12},(_,k)=>{
        const group=trial.exported.events.slice(3*k,3*k+3);
        const goals=group.filter(e=>e.outcome==='goal-verified').length;
        const reads=group.filter(e=>e.queryReceipt.chosenModel!=='none').length;
        assert.ok(reads<=1);
        return {goals,reads};
      });
      assert.equal(sum(groups.map(g=>g.goals)),score.goals);
      assert.equal(sum(groups.map(g=>g.reads)),score.reads);
      scores[policy]={...score,groups};
    }
  }finally{rmSync(root,{recursive:true,force:true});}
  return {id:row.id,scores};
}
const index=process.argv.find(s=>s.startsWith('--row='))?.slice(6);
if(index!==undefined){
  assert.ok(/^[0-7]$/.test(index));
  console.log(JSON.stringify(await evaluate(rows[Number(index)])));
}else{
  const runs=[],launch=promisify(execFile);
  let next=0;
  async function worker(){
    while(next<rows.length){
      const i=next++,args=['--import','tsx',fileURLToPath(import.meta.url),'--row='+i];
      if(process.argv.includes('--dist'))args.push('--dist');
      const {stdout}=await launch(process.execPath,args,{windowsHide:true});
      runs[i]=JSON.parse(stdout);
      assert.equal(runs[i].id,rows[i].id);
      console.error('Verified '+runs[i].id);
    }
  }
  await Promise.all(Array.from({length:4},worker));
  const totals={};
  for(const policy of policies){
    const scores=runs.map(r=>r.scores[policy]);
    const summary=Object.fromEntries(['trainGoals','trainNet','goals','reads','net','total'].map(k=>[k,sum(scores.map(s=>s[k]))]));
    const periods=[0,4,8].map(t=>{
      const groups=scores.flatMap(s=>s.groups.slice(t,t+4));
      const goals=sum(groups.map(g=>g.goals)),reads=sum(groups.map(g=>g.reads));
      return {goals,reads,net:sum([10.5*goals,-2.2*groups.length*3,-.4*reads])};
    });
    assert.equal(sum(periods.map(p=>p.net)),summary.net);
    totals[policy]={...summary,periods};
  }
  const delta=name=>sum([totals.stream.net,-totals[name].net]);
  const contrasts={primary:delta('full'),acquisition:delta('passive'),continuedLearning:delta('fixed'),
    passiveLearning:sum([totals.passive.net,-totals.fixedPassive.net]),activeControl:delta('successor')};
  console.log(JSON.stringify({design,contrasts,totals,runs},null,2));
}
