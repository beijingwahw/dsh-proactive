// Source and bundle use the same independently pinned tasks and score.
import assert from 'node:assert/strict';
import {readFileSync,rmSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {panel,confirmation} from './file-evidence-investment-panel.mjs';
import {runWindows,selectFileEvidencePlan} from './file-evidence-fixture.mjs';
import {auditHorizonSource} from './evidence-horizon-source.mjs';
import {investmentDraw,scoreInvestment} from './file-investment-score.mjs';

const replicate=process.argv.includes('--confirmation');
const file=replicate?'confirmation.json':'panel.json';
const frozen=readFileSync(new URL('../benchmarks/proactive/evidence-upgrade/evidence-investment-v1/'+file,import.meta.url));
const digest=createHash('sha256').update(frozen).digest('hex');
assert.equal(digest,replicate?'8d4fe1da1e671ccd392ab3763f9a0a9a5dca0306e560f40dea86cb86e302a84f':
  'fcc11857cfdad07ed782181cebdda650c374f2584d170cda55aad394f1260590');
const held=replicate?confirmation():panel();
assert.deepEqual(held,JSON.parse(frozen).rows);
const prior=[false,true].map(invert=>({
  id:invert?'prior-b':'prior-a',
  trainA:'0000001111001111'.repeat(2),trainB:'0101101011110000'.repeat(2),
  evalA:(invert?'111000':'000111').repeat(6),
  evalB:['100','110','001','011','100','110','001','011','101','010','111','000'].join(''),
}));
const rows=replicate?held:[...prior,...held];
const trainers={ordinary:false,paired:true,investment:'pair-investment.v1',...(replicate?{shared:'pair-budget.v1'}:{})};
const round=x=>Number(x.toFixed(6));

// The routing rule is checked from acquired evidence before any evaluation
// bytes are created. The host never consults the outcomes of competing arms.
function checkPlan(source,plan){
  const {scopes,labels}=auditHorizonSource(source.skill,source.training);
  const values={},counts={};
  for(const s of scopes){
    const pairs=[];
    for(let i=0;i<32;i+=4)if(labels[s][i]!==null&&labels[s][i+2]!==null)pairs.push([labels[s][i],labels[s][i+2]]);
    const groups=[false,true].map(bit=>pairs.filter(([x])=>x===bit));
    const [p,q]=groups.map(g=>(1+g.filter(([,y])=>y).length)/(2+g.length));
    counts[s]=groups.flatMap(g=>[false,true].map(y=>g.filter(pair=>pair[1]===y).length));
    values[s]=groups.every(g=>g.length>=2)&&(p-.5)*(q-.5)<0
      ?Number((12*Math.max(0,4.725*Math.min(Math.abs(p-.5),Math.abs(q-.5))-.4)).toFixed(9)):0;
  }
  const use=Object.values(values).some(x=>x>0);
  const options={mode:'full',informationBudget:12,information:use?'value':'none',
    informationLookahead:use?'evidence-renewal-myopic.v1':'locked-successor.v1'};
  assert.deepEqual(plan,{version:'file-evidence-plan.v1',skillDigest:source.skill.digest,evaluationTasks:36,values,options});
  return {counts,values,selected:use?'myopic':'full'};
}

async function study(row,index){
  const dir=mkdtempSync(join(tmpdir(),'dsh-investment-'));
  const results={};
  try{
    for(const [training,collect] of Object.entries(trainers)){
      const source=await runWindows(dir,row.trainA,row.trainB,{draw:investmentDraw,collect});
      const plan=selectFileEvidencePlan(source.skill);
      const route=checkPlan(source,plan);
      const overrides=source.skill.source.records.flatMap(r=>{
        const q=r.priorDecision.context.horizonTraining;
        if(!['pair-investment.v1','pair-budget.v1'].includes(q?.version)||q.preferred===q.greedy)return [];
        return [{tick:q.tick,cost:q.costs[q.preferred],increment:q.net[q.preferred],preferred:q.preferred,action:r.decision.chosenModel}];
      });
      const policies=['full','myopic','blind','successor',...(training==='ordinary'?['frozen','reset','shuffled','static']:[])];
      const scores={};
      // Execute the selected branch first. All other runs start with a fresh
      // directory and are reported as counterfactual simulation controls.
      for(const policy of [route.selected,...policies.filter(p=>p!==route.selected)]){
        const horizon=['myopic','blind'].includes(policy);
        const opts=policy===route.selected?plan.options:{
          mode:horizon||policy==='successor'?'full':policy,information:['myopic','successor'].includes(policy)?'value':'none',informationBudget:12,
          informationLookahead:horizon?'evidence-renewal-myopic.v1':'locked-successor.v1'};
        const trial=await runWindows(dir,row.evalA,row.evalB,{source,episodes:opts.informationBudget,draw:investmentDraw,
          tenant:'replica-'+(index%2+1),lookahead:opts.informationLookahead,information:opts.information,mode:opts.mode});
        scores[policy]=scoreInvestment({row,source,trial,training,policy});
      }
      results[training]={...route,overrides,scores};
    }
    return {id:row.id,results};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const index=process.argv.find(k=>k.startsWith('--row='))?.slice(6);
if(index!==undefined){
  assert.ok(Number.isInteger(Number(index))&&rows[Number(index)]);
  console.log(JSON.stringify(await study(rows[Number(index)],Number(index))));
}else{
  const launch=promisify(execFile),script=fileURLToPath(import.meta.url),runs=[];
  let cursor=0;
  async function worker(){
    while(cursor<rows.length){
      const i=cursor++;
      const args=['--import','tsx',script,'--row='+i];
      if(replicate)args.push('--confirmation');
      if(process.argv.includes('--dist'))args.push('--dist');
      const {stdout}=await launch(process.execPath,args,{windowsHide:true});
      runs[i]=JSON.parse(stdout);
      assert.equal(runs[i].id,rows[i].id);
      console.error('Verified '+runs[i].id);
    }
  }
  await Promise.all(Array.from({length:4},worker));
  function totals(group,shared=false){
    const totals={};
    for(const trainer of Object.keys(trainers)){
      const arms=group.map(row=>row.results[trainer]);
      totals[trainer]={};
      for(const policy of [...Object.keys(arms[0].scores).sort(),'selected']){
        const scores=arms.map(a=>a.scores[policy==='selected'?a.selected:policy]);
        if(shared)assert.equal(scores[0].trainNet,scores[1].trainNet);
        const sum=key=>round(scores.reduce((a,x)=>a+x[key],0));
        const trainNet=shared?scores[0].trainNet:sum('trainNet');
        totals[trainer][policy]={trainNet,goals:sum('goals'),reads:sum('reads'),net:sum('net'),total:round(trainNet+sum('net'))};
      }
    }
    return totals;
  }
  const oldPair=replicate?undefined:totals(runs.slice(0,2),true);
  if(oldPair){
    assert.equal(oldPair.ordinary.full.total,422.2);
    assert.equal(oldPair.paired.myopic.total,402.1);
  }
  const holdout=totals(replicate?runs:runs.slice(2));
  const target=replicate?'shared':'investment';
  const baseline=holdout.ordinary.full;
  const selected=holdout[target].selected;
  console.log(JSON.stringify({version:'file-investment-study.v1',unit:'work-credit',panelSha256:digest,
    design:'synthetic paired replay',causalEffectIdentified:false,independentPopulationSamples:false,
    primary:target+'.selected minus ordinary.full on holdout, one training charge for each row',
    delta:round(selected.total-baseline.total),
    oldPair,holdout,runs},null,2));
}
