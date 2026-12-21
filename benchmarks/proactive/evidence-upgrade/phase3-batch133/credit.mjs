// Post-hoc fixed-file experiment. No identification from partial logs.
// Add one scheduled purchase to a subset and decompose its contribution
// by replaying the rest of the trajectory with identical future draws.
import {simulate,cases,paths,read} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const out={postHoc:true,source:'fixed file outcomes',native:false,steps:[]};
const all=65535,grid=2**48,hi=Math.floor(.95*grid);
const zeros=()=>({direct:0,action:0,label:0,score:0,total:0,credits:0,inspected:0});
for(const mode of ['minimax','adapt']){
  const baseline=mode==='adapt'?'adaptNone':'noRead';
  const byOrder={};
  for(const direction of ['forward','reverse','leaveOneOut']){
    const pooled=zeros(),bySource={};
    for(const [i,c] of cases.entries()){
      const path=paths[i],source=path.source;
      const by=bySource[source]??=zeros();
      const draws=c.draws.slice(32).map(x=>x[1]);
      function run(mask,day=-1,stage=2){
        const detail={mask,day,stage,days:[]};
        const {hits}=simulate(i,mode,c.coins,draws,false,0,null,detail);
        return {hits,days:detail.days};
      }
      const paid=run(all),none=run(0);
      for(const [k,t] of [[mode,paid],[baseline,none]]){
        const saved=path.scores[k];
        assert.equal(t.hits,saved.eval.hits);
        assert.deepEqual(t.days.map(d=>[d.first,+d.paid,d.chosen,d.hit]),saved.path.slice(32).map(x=>x.slice(0,4)));
      }
      let mask=0,sum=0;
      for(let step=0;step<16;step++){
        const j=direction==='reverse'?15-step:step,day=4*j;
        if(direction==='leaveOneOut')mask=all^(1<<j);
        const next=mask|(1<<j);
        const skip=run(mask),act=run(next,day,0),pair=run(next,day,1),full=run(next);
        assert.deepEqual(skip.days.slice(0,day),full.days.slice(0,day));
        assert.equal(skip.days[day].rank,full.days[day].rank);
        assert.equal(skip.days[day].chosen,full.days[day].rank^Number(draws[day]>=hi));
        assert.deepEqual(act.days.slice(0,day+1),full.days.slice(0,day+1));
        assert.deepEqual(pair.days.slice(0,day+1),full.days.slice(0,day+1));
        const direct=full.days[day].hit-skip.days[day].hit;
        const total=full.hits-skip.hits;
        const action=act.hits-skip.hits-direct;
        const label=pair.hits-act.hits,score=full.hits-pair.hits;
        const inspected=Number(full.days[day].first!==full.days[day].chosen);
        if(!inspected)assert.deepEqual(act,pair);
        if(mode==='adapt')assert.deepEqual(pair,full);
        assert.equal(total,direct+action+label+score);
        const effect={direct,action,label,score,total,credits:10.5*total-.4,inspected};
        for(const k of Object.keys(effect)){
          pooled[k]+=effect[k];by[k]+=effect[k];
        }
        out.steps.push({mode,direction,key:c.key,source,day,mask,...effect});
        sum+=total;
        mask=next;
      }
      if(direction!=='leaveOneOut')assert.equal(sum,paid.hits-none.hits);
    }
    const round=row=>{row.credits=Number(row.credits.toFixed(1));};
    round(pooled);
    Object.values(bySource).forEach(round);
    byOrder[direction]={pooled,bySource};
    console.log(mode,direction,JSON.stringify(pooled));
  }
  assert.equal(byOrder.forward.pooled.total,byOrder.reverse.pooled.total);
  out[mode]=byOrder;
}
if(process.argv[2]==='--record')writeFileSync(new URL('./credit.json',import.meta.url),JSON.stringify(out,null,2),{flag:'wx'});
else assert.deepEqual(out,JSON.parse(read('./credit.json')));
