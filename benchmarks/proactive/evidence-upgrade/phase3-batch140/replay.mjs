// Post-hoc experiment only. No new data, no fresh randomness, no writes
// to the host. Costs and paid choices are held fixed on every branch.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {attribute} from './values.mjs';

const read=url=>JSON.parse(readFileSync(new URL(url,import.meta.url)));
const flag=process.argv.slice(2);
const record=flag.length===1&&flag[0]==='--record';
assert.ok(!flag.length||record);
const design=[[139,'calibrated'],[139,'transfer'],[139,'fixed'],[139,'reserve'],[139,'adapt'],[138,'transfer']];
const earlier=read('../phase3-batch138/credit.json').native;

for(const [batch,mode] of design){
  const {simulate,cases,paths}=await import('../phase3-batch'+batch+'/replay.mjs');
  const rows=cases.map((c,i)=>{
    const draws=c.draws.slice(32).map(d=>d[1]);
    const native=paths[i].scores[mode];
    const original=simulate(i,mode,c.coins,draws,true);
    const times=original.trace.flatMap((x,t)=>x[5]?[t]:[]);
    assert.equal(times.length,native.eval.extra);
    assert.equal(original.unpaid,native.eval.unpaidGoals);
    const hits=[],words=[];
    const masks=new Uint16Array(1<<times.length);
    for(let m=0;m<masks.length;m++){
      if(m){
        const index=31-Math.clz32(m&-m);
        masks[m]=masks[m&(m-1)]|(1<<(times[index]>>2));
      }
      const s=simulate(i,mode,c.coins,draws,false,masks[m]);
      if(m===masks.length-1)assert.deepEqual(s.trace,original.trace);
      if(!m&&(batch===138||mode==='calibrated'))assert.deepEqual(s.trace,paths[i].scores.masked.path.slice(32));
      let word=0n;
      for(const [t,x] of s.trace.entries()){
        assert.equal(x[1],Number(t%4===c.phase));
        if(x[1])assert.deepEqual(x,original.trace[t]);
        if(x[2])word|=1n<<BigInt(t);
      }
      assert.equal(s.hits-original.hits,s.unpaid-original.unpaid);
      hits.push(s.unpaid);
      words.push(word);
    }
    const values=attribute(hits,words,times);
    if(batch===138){
      const prev=earlier[i];
      assert.equal(prev.key,c.key);
      assert.equal(prev.gain,values.gain);
      assert.equal(prev.events.length,times.length);
      for(const [j,e] of prev.events.entries()){
        const a=values.events[j],bit=1<<j,N=hits.length;
        assert.equal(e.t,a.t);
        assert.equal(e.dropOne,a.drop);
        assert.equal(e.forward,hits[2*bit-1]-hits[bit-1]);
        assert.equal(e.backward,hits[N-bit]-hits[N-2*bit]);
      }
    }
    return {key:c.key,source:paths[i].source,times,hits,actions:words.map(x=>x.toString(16)),...values};
  });
  const url=new URL('./'+batch+'-'+mode+'.json',import.meta.url);
  const result={batch,mode,rows};
  if(record)writeFileSync(url,JSON.stringify(result),{flag:'wx'});
  else assert.deepEqual(result,read(url));
  console.log(batch,mode,rows.length,rows.reduce((s,x)=>s+x.hits.length,0),rows.reduce((s,x)=>s+x.gain,0));
}
