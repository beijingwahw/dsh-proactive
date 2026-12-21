// Exploratory, post-registration sensitivity only. Vary the training and
// deployment action tapes. Review and free share every training action.
// No hidden outcome is passed to reviewPlan. Integrate only locked ranks.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {reviewPlan} from '../../../../src/runtime/file-paired-review.ts';
import {FILE_ACTION_GRID as G,fileActionDistribution} from '../../../../src/runtime/file-action-sampling.ts';
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const data=read('inputs.json'),scores=read('scores.json');
const shift=read('shift.json');
const seed='b146-training-sensitivity-v1',repetitions=128;
const H=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const cells=[];
for(let i=1;i<10;i+=2)for(let j=1;j<10;j+=2)for(const r of [-1,0,1]){
  const xy=r===0?4*i*j:i*j+30*(r===1?Math.min(i,j):Math.max(0,i+j-10));
  cells.push([400-40*i-40*j+xy,40*j-xy,40*i-xy,xy].map(x=>x/400));
}
function adapt(facts,labels,targets,draws,expected){
  const m=cells.map(()=>1/75);
  function update(role,y,other){
    let s=0;
    for(let j=0;j<75;j++){
      const q=cells[j],p=q[2-role]+q[3];
      const likelihood=other===undefined?(y?p:1-p):q[role?2*other+Number(y):2*y+Number(other)];
      s+=(m[j]*=likelihood);
    }
    for(let j=0;j<75;j++)m[j]/=s;
  }
  const revealed=new Map(labels.map(r=>[r.index,r.hit]));
  facts.forEach(({role,hit},i)=>update(role,hit,revealed.get(i)));
  let hits=0;
  for(let i=32;i<96;i++){
    let d=0;
    for(let j=0;j<75;j++)d+=m[j]*(cells[j][1]-cells[j][2]);
    const rank=Number(d>1e-12);
    if(i===32)assert.equal(rank,expected);
    const k=draws[i]<G*H?rank:1-rank;
    const hit=targets[i][k];
    hits+=Number(hit);
    update(k,hit);
  }
  return 10.5*hits-2.2*64-.4*labels.length;
}

function run(y,order,draws){
  const facts=order.slice(0,32).map((j,i)=>{
    const role=draws[i]<G*H?j:1-j;
    return {id:String(i),role,hit:y[i][role]};
  });
  const labels=[];
  const free=reviewPlan(facts,labels);
  let paid=free;
  while(paid.selected!==null){
    const index=paid.selected;
    labels.push({index,hit:y[index][1-facts[index].role]});
    paid=reviewPlan(facts,labels);
  }
  const deploy=(rank,reads)=>10.5*y.slice(32).reduce((s,v)=>s+H*v[rank]+(1-H)*v[1-rank],0)-2.2*64-.4*reads;
  return {
    paid:deploy(paid.rank,labels.length),free:deploy(free.rank,0),
    onlinePaid:adapt(facts,labels,y,draws,paid.rank),onlineFree:adapt(facts,[],y,draws,free.rank),
    static:deploy(0,0),reads:labels.length,changed:Number(free.rank!==paid.rank)
  };
}
const mean=xs=>xs.reduce((s,x)=>s+x,0)/xs.length;
const summary=trials=>Object.fromEntries(Object.keys(trials[0]).map(k=>[k,mean(trials.map(t=>t[k]))]));
const compare=x=>({locked:x.paid-x.free,online:x.onlinePaid-x.onlineFree,
  freeHistory:x.free-x.static,reads:x.reads,changed:x.changed});
const output=[];
for(const source of data.eligible){
  const rows=scores.series.filter(s=>s.source===source);
  const targets=rows.map(row=>{
    const c=data.cases.find(x=>x.key===row.key),y=c.values.map(v=>v.map(x=>x>=0&&x<=1000));
    const check=run(y,c.swaps,c.draws.map(x=>x[1]));
    assert.equal(check.reads,row.scores.review.reads);
    assert.ok(Math.abs(check.paid-row.scores.review.integrated)<1e-9);
    assert.ok(Math.abs(check.free-row.scores.free.integrated)<1e-9);
    assert.ok(Math.abs(check.onlinePaid-row.scores.online.net)<1e-9);
    assert.ok(Math.abs(check.onlineFree-shift.rows[source].find(r=>r.key===row.key).onlineFree)<1e-9);
    return y;
  });
  assert.deepEqual(targets[0],targets[2]);assert.deepEqual(targets[1],targets[3]);
  const trials=[];
  for(let n=0;n<repetitions;n++){
    const tape=createHash('shake256',{outputLength:608}).update(JSON.stringify([seed,source,n])).digest();
    const order=Array.from({length:32},(_,i)=>tape[i]%2);
    const draws=Array.from({length:96},(_,i)=>tape.readUIntBE(32+i*6,6));
    trials.push(summary([run(targets[0],order,draws),run(targets[1],order,draws)]));
  }
  const overall=summary(trials);
  output.push({source,means:overall,gains:compare(overall),trials});
}
const pooled=summary(output.map(x=>x.gains));
const omit=output.map(x=>({source:x.source,...summary(output.filter(r=>r!==x).map(r=>r.gains))}));
const result={seed,repetitions,kind:'post hoc, locked draws integrated and online actions sampled',pooled,omit,output};
if(process.argv[2]==='--record')writeFileSync(new URL('sensitivity.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(result,read('sensitivity.json'));
console.log(JSON.stringify({pooled,bySource:output.map(({source,gains})=>[source,gains])}));
