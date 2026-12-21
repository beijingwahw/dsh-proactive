// Exact finite mechanism study, not a production policy or a native cost trial.
// Run: node scripts/run-residual-information-review.mjs <new-output.json>
import fs from 'node:fs';
import assert from 'node:assert/strict';

const output=process.argv[2];
assert.ok(output,'new output path required');
const dot=(a,b)=>a.reduce((n,x,i)=>n+x*b[i],0);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,`${a} != ${b}`);
const one=a=>[0,1,2].map(i=>Number(i===a));
const entropy=p=>-p*Math.log(p)-(1-p)*Math.log(1-p);
const cases=[
 {id:'one-task',p:.02,horizon:1,probeFee:0},
 {id:'ten-tasks',p:.02,horizon:10,probeFee:0},
 {id:'fifty-tasks',p:.02,horizon:50,probeFee:0},
 {id:'costly-ten-tasks',p:.02,horizon:10,probeFee:.2},
];
const names=['static-default','thompson','pure-ids','mixed-ids','finite-horizon'];
function model(c){
 // Half of the paper's hidden-mode reward table; fee is an additional declared
 // synthetic cost. Only rare/probe observations reveal the mode.
 const reward=[[.5,.1,.425-c.probeFee],[.5,1,.925-c.probeFee]];
 const best=reward.map(r=>Math.max(...r));
 const expected=reward[0].map((_,a)=>(1-c.p)*reward[0][a]+c.p*reward[1][a]);
 const oracle=(1-c.p)*best[0]+c.p*best[1];
 return {reward,best,expected,oracle,delta:expected.map(r=>oracle-r),information:[0,entropy(c.p),entropy(c.p)]};
}
function ratio(law,m){
 const d=dot(law,m.delta),g=dot(law,m.information);
 return g>0?d*d/g:d>0?Infinity:0;
}
function mixedIDS(m){
 // Exact pair-supported minimization, not a pure-action argmin presented as
 // randomized IDS. In this three-action instance rare is dominated by probe:
 // same information and strictly larger regret, so the pair scan is global.
 let best=one(0),score=Infinity;
 for(let i=0;i<3;i++)for(let j=i;j<3;j++){
  const a=m.delta[i],b=m.delta[j]-a,c=m.information[i],d=m.information[j]-c;
  const ts=[0,1];if(b*d!==0)ts.push((d*a-2*b*c)/(b*d));
  for(const t of ts)if(t>=0&&t<=1){const law=one(i).map((x,k)=>(1-t)*x+t*one(j)[k]),s=ratio(law,m);if(s<score){best=law;score=s;}}
 }
 return best;
}
function makePolicy(name,c,m){
 const mixed=mixedIDS(m),values=[0],actions=[0];
 for(let h=1;h<=c.horizon;h++){
  const q=m.expected.map((r,a)=>r+(a===0?values[h-1]:(h-1)*m.oracle));
  const a=q.indexOf(Math.max(...q));values[h]=q[a];actions[h]=a;
 }
 return {
  name,
  decide:({observed,remaining})=>{
   if(observed!==null)return one(m.reward[observed].indexOf(m.best[observed]));
   if(name==='static-default')return one(0);
   if(name==='thompson')return [1-c.p,c.p,0];
   if(name==='pure-ids')return one([0,1,2].reduce((a,b)=>ratio(one(b),m)<ratio(one(a),m)?b:a,0));
   if(name==='mixed-ids')return [...mixed];
   return one(actions[remaining]);
  },
  claimedValue:name==='finite-horizon'?values[c.horizon]:null,
 };
}
function trace(c,m,policy){
 // Receipts precede outcomes and contain only the visible history state.
 // The evaluator below receives latent truth separately.
 return {policy:policy.name,claimedValue:policy.claimedValue,decisions:Array.from({length:c.horizon},(_,t)=>({
  step:t,remaining:c.horizon-t,branches:[null,0,1].map(observed=>({observed,law:policy.decide({observed,remaining:c.horizon-t})})),
 }))};
}
function score(c,m,receipt){
 assert.equal(receipt.decisions.length,c.horizon);
 let reward=0,probes=0,rare=0;const byMode=[];
 for(const theta of [0,1]){
  let unknown=1,known=0,total=0,probeCount=0,rareCount=0;
  for(let t=0;t<c.horizon;t++){
   const d=receipt.decisions[t];assert.equal(d.step,t);assert.equal(d.remaining,c.horizon-t);
   assert.deepEqual(d.branches.map(b=>b.observed),[null,0,1]);
   for(const b of d.branches){assert.equal(b.law.length,3);assert.ok(b.law.every(x=>Number.isFinite(x)&&x>=0&&x<=1));near(b.law.reduce((a,b)=>a+b,0),1);}
   let nextUnknown=0,nextKnown=0;
   for(const [mass,observed]of [[unknown,null],[known,theta]]){
    const law=d.branches.find(b=>b.observed===observed).law;
    for(let a=0;a<3;a++){
     const weight=mass*law[a];total+=weight*m.reward[theta][a];
     probeCount+=weight*Number(a===2);rareCount+=weight*Number(a===1);
     if(observed===null&&a===0)nextUnknown+=weight;else nextKnown+=weight;
    }
   }
   near(nextUnknown+nextKnown,1);unknown=nextUnknown;known=nextKnown;
  }
  const mass=theta?c.p:1-c.p;reward+=mass*total;probes+=mass*probeCount;rare+=mass*rareCount;
  byMode.push({theta,total,probes:probeCount,rare:rareCount});
 }
 // claimedValue is deliberately never used to score the trace.
 return {reward,regret:c.horizon*m.oracle-reward,probes,rare,byMode};
}
const results=cases.map(c=>{
 const m=model(c);assert.ok(m.reward.flat().every(x=>x>=0&&x<=1));assert.ok(m.delta[2]<m.delta[1]);
 const policies=names.map(name=>{const p=makePolicy(name,c,m),receipt=trace(c,m,p);return {name,receipt,score:score(c,m,receipt)};});
 const pick=name=>policies.find(p=>p.name===name);
 const optimal=pick('finite-horizon');near(optimal.receipt.claimedValue,optimal.score.reward);
 for(const p of policies)assert.ok(optimal.score.reward>=p.score.reward-1e-10);
 near(pick('static-default').score.reward,.5*c.horizon);
 near(pick('pure-ids').score.regret,.075+c.probeFee);
 const x=pick('mixed-ids').receipt.decisions[0].branches[0].law[2];
 near(x,.01/(.065+c.probeFee));
 near(pick('mixed-ids').score.regret,(.01+x*(.065+c.probeFee))*(1-(1-x)**c.horizon)/x);
 near(pick('thompson').score.regret,.882*(1-.98**c.horizon));
 return {...c,model:m,policies};
});
const pick=(id,name)=>results.find(r=>r.id===id).policies.find(p=>p.name===name);
assert.ok(pick('one-task','static-default').score.reward>pick('one-task','mixed-ids').score.reward);
assert.ok(pick('fifty-tasks','mixed-ids').score.reward>pick('fifty-tasks','thompson').score.reward);
assert.ok(pick('costly-ten-tasks','static-default').score.reward>pick('costly-ten-tasks','mixed-ids').score.reward);
near(pick('fifty-tasks','finite-horizon').score.regret,.075);
near(pick('costly-ten-tasks','finite-horizon').score.reward,5);
const original=pick('ten-tasks','finite-horizon').receipt,c=cases[1],m=model(c);
const claimed=structuredClone(original);claimed.claimedValue=1e9;
assert.deepEqual(score(c,m,claimed),score(c,m,original));
let rejected=0;for(const mutate of [r=>r.decisions[0].branches[0].law=[.5,.5,.5],r=>r.decisions[0].branches[0].law=[1.1,0,-.1],r=>r.decisions[0].remaining=99,r=>r.decisions[0].branches[0].observed=1]){
 const r=structuredClone(original);mutate(r);assert.throws(()=>score(c,m,r));rejected++;
}
const report={version:'residual-information-review.v1',scope:'exact synthetic known-model mechanism; not a runtime performance or learning trial',
 source:'https://arxiv.org/html/2605.29405v1',adaptation:'half-scale hidden-mode reward table; explicit extra probe-fee counterexample; finite and mixed policy classes reported separately',
 unit:'synthetic utility',modePriorAssumed:true,hiddenModePassedToPolicy:false,completeRewardLawAssumed:true,learnedFromProjectTrajectories:false,
 fullSystemCostsMeasured:false,provesProjectImprovement:false,policyScoresIgnoreSelfReportedValue:true,invalidReceiptMutationsRejected:rejected,results};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({cases:results.map(r=>({id:r.id,scores:r.policies.map(p=>({policy:p.name,...p.score,byMode:undefined}))})),invalidReceiptMutationsRejected:rejected}));
