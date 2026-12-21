// Matched opportunity simulation. Retain only evidence reported by the
// selected action and the purchased observation. Same fixed rank commitment.
import {ReferencePath} from '../../../../src/runtime/file-paired-reference-path.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const data=read('inputs'),spec=read('protocol'),prior=read('prior');
const H=Math.floor(19*2**48/20),L=Math.floor(2**48/20);
const modes=['guard','free','full','frozen','static','reset','shuffle','actual'];
const seed='paired-direction.v1/all-draws';
assert.equal(prior.hazard,0);
const cells=prior.cells;
const uniform=()=>Array(cells.length).fill(1/cells.length);
function replay(mode,c,t,check){
  const actor=check&&['guard','free'].includes(mode)?new ReferencePath(prior,mode):null;
  let mass=uniform(),rank=0,hits=0,reads=0,later=0,redirects=0;
  for(let i=0;i<96;i++){
    if(mode==='reset')mass=uniform();
    const joint=[0,0,0,0];
    for(let j=0;j<cells.length;j++)for(let z=0;z<4;z++)joint[z]+=mass[j]*cells[j][z];
    const offer=i>=32&&i%4===0;
    const u=i<32?t.order[i]:offer?Number(joint[1]>joint[2]+1e-12):rank;
    const paid=mode!=='free'&&offer&&10.5*(H-L)/2**48*joint[1+u]>.4;
    if(actor){
      const a=actor.plan({order:i<32?t.order[i]:0,coin:offer?c.coins[(i-32)/4]:0});
      assert.equal(u,a.first);assert.equal(paid,!!a.choice);assert.deepEqual(joint,a.base.joint);
    }
    const extra=paid?c.values[i][u]<=1000:null;
    const ref=u^Number(t.draw[i]>=H);
    const chosen=u^Number(t.draw[i]>=(extra===false?L:H));
    const result=c.values[i][chosen]<=1000;
    if(i>=32&&result){hits++;if(!offer)later++;}
    if(paid)reads++;
    if(ref!==chosen)redirects++;
    const selected=mode==='guard'?ref:chosen;
    const bit=chosen===selected?result:extra;
    assert.equal(typeof bit,'boolean');
    if(mode!=='static'&&!(mode==='frozen'&&i>=32)){
      const swap=mode==='shuffle'?t.flips[i]:0;
      const weights=mass.map((p,j)=>{
        let prob=0;
        for(let z=0;z<4;z++){
          const test=k=>Boolean(z&(2>>(k^swap)));
          if(test(selected)!==bit)continue;
          if(mode!=='guard'&&mode!=='actual'&&paid&&test(u)!==extra)continue;
          prob+=cells[j][z];
        }
        return p*prob;
      });
      const normal=weights.reduce((a,b)=>a+b,0);
      mass=weights.map(p=>p/normal);
    }
    if(offer){
      let x=0,y=0;
      for(let j=0;j<cells.length;j++){
        x+=mass[j]*cells[j][1];y+=mass[j]*cells[j][2];
      }
      rank=mode==='reset'?0:Number(x>y+1e-12);
    }
    if(actor){
      const s=actor.settle(chosen,result,extra,t.draw[i]);
      assert.deepEqual(mass,s.baseline.mass);assert.equal(rank,s.baseline.rank);
    }
  }
  assert.ok(reads<=16);
  return {hits,later,reads,redirects,logical:(105*hits-4*reads-22*64)/10};
}
function trial(rep){
  const out={};
  for(const c of data.cases){
    const {source,repeat}=spec.cases.find(a=>a.key===c.key);
    const key='fresh-'+source+'-'+repeat;
    const bytes=createHash('shake256',{outputLength:800}).update(JSON.stringify([seed,key,rep])).digest();
    const t=rep<0?{order:c.swaps,draw:c.draws.map(a=>a[1]),flips:c.flips}:{
      order:Array.from({length:32},(_,i)=>bytes[i]%2),
      flips:Array.from({length:96},(_,i)=>bytes[32+i]%2),
      draw:Array.from({length:96},(_,i)=>bytes.readUIntBE(128+i*6,6))};
    const row=Object.fromEntries(modes.map(m=>[m,replay(m,c,t,rep<0)]));
    assert.equal(row.guard.later,row.free.later);
    assert.ok(row.guard.hits>=row.free.hits);
    assert.deepEqual(row.static,row.reset);
    out[c.key]=row;
  }
  return out;
}
const result={seed,modes,fixed:trial(-1),rows:Array.from({length:64},(_,r)=>trial(r))};
if(process.argv[2]==='--record')writeFileSync(new URL('controls.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(result,read('controls'));
