// Offline task generator. Never expose the tapes, template or row index to a policy.
// node scripts/file-evidence-investment-panel.mjs checks both frozen panels
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const location=new URL('../benchmarks/proactive/evidence-upgrade/evidence-investment-v1/',import.meta.url);
const file=new URL('panel.json',location);
const confirmationFile=new URL('confirmation.json',location);
const version='file-evidence-investment-panel.v1';
const design={
  kind:'synthetic-mechanism-holdout',
  unit:'One row contains a separate 32-window source and one subsequent 36-window evaluation.',
  grouping:'Four templates each have two orientations of identical tapes. Score each row separately. Mirrored rows are dependent.',
  schedule:'Training uses eight four-window blocks. Evaluation uses twelve three-window groups, continuously without resetting between groups.',
  semantics:'1 means a changed valid revision, 0 a changed invalid revision. Use the same revision numbers and costs across arms.',
  exposure:'Identifiers, seeds, hidden labels and template names are scorer-only. Release each revision after its action law is locked. Use fresh training and evaluation identities.',
  sampling:'Distinct train and eval seeds. Sort input indices by ascending SHA-256 hex of JSON.stringify([seed,column,index]), breaking ties by index. All indices start at zero.',
  balance:'Every position in each split is balanced separately for X and Y. The nuisance positions are shuffled separately. Exact balancing induces dependence between groups.',
  orientation:'First row per template maps X to A and Y to B. Second row exchanges A and B throughout both splits.',
  limitations:'Constructed mechanism tests with fixed counts. No population frequency, policy superiority or causal effect is inferred.',
};
const templates=[
  {key:'persistent',ids:['holdout-01','holdout-02'],
    relation:'Within each block or group, position three repeats position one for X and inverts it for Y. First-bit pairs are jointly balanced.'},
  {key:'reversal',ids:['holdout-03','holdout-04'],
    relation:'X inverts in training and evaluation groups 1–4, repeats in 5–8, then inverts in 9–12. Y has all four first-to-third pairs once per four groups.'},
  {key:'noisy',ids:['holdout-05','holdout-06'],
    relation:'X repeats and Y inverts, with one exception per role and first-bit value in each split. The error fractions are 2/8 and 2/12.'},
  {key:'short',ids:['holdout-07','holdout-08'],
    relation:'Both roles repeat the first bit in position two. Within each role, first and third bits have zero empirical association. In positions 1–3, Y complements X, so an observed first action identifies the better second action under this rule.'},
];
const seedSet=prefix=>Object.fromEntries(templates.map(({key})=>[key,{train:prefix+'/'+key+'/train',eval:prefix+'/'+key+'/eval'}]));
const seeds=seedSet(version);
const replication='replication-1';
const confirmationSeeds=seedSet(version+'/'+replication);
const idHash=(seed,column,i)=>createHash('sha256').update(JSON.stringify([seed,column,i])).digest('hex');
function generate(key,split,source){
  const seed=source[key][split],training=split==='train',n=training?8:12;
  function permute(column,values){
    return Array.from(values,(v,i)=>({v,i,h:idHash(seed,column,i)}))
      .sort((a,b)=>a.h===b.h?a.i-b.i:a.h<b.h?-1:1).map(o=>o.v);
  }
  const repeat=(column,bits,count=n)=>permute(column,bits.repeat(count/bits.length));
  const balanced=column=>repeat(column,'01');
  const flip=v=>v==='1'?'0':'1';
  const pairs=(column,count=n)=>repeat(column,'0123',count).map(z=>Number(z).toString(2).padStart(2,'0'));
  const columns=(rows,i)=>rows.map(row=>row[i]);
  let x,y,u,v,m=balanced('X2'),k=balanced('Y2');
  if(key==='short'){
    const p=pairs('X13');
    x=columns(p,0);u=columns(p,1);
    y=x.map(flip);v=u.map(flip);
    m=x;k=y;
  }else if(key==='reversal'){
    const stages=Array.from({length:n/4},(_,j)=>j);
    x=stages.flatMap(j=>repeat('X1/'+j,'01',4));
    u=x.map((bit,i)=>!training&&i>=4&&i<8?bit:flip(bit));
    const p=stages.flatMap(j=>pairs('Y13/'+j,4));
    y=columns(p,0);v=columns(p,1);
  }else{
    const anchors=pairs('XY1');
    x=columns(anchors,0);y=columns(anchors,1);
    u=x.slice();v=y.map(flip);
    if(key==='noisy'){
      for(const [name,first,third] of [['X',x,u],['Y',y,v]]){
        for(const bit of ['0','1']){
          const positions=first.flatMap((value,i)=>value===bit?[i]:[]);
          const [i]=permute(name+'-error/'+bit,positions);
          third[i]=flip(third[i]);
        }
      }
    }
  }
  function write(name,first,second,third){
    const fourth=training?balanced(name+'4'):[];
    return first.map((bit,i)=>bit+second[i]+third[i]+(fourth[i]??'')).join('');
  }
  return [write('X',x,m,u),write('Y',y,k,v)];
}

function build(source){
  return templates.flatMap(({key,ids})=>{
    const train=generate(key,'train',source),test=generate(key,'eval',source);
    return ids.map((id,i)=>({id,trainA:train[i],trainB:train[1-i],evalA:test[i],evalB:test[1-i]}));
  });
}

export function panel(){return build(seeds);}
export function confirmation(){return build(confirmationSeeds);}
export function generateEvidencePanel(prefix){
  const derived=seedSet(prefix);
  const rows=build(derived);
  check(rows);
  return {generator:version,design:structuredClone(design),seeds:derived,templates:structuredClone(templates),rows};
}

function assertDisjoint(first,second){
  const allSeeds=[seeds,confirmationSeeds].flatMap(s=>Object.values(s).flatMap(pair=>Object.values(pair)));
  assert.equal(new Set(allSeeds).size,16);
  const tapes=rows=>rows.flatMap(({trainA,trainB,evalA,evalB})=>[trainA,trainB,evalA,evalB]);
  const prior=new Set(tapes(first));
  for(const tape of tapes(second))assert.ok(!prior.has(tape),'repeated tape across panels');
}

// Test the delivered tapes directly, without consulting the generation draws.
function check(rows){
  assert.equal(rows.length,8);
  assert.equal(new Set(rows.map(row=>row.id)).size,8);
  const complement=(a,b)=>a!==b;
  for(const [j,{key}] of templates.entries()){
    const [original,mirror]=rows.slice(2*j,2*j+2);
    for(const [split,n,w] of [['train',8,4],['eval',12,3]]){
      const a=original[split+'A'],b=original[split+'B'];
      assert.equal(mirror[split+'A'],b);
      assert.equal(mirror[split+'B'],a);
      for(const tape of [a,b]){
        assert.ok(/^[01]+$/.test(tape)&&tape.length===n*w);
        for(let t=0;t<w;t++){
          const ones=Array.from({length:n},(_,i)=>Number(tape[i*w+t]));
          assert.equal(ones.reduce((s,x)=>s+x,0),n/2);
        }
      }
      const count=Array.from({length:n},(_,i)=>i*w);
      const pairs=(x,y,indices,lag)=>['00','01','10','11'].map(z=>indices.filter(i=>x[i]+y[i+lag]===z).length);
      if(key==='short'){
        for(const tape of [a,b]){
          assert.deepEqual(pairs(tape,tape,count,2),Array(4).fill(n/4));
          assert.ok(count.every(i=>tape[i]===tape[i+1]));
        }
        assert.ok(count.every(i=>[0,1,2].every(t=>complement(a[i+t],b[i+t]))));
      }else if(key==='reversal'){
        for(let i=0;i<n;i+=4){
          const stage=count.slice(i,i+4);
          assert.deepEqual(pairs(b,b,stage,2),[1,1,1,1]);
          assert.equal(stage.filter(p=>a[p]==='1').length,2);
          assert.ok(stage.every(p=>(a[p]===a[p+2])===(split==='eval'&&i===4)));
        }
      }else{
        const errors=Number(key==='noisy'),correct=n/2-errors;
        assert.deepEqual(pairs(a,b,count,0),Array(4).fill(n/4));
        assert.deepEqual(pairs(a,a,count,2),[correct,errors,errors,correct]);
        assert.deepEqual(pairs(b,b,count,2),[errors,correct,correct,errors]);
      }
    }
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const rows=panel();
  check(rows);
  const artifact={version,design,seeds,templates,rows};
  if(process.argv[2]==='--freeze'){
    mkdirSync(location,{recursive:true});
    writeFileSync(file,JSON.stringify(artifact,null,2)+'\n',{flag:'wx'});
  }
  const persisted=JSON.parse(readFileSync(file,'utf8'));
  check(persisted.rows);
  assert.deepEqual(persisted,artifact);
  const other=confirmation();
  check(other);
  assertDisjoint(rows,other);
  const second={version,replication,design,seeds:confirmationSeeds,templates,rows:other};
  if(process.argv[2]==='--freeze-confirmation'){
    writeFileSync(confirmationFile,JSON.stringify(second,null,2)+'\n',{flag:'wx'});
  }
  const replica=JSON.parse(readFileSync(confirmationFile,'utf8'));
  check(replica.rows);
  assertDisjoint(persisted.rows,replica.rows);
  assert.deepEqual(replica,second);
  console.log(JSON.stringify({status:'PASS',version,templates:templates.length,rows:rows.length,train:32,eval:36,confirmationRows:other.length,replication}));
}
