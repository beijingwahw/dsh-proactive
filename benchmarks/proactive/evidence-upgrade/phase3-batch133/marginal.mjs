// Enumerate both role assignments and all action cells of ONE purchase.
// Unaffected past/future tasks and random numbers remain fixed. Different
// marginal days overlap and their effects must not be added as a joint policy.
import {simulate,cases,paths,read} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const grid=2**48,lo=Math.floor(grid/20),hi=Math.floor(19*grid/20);
const all=65535;
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-9);
const out={postHoc:true,native:false,integrate:'current role and native action, other draws fixed'};
for(const mode of ['minimax','adapt']){
  const rows=[],pooled={},bySource={};
  const logged=JSON.parse(read('./credit.json')).steps.filter(r=>r.mode===mode&&r.direction==='leaveOneOut');
  for(const [i,c] of cases.entries()){
    const {source}=paths[i];
    for(let j=0;j<16;j++){
      const day=4*j,mask=all^(1<<j),draws=c.draws.slice(32).map(x=>x[1]);
      const outcomes=c.values[32+day].map(v=>Number(0<=v&&v<=1000));
      const run=(mask,stage,coins=c.coins,tape=draws)=>{
        const detail={day,mask,stage,days:[]};
        const {hits}=simulate(i,mode,coins,tape,false,0,null,detail);
        const d=detail.days[day];
        const next=detail.days.slice(day+1,day+4).reduce((s,w)=>s+w.hit,0);
        return {hits,now:d.hit,next,...d};
      };
      const base=run(mask,2);
      const recorded=logged[16*i+j];
      assert.deepEqual([c.key,day,mask],[recorded.key,recorded.day,recorded.mask]);
      assert.equal(run(all,2).hits-base.hits,recorded.total);
      const row={direct:0,action:0,label:0,score:0,next:0,total:0};
      let prob=0;
      for(const first of [0,1]){
        const coins=c.coins.slice();coins[j]=first*grid/2;
        for(const [a,b] of [[0,lo],[lo,hi],[hi,grid]]){
          const tape=draws.slice();tape[day]=a;
          const p=(b-a)/(2*grid);
          prob+=p;
          const skip=run(mask,2,coins,tape),act=run(all,0,coins,tape),
            pair=run(all,1,coins,tape),full=mode==='adapt'?pair:run(all,2,coins,tape);
          assert.equal(full.rank,base.rank);
          assert.equal(skip.first,base.rank);
          assert.equal(skip.chosen,base.rank^Number(a>=hi));
          assert.equal(full.chosen,first^Number(a>=(outcomes[first]?hi:lo)));
          assert.equal(act.chosen,full.chosen);
          assert.equal(pair.chosen,full.chosen);
          const now=full.now-skip.now;
          row.direct+=p*now;
          row.action+=p*(act.hits-skip.hits-now);
          row.label+=p*(pair.hits-act.hits);
          row.score+=p*(full.hits-pair.hits);
          row.total+=p*(full.hits-skip.hits);
          row.next+=p*(full.next-skip.next);
        }
      }
      near(prob,1);
      near(row.direct+row.action+row.label+row.score,row.total);
      const ref=outcomes[base.rank]*hi/grid+outcomes[1-base.rank]*(1-hi/grid);
      const bought=outcomes[0]===outcomes[1]?outcomes[0]:(hi+grid-lo)/(2*grid);
      near(row.direct,bought-ref);
      row.later=row.total-row.direct;
      row.net=10.5*row.total-.4;
      row.positive=Number(row.net>1e-10);
      row.negative=Number(row.net< -1e-10);
      rows.push({key:c.key,source,day,...row});
      for(const a of [pooled,bySource[source]??={}])for(const [k,v] of Object.entries(row))a[k]=(a[k]??0)+v;
    }
  }
  const mean=(x,n)=>Object.fromEntries(Object.entries(x).map(([k,v])=>[k,Number((v/n).toFixed(9))]));
  assert.equal(rows.length,192);
  out[mode]={mean:mean(pooled,192),bySource:Object.fromEntries(Object.entries(bySource).map(([k,v])=>[k,mean(v,64)])),rows};
  console.log(mode,out[mode].mean);
}
if(process.argv[2]==='--record')writeFileSync(new URL('./marginal.json',import.meta.url),JSON.stringify(out,null,2),{flag:'wx'});
else assert.deepEqual(out,JSON.parse(read('./marginal.json')));
