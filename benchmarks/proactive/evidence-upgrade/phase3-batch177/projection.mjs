// The host strips observations down to the exact behavior law and visible
// receipt. No unselected file, alternative run or grader label enters replay.
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {InspectionRollout} from '../../../../src/runtime/file-inspection-rollout.ts';
import {projectPurchase} from '../../../../src/runtime/file-inspection-projection.ts';

const url=name=>new URL(name,import.meta.url);
const read=name=>readFileSync(url(name));
const trace=name=>JSON.parse(gunzipSync(read(name+'.json.gz')));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const prior=JSON.parse(read('../phase3-batch172/prior.json'));
const sources=JSON.parse(read('inputs.json')).eligible;

function reduce(t){
  return t.days.map(({admission,w})=>{
    const {plan,key}=JSON.parse(admission);
    return {key,binding:w.binding,index:plan.index,scope:plan.scope,action:plan.action,
      candidates:plan.candidates,probabilities:plan.probabilities,fact:w.fact};
  });
}

function project(history,events,source,panel,logger,target){
  const flips=JSON.parse(read('protocol.json')).cases[4*sources[source]+panel].flips;
  const input={mode:target,scope:hash([source,panel,logger,target]),flips};
  const model=new InspectionRollout(prior,history,input);
  const seen=new Set();
  // These policies share a direct learner at every date. Neither a read
  // nor a missing extra bit can change any future direct rank. First check
  // the entire behavior path, including the tail after a feedback gap.
  if(![logger,target].every(m=>['support','prudent','never','lookahead','myopic','masked'].includes(m)))
    throw Error('unshared ranking');
  const witness=new InspectionRollout(prior,history,{scope:events[0].scope,mode:logger,flips});
  for(const e of events){
    const p=witness.plan();
    assert.equal(e.key,p.key);
    assert.equal(p.plan.index,e.index);
    assert.equal(e.action,p.plan.action);
    assert.deepEqual(e.candidates,p.plan.candidates);
    assert.deepEqual(e.probabilities,p.plan.probabilities);
    assert.equal(e.scope,p.plan.scope);
    witness.settle({key:e.key,binding:e.binding,fact:e.fact});
  }
  const path=[];
  let total=0;
  if(events.length!==32)throw Error('incomplete path');
  for(const [j,e] of events.entries()){
    if(e.index!==j+64||e.scope!==events[0].scope||seen.has(e.binding)||!e.binding||
       !Array.isArray(e.probabilities)||e.candidates.length!==e.probabilities.length||
       e.probabilities.some((p,k)=>p!==Number(e.candidates[k]===e.action))||
       e.probabilities.reduce((x,y)=>x+y,0)!==1)throw Error('unbound or missing behavior law');
    seen.add(e.binding);
    const {key,plan}=model.plan();
    const a=plan.action;
    const w=projectPurchase(e.action,e.fact,a);
    const entry={day:e.index,logged:e.action,target:a,lower:w.lower,upper:w.upper,
      overlaps:a===e.action,feedbackKnown:w.fact!==null};
    path.push(entry);
    if(!w.fact){
      // Use only the registered single-task logical bounds for the suffix.
      // Every remaining odd task can spend at most 0.4. No CPU counterfactuals.
      const n=95-e.index,optional=Math.ceil(n/2);
      const lo=total+w.lower-22*n-4*optional;
      const hi=total+w.upper+83*n;
      // Further restrict to the actions left possible by the shared
      // direct learner. Relax future purchase choices independently.
      const tail=events.slice(j+1).map(row=>{
        const first=row.action%2;
        const direct=projectPurchase(row.action,row.fact,first);
        if(direct.fact===null)throw Error('missing reference');
        const paid=row.index%2 && target!=='never'?projectPurchase(row.action,row.fact,first+2):direct;
        return {lower:Math.min(direct.lower,paid.lower),upper:Math.max(direct.upper,paid.upper)};
      });
      const lower=tail.reduce((s,x)=>s+x.lower,total+w.lower);
      const upper=tail.reduce((s,x)=>s+x.upper,total+w.upper);
      assert.ok(lo<=lower&&lower<=upper&&upper<=hi);
      return {path,complete:false,lower,upper,tail,lo,hi};
    }
    total+=w.lower;
    model.settle({key,binding:hash([key,e.key,e.binding]),fact:w.fact});
  }
  return {path,complete:true,lower:total,upper:total,lo:total,hi:total,tail:[]};
}
const directions=['support','never','lookahead','myopic','masked'].flatMap(m=>[['prudent',m],[m,'prudent']]);
directions.push(['support','never'],['never','support']);
const report=[];
for(let i=0;i<sources.length;i++)for(let k=0;k<4;k++){
  const h=trace('traces/'+i+'-'+k+'-random').days.map(d=>d.state.samples[0]);
  const logs=new Map();
  for(const [logger,target] of directions){
    if(!logs.has(logger))logs.set(logger,reduce(trace('native/'+i+'-'+k+'-'+logger)));
    const events=logs.get(logger);
    const result=project(h,events,i,k,logger,target);
    report.push({source:i,panel:k,logger,target,...result});
    if(!i&&!k&&logger==='prudent'&&target==='support'){
      for(const mutate of [
        e=>e[1].probabilities=null,e=>e[1].probabilities=[.5,.5],
        e=>e[1].binding=e[0].binding,e=>e[1].index++,e=>e[1].scope='other',e=>e[1].fact.draw=null,e=>e[31].key='unbound',e=>e[31].probabilities=null,
      ]){
        const copy=structuredClone(events);
        mutate(copy);
        assert.throws(()=>project(h,copy,i,k,logger,target));
      }
    }
  }
}
const raw=JSON.stringify(report);
if(process.argv[2]==='--record')writeFileSync(url('projected.json'),raw,{flag:'wx'});
else assert.equal(raw,read('projected.json').toString());
console.log('Replayed',report.length,'directed path comparisons with stripped observations.');
