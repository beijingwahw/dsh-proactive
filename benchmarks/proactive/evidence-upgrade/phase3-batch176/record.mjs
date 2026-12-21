import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {strict as assert} from 'node:assert';
import {creditTable} from '../../../../src/runtime/file-inspection-credit.ts';
import {rescueOffer,signalMask,outcomeSupport} from '../../../../src/runtime/file-inspection-support.ts';
import {inspectionSample} from '../../../../src/runtime/file-inspection-design.ts';
import {projectPurchase} from '../../../../src/runtime/file-inspection-projection.ts';

const trace=name=>JSON.parse(gunzipSync(readFileSync(new URL('../phase3-batch175/'+name+'.json.gz',import.meta.url))));
const bytes=t=>Buffer.from(t.buffer).toString('base64');
for(let i=0;i<9;i++)for(let k=0;k<4;k++){
  const prefix=trace('traces/'+i+'-'+k+'-random');
  const temporal=trace('native/'+i+'-'+k+'-temporal');
  const masks=prefix.days.map(d=>signalMask(d.state.samples[0]));
  const slots=[],starts=[],pairs=[];
  let unit=1;
  for(const {admission,w} of temporal.days){
    const {plan}=JSON.parse(admission);
    const {first,index,action}=plan;
    const s=inspectionSample(w.fact,first,action>=2);
    const direct=projectPurchase(action,w.fact,first);
    assert.ok(direct.fact);
    const d=signalMask({...s,disclosed:null});
    if(index%2){
      assert.equal(action,first+2);
      const bit=s.disclosed===null?0:unit;
      const gain=105*(Number(w.fact.hit)-Number(direct.fact.hit))-4;
      slots.push({bit,gain});
      starts.push({first,history:masks.slice(),available:pairs.slice()});
      if(bit){
        pairs.push({bit,index,observed:signalMask(s)});
        unit*=2;
      }
    }else assert.equal(action,first);
    masks.push(d);
  }
  const cache=new Map();
  const table=creditTable(slots,(j,retained)=>{
    const {first,history,available}=starts[j];
    const state=history.slice();
    for(const x of available)if(retained&x.bit)state[x.index]=x.observed;
    const key=state.sort((x,y)=>x-y).join(',');
    if(!cache.has(key))cache.set(key,outcomeSupport(state).law);
    return rescueOffer(cache.get(key),first).net>1e-10;
  });
  console.log(JSON.stringify({i,k,days:pairs.map(x=>x.index),slots,choices:bytes(table.choices),
    credits:bytes(table.credits),memory:bytes(table.memory),evaluations:table.evaluations,states:cache.size}));
}
