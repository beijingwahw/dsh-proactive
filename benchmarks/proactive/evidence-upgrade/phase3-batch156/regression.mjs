import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {InspectionStopping} from '../../../../src/runtime/file-inspection-stopping.ts';
import {InspectionArchive} from '../../../../src/runtime/file-inspection-archive.ts';
import {reader,verify} from './broker.mjs';
const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url)));
const hash=x=>createHash('sha256').update(x).digest('hex');
const id=i=>i.toString(16).padStart(64,'0');
function problem(weight,p,offset=0){
  const available=p.map((_,j)=>({revision:id(j),operation:'op1.'+id(j)}));
  const terms=[];
  for(const [j,w] of weight.entries())for(let r=0;r<Math.abs(w);r++)
    terms.push({event:id(terms.length),revision:id(j),sign:Math.sign(w)});
  return {available,direct:[],terms,forecasts:weight.map((_,j)=>({revision:id(j),numerator:p[j]??512})),
    retainReads:96+offset,maskReads:96};
}
const small=problem([2,1,1],[64,960,960]);
const width=new InspectionStopping(small,'width',3);
const exact=new InspectionStopping(small,'forecast',3);
assert.equal(width.status().next.revision,id(0));
assert.equal(exact.status().next.revision,id(1));
const v=exact.status().expected;
assert.equal(BigInt(v.numerator)*256n,273n<<BigInt(v.exponent));
const copy=exact.status();
copy.next.revision=id(0);
assert.notDeepEqual(exact.status(),copy);
const q=exact.status().next;
assert.throws(()=>exact.accept({...q,qualifies:null}));
assert.throws(()=>exact.accept({...q,operation:'op1.'+id(0),qualifies:true}));
const final=exact.accept({...q,qualifies:true});
assert.equal(final.reason,'positive');
assert.deepEqual(exact.accept({...q,qualifies:true}),final);
assert.throws(()=>exact.accept({...q,qualifies:false}));
assert.throws(()=>exact.accept({...small.available[0],qualifies:true}));
assert.equal(new InspectionStopping(small,'forecast',0).status().reason,'budget');
const none=problem([1,-1,1],[900]);
assert.equal(new InspectionStopping(none,'forecast',0).status().reason,'inconclusive');
const cancel=problem([1],[512]);
cancel.terms.push({event:id(2),revision:id(0),sign:-1});
assert.equal(new InspectionStopping(cancel,'forecast',0).status().reason,'equal');
for(const bad of [NaN,0,1024,1.5,null]) {
  const p=structuredClone(small);
  p.forecasts[0].numerator=bad;
  assert.throws(()=>new InspectionStopping(p,'forecast',3));
}
assert.throws(()=>new InspectionStopping({...small,forecasts:[]},'forecast',3));
assert.throws(()=>new InspectionStopping({...small,terms:[...small.terms,small.terms[0]]},'width',3));

// Exhaustively compare the fast pivot with unrestricted Bellman choices for
// small heterogeneous priors and every realized remaining count.
let checks=0;
for(let n=1;n<=7;n++)for(let k=0;k<=n;k++)for(const price of [-1,0,1])for(const seed of [0,1,2,3]){
  const odds=Array.from({length:n},(_,i)=>seed===0?512:1+(137*i*i+311*seed*i+17*seed)%1023);
  const p=problem(odds.map((_,i)=>i<k?-1:1),odds,price);
  const memo=new Map();
  function visit(mask,sum){
    const key=mask+':'+sum;
    if(memo.has(key))return memo.get(key);
    let lo=sum,hi=sum;
    for(let j=0;j<n;j++)if(mask&(1<<j)){if(j<k)lo-=105;else hi+=105;}
    if(lo>0||hi<0||!mask)return [0,[]];
    let best=Infinity,optimal=[];
    for(let j=0;j<n;j++)if(mask&(1<<j)){
      const left=mask^(1<<j);
      const a=visit(left,sum)[0],b=visit(left,sum+(j<k?-105:105))[0];
      const loss=1+((1024-odds[j])*a+odds[j]*b)/1024;
      if(loss<best-1e-12){best=loss;optimal=[j];}
      else if(Math.abs(loss-best)<1e-12)optimal.push(j);
    }
    memo.set(key,[best,optimal]);
    return [best,optimal];
  }
  const optimal=visit((1<<n)-1,-price*4)[1];
  for(const m of ['threshold','forecast']){
    const next=new InspectionStopping(p,m,n).status().next;
    if(!optimal.length)assert.equal(next,null);
    else assert.ok(optimal.includes(parseInt(next.revision,16)));
    checks++;
  }
}
// More than 14 versions, no exponential state expansion for a large equal group.
const long=problem(Array(32).fill(-1),Array(32).fill(512));
const pooled=new InspectionStopping(long,'pooled',32);
assert.equal(pooled.status().expected.exponent,128);
assert.equal(new InspectionStopping(long,'forecast',32).status().expected,null);

const inventory=read('inventory');
const [u,t]=read('query').input.available;
const load=operation=>readFileSync(new URL('archive/'+operation+'.json',import.meta.url));
const db=new DatabaseSync(':memory:');
let count=0;
const open=()=>new InspectionArchive(db,inventory,1,o=>{count++;return load(o);});
const s=open(),stale=open();
assert.throws(()=>s.read({...u,revision:t.revision}));
assert.equal(count,0);
const result=s.read(u);
assert.throws(()=>stale.read(t));
assert.throws(()=>s.read(t));
assert.deepEqual(open().read(u),result);
assert.equal(count,1);
assert.throws(()=>new InspectionArchive(db,inventory,2,load));
db.exec('BEGIN');
db.exec("UPDATE archive_state SET ledger=json_set(ledger,'$.records[0].attempts[0].receiptId','conflicting')");
assert.throws(open);
db.exec('ROLLBACK');
db.exec('BEGIN');
db.exec("UPDATE archive_state SET cursor=0");
assert.throws(open);
db.exec('ROLLBACK');
db.exec('BEGIN');
db.exec("UPDATE archive_state SET ledger=json_set(ledger,'$.records[0].cancelRequested',json('true'))");
assert.throws(open);
db.exec('ROLLBACK');
db.exec('UPDATE archive_bytes SET raw=zeroblob(1024)');
assert.throws(open);
db.close();
for(const fault of ['denied','badbytes','wrongversion','after','before']){
  const d=new DatabaseSync(':memory:');
  let calls=0;
  const service=new InspectionArchive(d,inventory,1,operation=>{
    calls++;
    if(fault==='denied')throw Error('read failed');
    if(fault==='badbytes')return Buffer.alloc(1024);
    return load(fault==='wrongversion'?t.operation:operation);
  });
  if(fault==='after')d.exec("CREATE TRIGGER fail BEFORE INSERT ON archive_bytes BEGIN SELECT RAISE(ABORT,'simulated lost write'); END");
  if(fault==='before')d.exec("CREATE TRIGGER fail BEFORE UPDATE ON archive_state BEGIN SELECT RAISE(ABORT,'not started'); END");
  assert.throws(()=>service.read(u));
  if(fault==='after')assert.equal(service.snapshot().records[0].state,'tool-completed');
  if(fault==='before')assert.equal(calls,0);
  else{
    const resumed=new InspectionArchive(d,inventory,1,()=>{calls++;throw Error('duplicate');});
    assert.equal(resumed.snapshot().records[0].state,'outcome-unknown');
    assert.throws(()=>resumed.read(u));
    assert.throws(()=>resumed.read(t));
    assert.equal(calls,1);
  }
  d.close();
}
const problem0=read('jobs')[0].input,manifest=read('vault');
const request=problem0.available[0];
const raw=readFileSync(new URL('detached/'+request.operation+'.json',import.meta.url));
const ask=reader(problem0,manifest,()=>raw);
assert.throws(()=>ask({...request,revision:'a'.repeat(64)}));
assert.equal(ask(request).operation,request.operation);
assert.throws(()=>ask(request));
const forged=JSON.parse(raw);
forged.artifact.digest='0'.repeat(64);
const bytes=Buffer.from(JSON.stringify(forged).padEnd(1024));
assert.throws(()=>verify(bytes,hash(bytes),request));
console.log('Checked',checks,'pivot and Bellman decisions, budget, identity, stale writer, rollbacks and corrupt evidence.');
