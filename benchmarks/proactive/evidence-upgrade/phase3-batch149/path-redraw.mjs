// The same redraws as the direction study, including training.
import {ReferencePath} from '../../../../src/runtime/file-paired-reference-path.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const data=read('inputs'),prior=read('prior'),sensitivity=read('sensitivity'),fixed=read('scores');
const hi=Math.floor(19*2**48/20),lo=Math.floor(2**48/20);
const rows=sensitivity.rows.map((r,rep)=>{
  let hits=0,reads=0,later=0,rescues=0;
  for(const [index,c] of data.cases.entries()){
    const {source,repeat}=fixed.series[index];
    const key=source+'-'+repeat;
    const tape=createHash('shake256',{outputLength:800}).update(JSON.stringify([sensitivity.seed,key,rep])).digest();
    const actor=new ReferencePath(prior,'guard');
    for(let i=0;i<96;i++){
      const a=actor.plan({order:i<32?tape[i]%2:0,coin:i>=32&&i%4===0?tape.readUIntBE(704+6*((i-32)/4),6):0});
      const d=tape.readUIntBE(128+i*6,6);
      const extra=a.choice?c.values[i][a.first]<=1000:null;
      const k=a.first^Number(d>=(extra===false?lo:hi));
      const ok=c.values[i][k]<=1000;
      const state=actor.settle(k,ok,extra,d);
      assert.equal(state.label,c.values[i][a.first^Number(d>=hi)]<=1000);
      assert.ok(ok||!state.label);
      if(i>=32&&ok){
        hits++;
        if(i%4)later++;
        if(!state.label)rescues++;
      }
      if(a.choice)reads++;
    }
  }
  assert.equal(r.free.later,later);
  assert.equal(r.free.hits,hits-rescues);
  return {reads,rescues,logical:(105*rescues-4*reads)/10,later};
});
const result={rows,mean:rows.reduce((s,x)=>s+x.logical,0)/64,wins:rows.filter(x=>x.logical>0).length,
  minimum:Math.min(...rows.map(x=>x.logical)),maximum:Math.max(...rows.map(x=>x.logical))};
if(process.argv[2]==='--record')writeFileSync(new URL('path-redraw.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(result,read('path-redraw'));
const {rows:omitted,...summary}=result;
console.log(summary);
