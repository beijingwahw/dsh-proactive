// Conditional on the archived training run. Compare entire policies, not IPS.
import {planRobust} from '../../../../src/runtime/file-paired-robust.ts';
import {planHorizon} from '../../../../src/runtime/file-paired-horizon.ts';
import {RetentionFilter} from '../../../../src/runtime/file-paired-retention.ts';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';

const read=p=>readFileSync(new URL(p,import.meta.url));
const {cases,arms}=JSON.parse(read('inputs.json'));
const protocol=JSON.parse(read('protocol.json'));
const seed='b145-evaluation-sensitivity-1',grid=2**48,H=Math.floor(grid*19/20),L=Math.floor(grid/20);
const worlds=[];
for(let i=1;i<10;i+=2)for(let j=1;j<10;j+=2)for(const s of [-1,0,1]){
  const xy=s===0?4*i*j:i*j+30*(s===1?Math.min(i,j):Math.max(0,i+j-10));
  worlds.push([400-40*i-40*j+xy,40*j-xy,40*i-xy,xy].map(x=>x/400));
}
function simulate(mode,c,first,coins,draws,native){
  const locked=['static','frozen','reset'].includes(mode);
  const filter=new RetentionFilter(locked?mode:'adapt',worlds,first.weights);
  const ref=Number(first.anchor[1]>first.anchor[2]+1e-12);
  const cfg={...first.cfg,coins};
  let hits=0,reads=0,unpaid=0;
  for(let i=32;i<96;i++){
    const world=filter.plan(ref,null);
    const plan=i%4?null:(cfg.rule==='paired-robust.v1'?planRobust:planHorizon)(cfg,i,filter,world);
    const k=plan?.first??world.preferred,paid=plan?.read??false;
    const y=c.values[i].map(x=>0<=x&&x<=1000);
    const picked=draws[i-32]<(paid&&!y[k]?L:H)?k:1-k;
    const labels=[null,null];
    if(!locked){
      if(!paid||mode!=='masked')labels[picked]=y[picked];
      if(paid)labels[k]=y[k];
      if(mode==='shuffle'&&c.swaps[i])labels.reverse();
      filter.observe(labels);
    }
    if(native){
      const w=native.windows[i],a=JSON.parse(w.receipt);
      assert.equal(a.enable,paid);
      assert.equal(a.ordered[0],'s'+k);
      assert.equal(w.saved.records[0].decision.chosenModel,'s'+picked);
      assert.deepEqual(labels,w.result.labels);
      if(plan)assert.deepEqual(plan.parts,a.acquisition.parts);
      if(!locked)filter.snapshot().probabilities.forEach((p,j)=>assert.ok(Math.abs(p-w.result.retained.probabilities[j])<1e-10));
    }
    hits+=Number(y[picked]);reads+=Number(paid);
    if(i%4)unpaid+=Number(y[picked]);
  }
  return {hits,reads,unpaid};
}

const trials=Array.from({length:16},()=>Object.fromEntries(arms.map(k=>[k,{hits:0,unpaid:0,reads:0}])));
for(const c of cases){
  const {source,repeat}=protocol.cases.find(x=>x.key===c.key);
  for(const mode of arms){
    const t=JSON.parse(gunzipSync(read('traces/'+c.key+'-'+mode+'.json.gz')));
    const first=t.checkpoints[0];
    assert.equal(first.cursor,32);
    simulate(mode,c,first,c.coins,c.draws.slice(32).map(x=>x[1]),t);
    for(const [rep,trial] of trials.entries()){
      const raw=createHash('shake256',{outputLength:480}).update(JSON.stringify([seed,rep,source,repeat])).digest();
      const tape=Array.from({length:80},(_,j)=>raw.readUIntBE(j*6,6));
      const s=simulate(mode,c,first,tape.slice(0,16),tape.slice(16));
      for(const k of Object.keys(s))trial[mode][k]+=s[k];
    }
  }
}
for(const trial of trials)for(const s of Object.values(trial)){
  s.logicalNet=(105*s.hits-22*64*cases.length-4*s.reads)/10;
}
const pairs={};
for(const k of arms.slice(1)){
  const row=pairs[k]={};
  for(const key of ['unpaid','logicalNet']){
    const diffs=trials.map(t=>Math.round(10*(t.full[key]-t[k][key]))/10);
    row[key]={mean:diffs.reduce((a,b)=>a+b,0)/16,win:diffs.filter(x=>x>0).length,
      loss:diffs.filter(x=>x<0).length,tie:diffs.filter(x=>x===0).length};
  }
}
const result={seed,trainingFixed:true,nativeCostClaimed:false,trials,pairs};
if(process.argv[2]==='--record')writeFileSync(new URL('sensitivity.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(JSON.parse(read('sensitivity.json')),result);
console.log(JSON.stringify(pairs));
