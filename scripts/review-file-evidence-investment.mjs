// Post-run consistency and contribution report. This checks archived
// aggregates, not evidence authenticity. The live scorer replays raw bytes.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const base=new URL('../benchmarks/proactive/evidence-upgrade/evidence-investment-v1/',import.meta.url);
const round=n=>Number(n.toFixed(6));
const sum=xs=>round(xs.reduce((v,x)=>v+x,0));
const available=c=>c[0]+c[1]>=2&&c[2]+c[3]>=2;

export function review(study,replication=false){
  const tape=readFileSync(new URL(replication?'confirmation.json':'panel.json',base));
  assert.equal(study.panelSha256,createHash('sha256').update(tape).digest('hex'));
  const target=replication?'shared':'investment';
  const rows=study.runs.slice(replication?0:2);
  assert.equal(study.version,'file-investment-study.v1');
  assert.equal(study.causalEffectIdentified,false);
  assert.equal(study.independentPopulationSamples,false);
  assert.equal(study.unit,'work-credit');
  assert.deepEqual(rows.map(x=>x.id),JSON.parse(tape).rows.map(x=>x.id));
  const diagnostics={};
  for(const method of ['ordinary','paired','investment',...(replication?['shared']:[])]){
    const arms=rows.map(x=>x.results[method]);
    const support=arms.filter(x=>Object.values(x.counts).some(available));
    const eligible=arms.filter(x=>x.selected==='myopic');
    const policies=['full','myopic','blind','successor',...(method==='ordinary'?['frozen','reset','shuffled','static']:[])];
    for(const arm of arms){
      assert.deepEqual(Object.keys(arm.scores).sort(),policies.slice().sort());
      assert.deepEqual(Object.keys(arm.counts).sort(),['a','b']);
      assert.ok(sum(Object.values(arm.counts).flat())<=8);
      for(const s of ['a','b']){
        const c=arm.counts[s];
        assert.ok(c.length===4&&c.every(n=>Number.isSafeInteger(n)&&n>=0));
        const forecast=[0,2].map(i=>(1+c[i+1])/(2+c[i]+c[i+1]));
        const after=(Math.max(.5,forecast[0])+Math.max(.5,forecast[1]))/2;
        const before=Math.max(.5,(forecast[0]+forecast[1])/2);
        const v=available(c)?12*Math.max(0,9.45*(after-before)-.4):0;
        assert.ok(Math.abs(arm.values[s]-v)<1e-8);
      }
      assert.equal(arm.selected,Object.values(arm.values).some(v=>v>0)?'myopic':'full');
      for(const [key,row] of Object.entries(arm.scores)){
        const {trainGoals,trainNet,goals,reads,net,total,brier}=row;
        assert.ok([trainGoals,goals,reads].every(n=>Number.isSafeInteger(n)&&n>=0));
        assert.ok(trainGoals<=32&&goals<=36&&reads<=12&&brier>=0&&brier<=1);
        if(!['myopic','successor'].includes(key))assert.equal(reads,0);
        assert.equal(trainGoals,arm.scores.full.trainGoals);
        assert.equal(trainNet,round(10.5*trainGoals-2.2*32));
        assert.equal(net,round(10.5*goals-2.2*36-.4*reads));
        assert.equal(total,round(trainNet+net));
      }
    }
    for(const policy of policies.concat('selected')){
      const scored=arms.map(x=>x.scores[policy==='selected'?x.selected:policy]);
      const totals=Object.fromEntries(['trainNet','goals','reads','net','total'].map(k=>[k,sum(scored.map(x=>x[k]))]));
      assert.deepEqual(totals,study.holdout[method][policy]);
    }
    diagnostics[method]={overrides:sum(arms.map(x=>x.overrides.length)),pairs:sum(arms.flatMap(x=>Object.values(x.counts).flat())),
      supportedRows:support.length,activatedRows:eligible.length,trainingGoals:sum(arms.map(x=>x.scores.full.trainGoals)),
      selectedReads:sum(eligible.map(x=>x.scores.myopic.reads)),
      sensingDelta:sum(eligible.map(x=>x.scores.myopic.net-x.scores.blind.net)),
      routingDelta:sum(eligible.map(x=>x.scores.myopic.net-x.scores.full.net))};
  }
  const x=study.holdout[target].selected,c=study.holdout.ordinary.full;
  const delta={training:round(x.trainNet-c.trainNet),evaluation:round(x.net-c.net),lifecycle:round(x.total-c.total)};
  assert.equal(delta.lifecycle,study.delta);
  assert.equal(delta.lifecycle,round(delta.evaluation+delta.training));
  const reasons=[];
  if(delta.evaluation<=0)reasons.push('no-evaluation-gain');
  if(delta.lifecycle<=0)reasons.push('no-lifecycle-gain');
  if(!diagnostics[target].selectedReads)reasons.push('no-inspections');
  else if(diagnostics[target].sensingDelta<=0)reasons.push('no-net-sensing-gain');
  if(x.total<=study.holdout.ordinary.successor.total)reasons.push('no-gain-over-active-control');
  return {target,delta,diagnostics,reasons,syntheticOnly:true,automaticPromotion:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const reports=['summary.json','confirmation-summary.json'].map((file,i)=>{
    const study=JSON.parse(readFileSync(new URL(file,base),'utf8'));
    const report=review(study,i===1);
    for(const forge of [
      arm=>arm.selected=arm.selected==='full'?'myopic':'full',
      arm=>arm.scores.full.total+=1,
      arm=>arm.scores.blind.reads=1,
      arm=>arm.values.b+=1,
    ]){
      const bad=structuredClone(study);
      forge(bad.runs.at(-1).results[report.target]);
      assert.throws(()=>review(bad,i===1));
    }
    return report;
  });
  console.log(JSON.stringify(reports,null,2));
}
