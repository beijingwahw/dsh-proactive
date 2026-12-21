// Synthetic expected reward under controlled dynamics. The evaluation
// probabilities used for scoring are never handed to the filter.
import {Orientation,rankRoles} from '../../../../src/runtime/file-paired-ranking.ts';
import {RetentionFilter} from '../../../../src/runtime/file-paired-retention.ts';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {writeFileSync,readFileSync} from 'node:fs';
const grid=2**48,hi=Math.floor(19*grid/20),lo=Math.floor(grid/20);
const worlds=[];
for(const x of [1,3,5,7,9])for(const y of [1,3,5,7,9])for(const z of [-1,0,1]){
  const both=z===0?4*x*y:x*y+30*(z===1?Math.min(x,y):Math.max(0,x+y-10));
  worlds.push([400-40*x-40*y+both,40*y-both,40*x-both,both].map(v=>v/400));
}
const scenarios={
  equal:()=>[.5,.5],
  synchronized:t=>t%12<6?[.1,.1]:[.9,.9],
  strong:t=>t<32?[.9,.1]:[.1,.9],
  steady:()=>[.7,.3],
  common:t=>t%12<6?[.5,.1]:[.9,.5],
  left:t=>t%12<6?[.1,.3]:[.9,.3],
  right:t=>t%12<6?[.7,.9]:[.7,.1],
  swaps:t=>t%12<6?[.3,.7]:[.7,.3],
  immediate:()=>[.3,.7],
  late:t=>t>=40?[.3,.7]:[.7,.3]
};
const runs=256;
const cases={};
for(const [name,scenario] of Object.entries(scenarios)){
  const totals={};
  for(let i=0;i<runs;i++){
    const buf=createHash('shake256',{outputLength:64*4*6}).update('b132-synthetic-'+i).digest();
    for(const mode of ['guard','direction','fresh','adapt','frozen']){
      // Strong common belief at the start, nonzero initial mass everywhere.
      const prior=worlds.map((_,j)=>.1/75+Number(j===49)*.9);
      const filter=new RetentionFilter(mode==='frozen'?mode:'adapt',worlds,prior);
      const orientation=new Orientation(filter.plan(0,null).joint,mode==='fresh');
      const out=totals[mode]??={hits:0,expected:0,regret:0,better:0,logLoss:0,switches:0,contests:0,changed:0};
      let changed=false;
      for(let t=0;t<64;t++){
        const u=j=>buf.readUIntBE(6*(4*t+j),6);
        const read=t%4===0;
        const plan=filter.plan(0,read?u(0):null);
        const p=scenario(t);
        const y=p.map((v,j)=>u(1+j)<Math.floor(v*grid));
        const ranking=rankRoles(mode,plan,orientation);
        const first=ranking.first,chosen=u(3)<(read&&!y[first]?lo:hi)?first:1-first;
        const labels=[null,null];
        labels[chosen]=y[chosen];
        if(read)labels[first]=y[first];
        else{
          const goal=(k)=>hi/grid*p[k]+(1-hi/grid)*p[1-k];
          if(first!==0){
            out.switches++;
            if(!changed){out.changed++;changed=true;}
          }
          out.hits+=Number(y[chosen]);
          out.expected+=goal(first);
          out.regret+=Math.max(goal(0),goal(1))-goal(first);
          out.better+=Number(p[first]>p[1-first]);
        }
        out.logLoss-=Math.log(plan.joint[2*Number(y[0])+Number(y[1])]);
        if(mode!=='frozen'){
          filter.observe(labels);
          if(orientation.observe(labels)!==null)out.contests++;
        }
      }
    }
  }
  for(const v of Object.values(totals))for(const k in v)v[k]/=runs;
  cases[name]=totals;
}
assert.equal(cases.steady.frozen.regret,0);
assert.ok(cases.immediate.guard.regret<cases.immediate.frozen.regret);
const report={synthetic:true,runs,unpaid:48,cases};
const file=new URL('./mechanism.json',import.meta.url);
if(process.argv[2]==='--record')writeFileSync(file,JSON.stringify(report,null,2),{flag:'wx'});
else assert.deepEqual(report,JSON.parse(readFileSync(file)));
for(const [name,row] of Object.entries(cases))console.log(name,Object.values(row).map(x=>x.regret.toFixed(3)));
