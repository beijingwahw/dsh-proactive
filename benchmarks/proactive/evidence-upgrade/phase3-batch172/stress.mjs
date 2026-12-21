// Brute force: replay the observed actions as well as both alternatives
// over every 2-bit truth pair, dropping worlds inconsistent with receipts.
import { strict as assert } from 'node:assert';
import { excursionInterval } from '../../../../src/runtime/file-inspection-excursion.ts';
import { sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
const grid=2**48;
const lo=Math.floor(grid/20),hi=Math.floor(19*grid/20);
const draws=[lo-1,lo,hi-1,hi];
const rows=[[.01,.01,.31,.01],[.01,.21,.01,.01],[.1,.1,.1,.1],[.005,.005,.005,.005]];
const truth=[[false,false],[false,true],[true,false],[true,true]];
function run(z,a,u){
  const order=[a%2,1-a%2];
  const inspected=a>=2?z[order[0]]:null;
  const pick=sampleFileAction(order.map(String),String(order[Number(inspected===false)]),u);
  const chosen=Number(pick.chosen);
  const fact={draw:u,chosen,hit:z[chosen],inspected};
  return {fact,r:(z[chosen]?83:-22)-4*Number(a>=2)};
}
function same(x,y){return x.hit===y.hit && x.inspected===y.inspected && x.chosen===y.chosen;}
const branches=new Map();
function next(a,f){
  const key=JSON.stringify([a,f]);
  if(!branches.has(key)){
    const q=[0,0,0,0];
    for(const [k,z] of truth.entries())if(same(run(z,a,f.draw).fact,f))
      rows[k].forEach((p,j)=>q[j]+=p);
    branches.set(key,Number(q[1]>q[2]+1e-12));
  }
  return branches.get(key);
}
let paths=0,sharp=0;
for(const u of draws)for(const v of draws)for(const d of [0,1,2,3])for(const p of [0,1,2,3]){
  if(d===p)continue;
  const worlds=[];
  for(const z of truth)for(const y of truth){
    const paths=[d,p].map(a=>{
      const first=run(z,a,u);
      const action=next(a,first.fact);
      const last=run(y,action,v);
      return {first,last,action};
    });
    const x=paths[1].first.r-paths[0].first.r,y2=paths[1].last.r-paths[0].last.r;
    worlds.push({paths,now:x,later:y2,total:x+y2});
  }
  for(const [arm,a] of [d,p].entries())for(const r of worlds){
    const {first,last,action}=r.paths[arm];
    const pool=worlds.filter(({paths:q})=>same(first.fact,q[arm].first.fact)&&same(last.fact,q[arm].last.fact));
    const proof=excursionInterval({direct:[d],paired:[p],tables:[rows],chosen:[a],facts:[first.fact]},[action],[last.fact]);
    for(const k of ['now','later','total']){
      const vals=pool.map(t=>t[k]);
      assert.deepEqual(proof[k],{lower:Math.min(...vals),upper:Math.max(...vals)});
    }
    assert.equal(proof.streams[0].worlds,pool.length);
    if(proof.total.lower>proof.now.lower+proof.later.lower ||
       proof.total.upper<proof.now.upper+proof.later.upper)sharp++;
    paths++;
  }
}
assert.equal(paths,6144);
assert.ok(sharp>0);
console.log({paths,sharp});
