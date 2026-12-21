// Offline mechanism replay only. Assert exact reproduction of native paths
// before changing evaluation entropy. No measured-time or transfer claim.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';

export const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const {cases}=read('../phase3-batch126/inputs.json');
const {arms,tapes}=read('./protocol.json');
const {paths}=read('./scores.json');
const grid=2**48,high=Math.floor(19*grid/20),low=Math.floor(grid/20);
const prior=[];
for(const x of [.1,.3,.5,.7,.9])for(const y of [.1,.3,.5,.7,.9]){
  for(const b of [Math.max(0,x+y-1),x*y,Math.min(x,y)]){
    const z=x*y/4+b*3/4;
    prior.push([1-x-y+z,y-z,x-z,z]);
  }
}
const start=cases.map((c,i)=>{
  const snapshots=arms.map(k=>JSON.parse(gunzipSync(readFileSync(
    new URL('./traces/'+c.key+'-'+k+'.json.gz',import.meta.url)))).checkpoints[0]);
  for(const x of snapshots){
    assert.deepEqual(x.anchor,snapshots[0].anchor);
    assert.deepEqual(x.weights,snapshots[0].weights);
    assert.equal(x.logOdds,0);
    assert.equal(x.cursor,32);
    assert.equal(x.spent,0);
  }
  assert.equal(paths[i].key,c.key);
  return snapshots[0];
});
export function play(k,i,tape,real=false){
  const init=start[i],c=cases[i],F=init.anchor;
  const ref=Number(F[1]-F[2]>1e-12);
  let m=init.weights.slice(),odds=1,hits=0,reads=0,paid=0,rescued=0;
  const trajectory=[];
  for(let j=0;j<64;j++){
    const t=32+j,[when,which,draw]=tape[j];
    const q=[0,0,0,0];
    for(let a=0;a<m.length;a++){
      const p=prior[a],w=m[a];
      for(let b=0;b<4;b++)q[b]+=w*p[b];
    }
    const gap=k==='frozen'?F[1]-F[2]:((F[1]-F[2])+odds*(q[1]-q[2]))/(1+odds);
    const pref=Math.abs(gap)<1e-12?ref:Number(gap>0),different=pref!==ref;
    const left=4-j%4;
    const threshold=k.startsWith('uniform')?Math.floor(grid/left):left===1?grid:different?3*grid/4:grid/8;
    const pay=reads===Math.floor(j/4)&&when<threshold;
    const u=pay&&different&&!k.endsWith('Preferred')?Number(which>=grid/2):pref;
    const [x,y]=c.values[t];
    const yes=[Number(x>=0&&x<=1000),Number(y>=0&&y<=1000)];
    const action=draw<(pay&&!yes[u]?low:high)?u:u^1;
    const extra=pay&&action!==u;
    const rescue=yes[action]-yes[draw<high?u:u^1];
    assert.ok(rescue>=0);
    hits+=yes[action];reads+=Number(pay);paid+=Number(pay&&different);rescued+=rescue;
    if(real)trajectory.push([u,Number(pay),action,yes[action],rescue,Number(extra)]);
    if(k==='frozen')continue;
    const both=extra&&k!=='masked';
    const cell=2*yes[0]+yes[1];
    const alt=cell^(action===0?1:2);
    let sum=0;
    for(let a=0;a<m.length;a++){
      const p=prior[a];
      m[a]*=both?p[cell]:p[cell]+p[alt];
      sum+=m[a];
    }
    odds*=sum/(both?F[cell]:F[cell]+F[alt]);
    for(let a=0;a<m.length;a++)m[a]=(23*m[a]/sum+1/m.length)/24;
  }
  if(real)assert.deepEqual(trajectory,paths[i].scores[k].path.slice(32));
  assert.equal(reads,16);
  return [hits,paid,rescued];
}
for(let i=0;i<cases.length;i++){
  const c=cases[i];
  const original=tapes[c.key].map((x,j)=>[...x,c.draws[32+j][1]]);
  for(const mode of arms)play(mode,i,original,true);
}
export const seed='b127/conditional-evaluation-sensitivity/1';
export function draw(n,key){
  const raw=createHash('shake256',{outputLength:64*18}).update(JSON.stringify([seed,n,key])).digest();
  return Array.from({length:64},(_,i)=>[0,6,12].map(b=>raw.readUIntBE(i*18+b,6)));
}
export const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
export const describe=a=>({mean:mean(a),min:Math.min(...a),max:Math.max(...a),
  positive:a.filter(x=>x>0).length,negative:a.filter(x=>x<0).length,equal:a.filter(x=>x===0).length});
export function simulate(modes){
const trials=[];
for(let n=0;n<256;n++){
  const scores=Object.fromEntries(modes.map(k=>[k,[0,0,0]]));
  for(let i=0;i<cases.length;i++){
    const tape=draw(n,cases[i].key);
    for(const k of modes){
      const row=play(k,i,tape);
      for(let b=0;b<3;b++)scores[k][b]+=row[b];
    }
  }
  trials.push(scores);
}
return trials;
}
