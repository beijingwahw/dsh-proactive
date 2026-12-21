import {InspectionAllocation} from '../../../../src/runtime/file-inspection-allocation.ts';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=k=>JSON.parse(readFileSync(new URL(k+'.json',import.meta.url)));
const spec=read('protocol'),data=read('inputs'),prior=read('prior');
const H=Math.floor(2**48*19/20),L=Math.floor(2**48/20);
function simulate(panel,m,rep){
  const streams=panel.map(c=>{
    if(rep<0)return c;
    const t=createHash('shake256',{outputLength:608}).update(JSON.stringify([spec.version,c.source,c.repeat,rep])).digest();
    return {...c,swaps:Array.from(t.subarray(0,32),v=>v%2),draws:Array.from({length:96},(_,i)=>[0,t.readUIntBE(32+6*i,6)])};
  });
  const learner=new InspectionAllocation(prior,m,streams.length);
  let hits=0,reads=0,last=0,lateReads=0,base=0;
  const path=[];
  for(let i=0;i<96;i++){
    const plan=learner.plan(streams.map(c=>i<32?c.swaps[i]:0));
    let n=0;
    const facts=streams.map((c,j)=>{
      const d=c.draws[i][1],first=plan.quotes[j].first;
      const values=c.values[i],inspected=plan.selected===j?values[first]<=1000:null;
      const chosen=first^Number(d>=(inspected===false?L:H));
      const hit=values[chosen]<=1000;
      n+=Number(hit);
      return {hit,chosen,inspected,draw:d};
    });
    const state=learner.settle(facts);
    if(rep<0)path.push([plan.selected,facts.map(x=>x.chosen),n]);
    if(i>=32){
      const r=Number(plan.selected!==null);
      hits+=n;reads+=r;
      base+=state.evidence.filter(e=>e.hit).length;
      if(i>=64){last+=n;lateReads+=r;}
    }
  }
  const logical=(105*hits-4*reads-22*64*streams.length)/10;
  const late=(105*last-4*lateReads-22*32*streams.length)/10;
  return {hits,reads,last,lateReads,base,logical,late,...(rep<0?{path}:{})};
}
function run(streams,modes,rep){
  const x=Object.fromEntries(modes.map(m=>[m,simulate(streams,m,rep)]));
  assert.deepEqual(x.static,x.reset);
  for(const m of modes.filter(k=>!['frozen','static','reset','shuffle'].includes(k)))assert.equal(x[m].base,x.free.hits);
  return x;
}
const fresh=data.cases.map(c=>({...c,...spec.cases.find(x=>x.key===c.key)}));
const fold=(streams,k)=>streams.filter((_,j)=>j%4===k);
const trial=rep=>Array.from({length:4},(_,k)=>run(fold(fresh,k),spec.arms,rep));
function record(k,obj){
  if(process.argv[2]==='--record')writeFileSync(new URL(k+'.json',import.meta.url),JSON.stringify(obj),{flag:'wx'});
  else assert.deepEqual(obj,read(k));
}
const fixed=trial(-1);
const rows=Array.from({length:16},(_,rep)=>trial(rep));
record('redraw',{fixed,rows});
console.log('Replayed fixed and 16 paired tapes from training.');
// Diagnostic only. Keep the original date windows of each archive, which
// need not align perfectly. Match by index. Never pool into the new study.
const previous=[];
for(let batch=145;batch<=153;batch++){
  const dir='../phase3-batch'+batch+'/';
  const x=read(dir+'inputs');
  const panels=Array.from({length:4},(_,k)=>run(fold(x.cases,k),spec.arms,-2));
  previous.push({batch,sources:x.eligible.length,panels});
}
record('archive',previous);
console.log('Replayed nine prior cohorts by index, separate from the dated evaluation.');
