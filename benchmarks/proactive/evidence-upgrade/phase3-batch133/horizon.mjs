// Fixed-budget information ablations. Restore the same history through
// each inspection, change only which evidence is retained there and
// integrate its two possible role coins and the exact native choice law.
// Outcomes remain exogenous. This is an offline benchmark diagnostic.
import {simulate,cases,paths,read,drawsFor} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const grid=2**48,hi=Math.floor(19*grid/20),lo=Math.floor(grid/20);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9);
const out={postHoc:true,native:false,paid:16,otherDraws:'fixed for local branches'};
const vec=()=>Array(63).fill(0);
function run(i,mode,coins,draws,day,stage){
  const r={day,stage,days:[]};
  const x=simulate(i,mode,coins,draws,false,0,null,r);
  assert.equal(r.days.filter(w=>w.paid).length,16);
  return {days:r.days,hits:x.hits,unpaid:x.unpaid};
}

// For arbitrary nonnegative, nonincreasing delay weights w1=1, w64=0,
// weighted effect = sum_h (w_h-w_{h+1}) * prefix[h]. Sharp hull.
function envelope(rows,name){
  const delta=vec(),eligible=vec();
  for(const r of rows)for(let j=0;j<63-r.day;j++){
    delta[j]+=r[name][j]/rows.length;
    eligible[j]++;
  }
  let s=0;
  const curve=delta.map(x=>s+=x);
  const lo=Math.min(...curve),hi=Math.max(...curve);
  for(const q of [0,.12,.5,.9,.98,1]){
    const w=delta.map((_,j)=>q**j);
    const direct=delta.reduce((a,d,j)=>a+d*w[j],0);
    const via=curve.reduce((a,d,j)=>a+d*(w[j]-(w[j+1]??0)),0);
    near(direct,via);
    assert.ok(lo-1e-10<=direct&&direct<=hi+1e-10);
  }
  return {lo,hi,minAt:curve.indexOf(lo)+1,maxAt:curve.indexOf(hi)+1,curve,eligible};
}
for(const mode of ['minimax','adapt']){
  const marg=JSON.parse(read('./marginal.json'))[mode];
  const rows=[],global=[];
  for(const [i,c] of cases.entries()){
    const {source}=paths[i];
    const draws=c.draws.slice(32).map(x=>x[1]);
    const base=run(i,mode,c.coins,draws,-1,2);
    assert.equal(base.hits,paths[i].scores[mode].eval.hits);
    for(let j=0;j<16;j++){
      const day=j*4,label=vec(),score=vec();
      const y=c.values[32+day].map(v=>Number(0<=v&&v<=1000));
      for(const first of [0,1]){
        const coins=c.coins.slice();coins[j]=first*grid/2;
        const cut=y[first]?hi:lo;
        for(const [a,p] of [[0,cut/(2*grid)],[cut,(grid-cut)/(2*grid)]]){
          const tape=draws.slice();tape[day]=a;
          const act=run(i,mode,coins,tape,day,0).days;
          const pair=run(i,mode,coins,tape,day,1).days;
          const full=mode==='adapt'?pair:run(i,mode,coins,tape,day,2).days;
          assert.deepEqual(base.days.slice(0,day),full.slice(0,day));
          assert.deepEqual(act.slice(0,day+1),full.slice(0,day+1));
          assert.deepEqual(pair.slice(0,day+1),full.slice(0,day+1));
          for(let d=1;d<64-day;d++){
            const t=day+d;
            if(d%4===0)assert.equal(pair[t].hit+act[t].hit,2*full[t].hit);
            label[d-1]+=p*(pair[t].hit-act[t].hit);
            score[d-1]+=p*(full[t].hit-pair[t].hit);
          }
        }
      }
      const m=marg.rows[16*i+j];
      assert.deepEqual([c.key,day],[m.key,m.day]);
      near(label.reduce((a,x)=>a+x,0),m.label);
      near(score.reduce((a,x)=>a+x,0),m.score);
      rows.push({key:c.key,source,day,label,score,both:label.map((x,j)=>x+score[j])});
    }
    // Now withhold memory on ALL days at identical expenditure. Preserve
    // the common policy history only up to the first intervention.
    for(let rep=-1;rep<64;rep++){
      const d=rep<0?{coins:c.coins,draws}:drawsFor(rep,i);
      const trial=stage=>run(i,mode,d.coins,d.draws,-2,stage);
      const a=trial(0),p=trial(1),f=mode==='adapt'?p:trial(2);
      if(rep<0)assert.deepEqual(f,base);
      for(let t=0;t<64;t+=4){
        assert.equal(a.days[t].hit,f.days[t].hit);
        assert.equal(p.days[t].hit,f.days[t].hit);
      }
      assert.equal(f.hits-a.hits,f.unpaid-a.unpaid);
      global.push({rep,key:c.key,source,actionOnly:a.unpaid,labels:p.unpaid,full:f.unpaid,
        label:p.unpaid-a.unpaid,score:f.unpaid-p.unpaid,both:f.unpaid-a.unpaid});
    }
  }
  const summarize=(rs,gs)=>{
    const stats={};
    for(const k of ['label','score','both']){
      const sums=Array.from({length:65},(_,j)=>gs.filter(x=>x.rep===j-1).reduce((a,x)=>a+x[k],0));
      const [registeredDraw,...draws]=sums;
      stats[k]={local:envelope(rs,k),joint:{registeredDraw,mean:draws.reduce((a,x)=>a+x,0)/draws.length,
        win:draws.filter(x=>x>0).length,tie:draws.filter(x=>x===0).length,loss:draws.filter(x=>x<0).length}};
    }
    return stats;
  };
  const pooled=summarize(rows,global);
  const sources=[0,1,2].map(i=>summarize(rows.filter(x=>x.source===i),global.filter(x=>x.source===i)));
  out[mode]={pooled,sources,rows,global};
  for(const [k,{local:l,joint:j}] of Object.entries(pooled))console.log(mode,k,l.lo,l.hi,l.curve.at(-1),j);
}
if(process.argv[2]==='--record')writeFileSync(new URL('./horizon.json',import.meta.url),JSON.stringify(out,null,2),{flag:'wx'});
else assert.deepEqual(out,JSON.parse(read('./horizon.json')));
