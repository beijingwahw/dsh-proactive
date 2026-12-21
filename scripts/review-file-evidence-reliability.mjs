// Offline audit of the compact tapes. The fixed task bits determine the
// outcomes. Earlier observed bits alone may inform an action or a read.
// No imports from the runtime, policy runner or original study scoring code.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fitStream,fitReliability} from './file-evidence-horizon-score.mjs';
import {renewalForecast,priceRenewal} from './evidence-renewal-oracle.mjs';
import {independentActionLaw} from './lib/file-action-audit.mjs';

const root=new URL('../benchmarks/proactive/evidence-upgrade/evidence-reliability-v1/',import.meta.url);
const panelSha256='ce8faf25d080bb50e23f2f57018095153c85da2bd726bab02553dae57d5ab75f';
const comparisons={
  primary:['guard','oldPassive'],guardVsPassive:['guard','passive'],guardVsLearn:['guard','learn'],
  learnVsPassive:['learn','passive'],passiveVsFixedPassive:['passive','fixedPassive'],
  learnVsFixed:['learn','fixed'],passiveVsOldPassive:['passive','oldPassive'],guardVsFull:['guard','full'],
  passiveVsJointPassive:['passive','jointPassive'],learnVsJoint:['learn','joint'],
  jointPassiveVsOldPassive:['jointPassive','oldPassive'],
};
const modes={guard:'guard',learn:'reliable',passive:'reliable',fixed:'reliableSource',
  fixedPassive:'reliableSource',stream:'stream',oldPassive:'stream',joint:'joint',jointPassive:'joint'};
const controls=['full','frozen','reset','shuffled','static'];
const policies=[...Object.keys(modes),...controls];
const active=new Set(['guard','learn','fixed','stream','joint']);
const scopes=['a','b'];
const byRole=fn=>Object.fromEntries(scopes.map((s,i)=>[s,fn(s,i)]));
const sum=values=>values.reduce((s,x)=>s+x,0);
const add=(rows,key)=>sum(rows.map(r=>r[key]));
const round=x=>Number(x.toFixed(6));
const verifyNear=(a,b,tol=1e-12)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<tol,a+' vs '+b);
const keys=(object,names)=>assert.deepEqual(Object.keys(object).sort(),[...names].sort());
// Use tenths throughout the cost calculation. Charge failed tasks as well.
const net=(goals,reads,n)=>(100*goals-(2+1+10+4)*n-5*(n-goals)-4*reads)/10;
const expected=p=>10*p-.2-.1-1-.4-.5*(1-p);
const laws=byRole(s=>independentActionLaw(scopes,s));
const draws=Object.fromEntries(['train','eval'].map(phase=>[phase,Array.from({length:phase==='train'?32:36},
  (_,i)=>createHash('sha256').update('paired-horizon.v1/-1/'+phase+'-'+i+'/action').digest().readUIntBE(0,6))]));
// A non-greedy policy may pass its independently reconstructed preference.
// Never derive the preference from the action draw or behavior probability.
export function verifyAction(cell,phase,i,forecast,preferred){
  assert.ok((phase==='train'||phase==='eval')&&Number.isInteger(i)&&i>=0&&i<draws[phase].length);
  assert.ok(Array.isArray(cell)&&cell.length===6);
  const [a,b,action,read,probability,draw]=cell;
  for(const p of [a,b])assert.ok(Number.isFinite(p)&&p>=0&&p<=1);
  verifyNear(a,forecast.a);
  verifyNear(b,forecast.b);
  if(preferred===undefined){
    preferred=expected(forecast.b)>expected(forecast.a)?'b':'a';
    assert.equal(preferred,expected(b)>expected(a)?'b':'a');
  }
  assert.ok(scopes.includes(preferred));
  const law=laws[preferred];
  assert.equal(probability,law.probabilities.a);
  assert.equal(draw,draws[phase][i]);
  assert.equal(action,draw<law.thresholds.a?'a':'b');
  assert.ok(['a','b','-'].includes(read));
  return {action,read,prediction:action==='a'?a:b};
}

// Baselines share a 12-state belief over the two labels and three transition
// kernels. Rebuild both pre-action forecasts even for the unexecuted role.
const uniform=()=>Array(12).fill(1/12);
const keep=2**(-1/4);
const transitions=uniform().map((_,i)=>uniform().map((_,j)=>{
  const regime=Math.floor(j/4);
  const flips=Number(!!((i^j)&1))+Number(!!((i^j)&2));
  const probability=(1-keep)/3+keep*Number(Math.floor(i/4)===regime);
  const emission=regime===0?Number(!flips):regime===1?keep**(2-flips)*(1-keep)**flips:[keep,0,1-keep][flips];
  return probability*emission;
}));
const advance=mass=>mass.map((_,j)=>sum(mass.map((p,i)=>p*transitions[i][j])));
const forecast=(mass,seen)=>byRole((s,k)=>(1+seen)/(2+seen)*sum(mass.filter((_,i)=>i&(2>>k))));
function update(mass,action,goal,shuffle=false){
  const bit=2>>(Number(action==='b')^Number(shuffle));
  const selected=mass.map((p,i)=>Number(!!(i&bit))===goal?p:0);
  const z=sum(selected);
  assert.ok(z>0);
  return selected.map(p=>p/z);
}
const bitAt=(row,phase,s,i)=>Number(row[phase+s.toUpperCase()][i]);
export function train(row,tape){
  for(const s of ['trainA','trainB'])assert.ok(typeof row[s]==='string'&&/^[01]{32}$/.test(row[s]));
  assert.equal(tape.length,32);
  const labels=byRole(()=>Array(32).fill(null));
  let mass=uniform(),goals=0;
  for(const [i,cell] of tape.entries()){
    const {action,read}=verifyAction(cell,'train',i,forecast(mass,i));
    assert.equal(read,'-');
    const y=bitAt(row,'train',action,i);
    goals+=y;
    labels[action][i]=Boolean(y);
    mass=advance(update(mass,action,y));
  }
  return {mass,labels,trainGoals:goals,trainNet:net(goals,0,32)};
}

const changes=byRole(()=>Array(32).fill(true));
function model(mode,training,history){
  return byRole(s=>{
    if(mode==='reliableSource')return fitReliability(training[s],[]);
    if(mode==='stream')return fitStream(training[s],history[s]);
    if(mode==='joint')return {...fitStream(training[s],history[s]),reliability:[1]};
    return fitReliability(training[s],history[s]);
  });
}
function checkReview(record,i,offer){
  const {returns,guard}=offer;
  keys(record,['i','nominal','returns','deltas']);
  assert.equal(record.i,i);
  assert.equal(record.nominal,guard.nominal);
  const choices=Object.keys(returns);
  keys(record.returns,choices);
  keys(record.deltas,choices);
  for(const key of choices){
    verifyNear(record.returns[key],returns[key],1e-9);
    const deltas=record.deltas[key];
    assert.ok(Array.isArray(deltas)&&deltas.length===9);
    for(const [j,delta] of deltas.entries())verifyNear(delta,guard.deltas[key][j],1e-9);
  }
  // Near-equal numbers must still preserve the recorded decision boundary.
  const choose=options=>{
    const best=Math.max(...options.map(k=>record.returns[k]));
    return options.find(k=>best-record.returns[k]<=1e-10);
  };
  assert.equal(choose(choices),record.nominal);
  const admissible=choices.filter(k=>k==='none'||(record.returns[k]-record.returns.none>1e-10&&
    record.deltas[k].every(d=>d>1e-10)));
  assert.equal(choose(admissible),offer.selected);
}
function account(groups,guard){
  const goals=add(groups,'goals'),reads=add(groups,'reads');
  return {goals,reads,net:net(goals,reads,3*groups.length),
    ...(guard?{enabled:add(groups,'enabled'),blocked:add(groups,'blocked')}:{})};
}
function reconstruct(row,source,policy,tape,reviews){
  const mode=modes[policy],guard=policy==='guard';
  assert.equal(tape.length,36);
  if(guard)assert.ok(Array.isArray(reviews));
  else assert.equal(reviews,undefined);
  const past=byRole(()=>[]),groups=[];
  let mass=source.mass,brier=0,reviewIndex=0;
  for(let episode=0;episode<12;episode++){
    const profile=mode&&model(mode,source.labels,past);
    const masks=byRole(()=>'');
    let goals=0,reads=0,blocked=0,enabled=0;
    for(let tick=0;tick<3;tick++){
      const i=3*episode+tick;
      let prior,query='-';
      if(mode){
        const input={scopes,profile,masks,tick,reads:1-reads,changes,
          renewal:{episode,episodes:12,mode,belief:{a:1,b:1}}};
        const {validity}=renewalForecast(input);
        prior=byRole(s=>33/34*validity[s]);
        if(active.has(policy)&&tick<2&&!reads){
          const offer=priceRenewal(input);
          if(offer.selected!=='none')query=offer.selected.slice(8);
          if(guard&&offer.guard.nominal!=='none'){
            checkReview(reviews[reviewIndex++],i,offer);
            if(query==='-')blocked++;
            else enabled++;
          }
        }
      }else prior=policy==='reset'?forecast(uniform(),0):forecast(mass,32);
      const {action,read,prediction}=verifyAction(tape[i],'eval',i,prior);
      assert.equal(read,query);
      // Release only labels earned by the action and matching paid inspection.
      const y=bitAt(row,'eval',action,i);
      goals+=y;
      brier+=(prediction-y)**2;
      if(read!=='-')reads++;
      if(mode)for(const s of scopes)masks[s]+=s===action||s===read?bitAt(row,'eval',s,i):'?';
      else if(policy==='full'||policy==='shuffled')mass=advance(update(mass,action,y,policy==='shuffled'));
    }
    if(mode)for(const s of scopes)past[s].push(masks[s]);
    assert.ok(reads<=1);
    if(guard)assert.equal(reads,enabled);
    groups.push({goals,reads,...(guard?{blocked,enabled}:{})});
  }
  if(guard)assert.equal(reviewIndex,reviews.length);
  const {trainGoals,trainNet}=source;
  const score=account(groups,guard);
  return {trainGoals,trainNet,...score,brier:round(brier/36),total:round(trainNet+score.net),groups,squaredError:brier};
}

// A tape-only simulation makes no score claims. Require the same transition
// matrix, locked action law, original predictions and zero inspection access.
export function scoreControl(row,source,policy,tape){
  assert.ok(controls.includes(policy)&&Array.isArray(tape));
  for(const s of ['evalA','evalB'])assert.ok(typeof row[s]==='string'&&/^[01]{36}$/.test(row[s]));
  return reconstruct(row,source,policy,tape,undefined);
}

function evaluate(row,source,policy,logged){
  const {tape,reviews,...claims}=logged;
  const score=reconstruct(row,source,policy,tape,reviews);
  const {squaredError,...recomputed}=score;
  assert.deepEqual(claims,recomputed);
  return score;
}

function review(trial,panel,rows){
  const {design,runs,totals,contrasts}=trial;
  assert.equal(design.panel,panel);
  assert.equal(design.panelSha256,panelSha256);
  assert.equal(design.kind,'synthetic-mechanism-holdout');
  assert.equal(design.identifiableCausalEffect,false);
  assert.equal(design.independentRows,false);
  assert.equal(design.primary,'guard minus oldPassive, verified evaluation work credits, equal ordinary training');
  assert.deepEqual(design.comparisons,comparisons);
  assert.deepEqual(runs.map(r=>r.id),rows.map(row=>row.id));
  const scores=runs.map(({training,scores},index)=>{
    const row=rows[index];
    keys(scores,policies);
    const source=train(row,training);
    return Object.fromEntries(policies.map(policy=>{
      try{return [policy,evaluate(row,source,policy,scores[policy])];}
      catch(error){throw new Error('Failed trial '+panel+' '+row.id+' '+policy,{cause:error});}
    }));
  });
  const verified={},priorBrier={};
  for(const policy of policies){
    const data=scores.map(s=>s[policy]);
    const trainGoals=add(data,'trainGoals'),trainNet=net(trainGoals,0,32*data.length);
    const result=account(data.flatMap(d=>d.groups),policy==='guard');
    const periods=[0,4,8].map(g=>account(data.flatMap(d=>d.groups.slice(g,g+4)),policy==='guard'));
    verified[policy]={trainGoals,trainNet,...result,total:round(trainNet+result.net),periods};
    priorBrier[policy]=round(add(data,'squaredError')/(36*data.length));
  }
  assert.deepEqual(totals,verified);
  const deltas=Object.fromEntries(Object.entries(comparisons).map(([key,[a,b]])=>
    [key,round(verified[a].net-verified[b].net)]));
  assert.deepEqual(contrasts,deltas);
  const {blocked,enabled}=verified.guard;
  return {panel,trajectories:rows.length*policies.length,trainingTasks:rows.length*32,
    evaluationTasks:rows.length*policies.length*36,guard:{blocked,enabled},contrasts:deltas,priorBrier};
}

function selfTest(trial,rows){
  const proposals=t=>t.runs.find(r=>r.scores.guard.reviews.length).scores.guard.reviews;
  const corrupt=[
    t=>t.design.panelSha256='0'.repeat(64),
    t=>t.design.comparisons.primary.reverse(),
    t=>t.runs[0].training[0][0]=.5,
    t=>t.runs[0].training[0][3]='a',
    t=>t.runs[0].scores.guard.tape[0][1]=.1,
    t=>t.runs[0].scores.guard.tape[0][2]='b',
    t=>t.runs[0].scores.guard.tape[0][4]=.95,
    t=>t.runs[0].scores.guard.tape[0][5]++,
    t=>t.runs[0].scores.guard.tape.pop(),
    t=>t.runs[0].scores.guard.groups[0].blocked++,
    t=>proposals(t).shift(),
    t=>proposals(t)[0].deltas[proposals(t)[0].nominal][0]+=.2,
    t=>proposals(t)[0].nominal='none',
    t=>t.runs[0].scores.learn.brier=0,
    t=>t.runs[0].scores.passive.tape[1][3]='b',
    t=>t.runs[0].scores.fixed.groups[0].goals++,
    t=>t.runs[0].scores.oldPassive.trainNet++,
    t=>t.totals.shuffled.periods[2].goals++,
    t=>t.totals.static.total++,
    t=>t.contrasts.primary++,
  ];
  for(const [index,edit] of corrupt.entries()){
    const altered=structuredClone(trial);
    edit(altered);
    assert.throws(()=>review(altered,1,rows),'accepted mutation '+index);
  }
  return corrupt.length;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const tasks=readFileSync(new URL('panel.json',root));
  assert.equal(createHash('sha256').update(tasks).digest('hex'),panelSha256);
  const {panels}=JSON.parse(tasks);
  assert.deepEqual(panels.map(p=>p.length),[8,8]);
  const trials=[1,2].map(i=>JSON.parse(readFileSync(new URL('trial-'+i+'.json',root),'utf8')));
  const results=trials.map((trial,i)=>review(trial,i+1,panels[i]));
  const mutations=process.argv.includes('--self-test')?selfTest(trials[0],panels[0]):undefined;
  console.log(JSON.stringify({status:'PASS',panelSha256,policies:policies.length,results,
    syntheticOnly:true,automaticPromotion:false,mutations},null,2));
}
