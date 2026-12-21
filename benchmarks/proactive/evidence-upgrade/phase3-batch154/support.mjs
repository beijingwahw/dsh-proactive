// Only the logged allocation, normal evidence and realized outcomes are used.
// Target policies must run on direct labels alone. Do not pass hidden files,
// alternative native traces or per-arm values to this calculation.
import {InspectionAllocation,selectInspection} from '../../../../src/runtime/file-inspection-allocation.ts';
import {importanceWeights} from '../../../../src/core/off-policy-evaluation.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
const G=2**48,H=Math.floor(19*G/20),L=Math.floor(G/20);
function diagnostics(rows){
  const n=rows[0].behavior.length;
  for(const x of rows){
    for(const law of [x.behavior,x.target]){
      assert.ok(Array.isArray(law)&&law.length===n);
      assert.ok(Array.from(law).every(p=>p===0||p===1));
      assert.equal(law.reduce((a,b)=>a+b,0),1);
    }
    assert.equal(x.behavior[x.action],1);
    assert.ok(Number.isFinite(x.reward)&&x.reward>=-.4&&x.reward<=10.1);
  }
  const policy=k=>({numActions:n,prob:(s,a)=>rows[s][k][a]});
  // Unique integer states index exact decision contexts, recoverable via
  // contextKey. No pooling by source, phase or posterior similarity.
  const episodes=rows.map(({action,reward},i)=>({states:[i,rows.length],actions:[action],rewards:[reward]}));
  const missing=rows.filter(r=>r.target.some((v,j)=>v>0&&r.behavior[j]===0)).length;
  const w=rows.map(r=>r.target[r.action]/r.behavior[r.action]);
  const f=()=>importanceWeights(episodes,policy('target'),policy('behavior'));
  if(missing)assert.throws(f,/support/);
  else assert.deepEqual(f().map(x=>x.trajectory),w);
  const sum=w.reduce((a,b)=>a+b,0),ss=w.reduce((a,b)=>a+b*b,0);
  return {missing,weight:sum,maximum:Math.max(...w),ess:ss?sum*sum/ss:0,
    ips:missing?null:rows.reduce((s,r,i)=>s+w[i]*r.reward,0)/rows.length};
}
function analyze(log,target){
  const rows=[];
  for(let k=0;k<4;k++){
    const t=JSON.parse(gunzipSync(readFileSync(new URL('traces/'+k+'-'+log+'.json.gz',import.meta.url))));
    assert.ok(['marginal','blind','round','free'].includes(target));
    const m=new InspectionAllocation(prior,'free',t.cfg.streams.length);
    for(const day of t.days){
      const {key,plan:a}=JSON.parse(day.admission),b=m.plan(a.orders);
      assert.deepEqual(b.direct,a.direct);
      assert.deepEqual(b.candidates,a.candidates);
      const evidence=day.state.evidence;
      const draws=day.windows.map(w=>w.fact.draw);
      const direct=evidence.map((e,j)=>{
        const chosen=a.quotes[j].first^Number(draws[j]>=H);
        assert.equal(e.role,chosen);
        return {chosen,hit:e.hit,inspected:null,draw:draws[j]};
      });
      if(a.index>=32){
        const paid=a.selected!==null,action=paid?1+a.selected:0;
        const reward=paid?10.5*Number(evidence[a.selected].disclosed===true)-.4:0;
        const offset=(a.index-32)%b.quotes.length;
        const horizon=target==='blind'?Math.min(4,95-a.index):0;
        const j=target==='free'?null:target==='round'?offset:selectInspection(b.quotes,offset,horizon).winner;
        const targetLaw=b.candidates.map((_,k)=>Number(k===(j===null?0:j+1)));
        // Unobserved alternatives can rescue precisely when the reference
        // failed on a middle draw. We do not know the other file then.
        const uncertain=j!==null&&j!==a.selected&&draws[j]>=L&&draws[j]<H&&!direct[j].hit;
        const lower=j===a.selected?reward:j===null?0:-.4;
        rows.push({panel:k,index:a.index,contextKey:key,action,behavior:a.probabilities,target:targetLaw,
          reward,lower,upper:uncertain?10.1:lower});
      }
      // This state uses the observed reference labels alone. No synthetic
      // action or invented outcome is needed for the unsupported alternative.
      const v=m.settle(direct);
      assert.deepEqual(v.direct,day.state.direct);
    }
  }
  const sum=key=>Math.round(rows.reduce((s,r)=>s+r[key],0)*10)/10;
  const result={log,target,...diagnostics(rows),count:rows.length,reward:sum('reward'),
    lower:sum('lower'),upper:sum('upper'),unknown:rows.filter(r=>r.lower!==r.upper).length};
  assert.throws(()=>diagnostics([{...rows[0],behavior:null}]));
  assert.throws(()=>diagnostics([{...rows[0],reward:-2.6}]));
  console.log(log,target,result.missing,result.ess,result.unknown,result.lower,result.upper);
  return {...result,rows};
}
const study=[['myopic','marginal'],['full','blind'],['full','round'],['full','free'],['marginal','marginal']].map(x=>analyze(...x));
const url=new URL('support.json',import.meta.url);
if(process.argv[2]==='--record')writeFileSync(url,JSON.stringify(study),{flag:'wx'});
else assert.deepEqual(JSON.parse(readFileSync(url)),study);
