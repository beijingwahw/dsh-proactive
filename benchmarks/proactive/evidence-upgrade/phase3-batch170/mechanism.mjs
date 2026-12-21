// Deterministic, generated only. The policy receives no process or phase bit.
import { InspectionTrial, modes } from '../../../../src/runtime/file-inspection-transition-trial.ts';
import { sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
const streams=Array.from({length:6},(_,i)=>String(i+1).repeat(16));
const hash=s=>createHash('sha256').update(s).digest();
const draw=s=>hash(s).readUIntBE(0,6);
for(const pattern of ['persistent','alternating','independent']) for(const flip of [0,1]) {
  const policies=modes.map(m=>new InspectionTrial(prior,m,streams,'a'.repeat(64)));
  for(let i=0;i<96;i++){
    const orders=streams.map((_,j)=>i<32?draw('swap/'+i+'/'+j)%2:0);
    for(const [k,model] of policies.entries()){
      const p=model.plan(orders,draw('coin/'+i));
      const facts=p.quotes.map(({first},j)=>{
        const key=i+'/'+j;
        const f=(j%2)^flip^(pattern==='persistent'?0:pattern==='alternating'?i%2:draw('bit/'+key)%2);
        const inspected=p.selected===j?f===first:null;
        const u=draw('action/'+key),order=[String(first),String(1-first)];
        const chosen=Number(sampleFileAction(order,order[Number(inspected===false)],u).chosen);
        return {draw:u,chosen,hit:f===chosen,inspected};
      });
      model.settle(facts);
      if(i>=64)console.log(JSON.stringify({pattern,flip,i,mode:modes[k],first:p.quotes.map(q=>q.first),
          read:p.selected,facts}));
    }
  }
}
