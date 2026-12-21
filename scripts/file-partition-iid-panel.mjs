// Scorer-only post-hoc stress test. Freeze before scoring. No policy or runner imports.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {panel,confirmation} from './file-evidence-investment-panel.mjs';
import {streamPanel} from './file-evidence-stream-panel.mjs';
import {reliabilityPanels} from './file-evidence-reliability-panel.mjs';
import {jointPanels} from './file-joint-panel.mjs';
import {crossPanels} from './file-cross-panel.mjs';
import {marginalPanels} from './file-marginal-panel.mjs';
import {filterPanels} from './file-filter-panel.mjs';
import {contingentPanels} from './file-contingent-panel.mjs';
import {partitionPanels} from './file-partition-panel.mjs';

const path=new URL('../benchmarks/proactive/evidence-upgrade/partition-confirmation-v1/independent-groups.json',import.meta.url);
const version='file-partition-independent-groups.v1';
const relations={
  persistent:'X repeats position one in position three. Y inverts it.',
  reversal:'X inverts in training and evaluation groups 1–4, repeats in 5–8 and inverts in 9–12. Y has a fresh fair third bit.',
  noisy:'As in persistent, then flip the third bit independently per role and group with probability 1/4 in training and 1/6 in evaluation.',
  short:'X repeats position one in position two and has an independent fair third bit. Y complements X in positions 1–3.',
};
const protocol={
  primary:'partition minus baseline',online:'partition minus frozen',acquisition:'partition minus free',
  maskedVsFree:'masked minus free',paidVsMasked:'partition minus masked',
  policies:['partition','free','frozen','baseline','masked'],
  roles:'partition pays for optional peer observations. free disables inspection. frozen freezes the training partition posterior across groups and updates within each group. baseline is the preceding contingent policy. masked precommits to the same contingent planning as partition on its own visible history. Each proposed inspection forfeits the grant with no peer label or fee.',
  identity:'Report acquisition = paidVsMasked + maskedVsFree in net evaluation work credits per panel and pooled.',
  sampling:'Reject only a complete role tape repeated across panels, including the 53 preceding panels. Try /test-N then /test-N/retry-K for increasing K starting at 1.',
  unit:'Report net evaluation work credits for each contrast per panel and pooled over all eight panels. Include each mirror once. The shared ordinary training costs are equal.',
  verification:'Post-hoc synthetic robustness stress test. Reuse the earlier paired-horizon.v1 action draws across arms, rows and panels. Lock the action before optional inspection.',
  thresholds:'Report every contrast regardless of sign. No automatic promotion.',
};
export function split(prefix,key,phase){
  const training=phase==='train';
  let a='',b='';
  for(let i=0;i<(training?8:12);i++){
    // Exact reduction for 1/6. Re-draw only this variate on overflow.
    function draw(column,sides=2){
      const limit=256-256%sides;
      for(let j=0;;j++){
        const input=JSON.stringify([prefix,key,phase,i,column,j]);
        const byte=createHash('sha256').update(input).digest()[0];
        if(byte<limit)return byte%sides;
      }
    }
    const short=key==='short';
    const x=draw('X1'),y=short?1-x:draw('Y1');
    const m=short?x:draw('X2'),n=short?y:draw('Y2');
    let u=x,v=1-y;
    if(short){
      u=draw('X3');
      v=1-u;
    }else if(key==='reversal'){
      u=!training&&i>=4&&i<8?x:1-x;
      v=draw('Y3');
    }else if(key==='noisy'){
      if(draw('X-error',training?4:6)===0)u=1-u;
      if(draw('Y-error',training?4:6)===0)v=1-v;
    }else assert.equal(key,'persistent');
    a+=''+x+m+u+(training?draw('X4'):'');
    b+=''+y+n+v+(training?draw('Y4'):'');
  }
  return [a,b];
}
function generate(){
  const reference=partitionPanels();
  assert.equal(reference.sha256,'3d92c294dbd7c48054e05c449e004abc864bd89431f9650c1de38ede3b14288b');
  const earlier=[panel(),confirmation(),streamPanel(),...reliabilityPanels(),...jointPanels().panels,
    ...crossPanels().panels,...marginalPanels().panels,...filterPanels().panels,
    ...contingentPanels().panels,...reference.panels];
  assert.equal(earlier.length,53);
  const seen=new Set();
  function admit(rows){
    const tapes=rows.flatMap(({trainA,trainB,evalA,evalB})=>[trainA,trainB,evalA,evalB]);
    if(tapes.some(tape=>seen.has(tape)))return false;
    for(const tape of tapes)seen.add(tape);
    return true;
  }
  for(const p of earlier)assert.ok(admit(p),'earlier complete tape collision');
  const templates=reference.templates.map(({key,ids})=>({key,ids,relation:relations[key]}));
  const design={...reference.design,
    kind:'post-hoc synthetic robustness stress test',
    sampling:'With replacement. For each variate use the first byte of SHA-256 of JSON.stringify([prefix,key,phase,zeroBasedGroup,column,retry]). Retry from zero until the byte is below the largest multiple of the number of sides no greater than 256. Return the residue modulo sides. An error occurs for residue zero.',
    balance:'Independent fair first bits and nuisance bits per group and role except for the stated structural relations. No exact balancing of counts, pairs or errors. The reversal schedule is fixed.',
    limitations:'Synthetic mechanism test with dependent mirrors and reused action draws. No population frequency, policy superiority or causal effect is inferred.',
  };
  const prefixes=[],retries=[],panels=[];
  for(let index=1;index<=8;index++){
    for(let retry=0;;retry++){
      const prefix=version+'/test-'+index+(retry?'/retry-'+retry:'');
      const rows=templates.flatMap(({key,ids})=>{
        const train=split(prefix,key,'train'),test=split(prefix,key,'eval');
        return ids.map((id,j)=>({id,trainA:train[j],trainB:train[1-j],evalA:test[j],evalB:test[1-j]}));
      });
      if(!admit(rows))continue;
      prefixes.push(prefix);
      retries.push(retry);
      panels.push(rows);
      break;
    }
  }
  return {version,generator:version,design,templates,prefixes,retries,protocol,panels};
}
const encode=tasks=>Buffer.from(JSON.stringify(tasks,null,2)+'\n');
// Audit the saved strings directly. Random outcomes such as the number of
// noisy flips, first-bit balance and accidental within-panel ties are unrestricted.
function checkRows({templates,panels}){
  assert.deepEqual(templates.map(t=>t.key),Object.keys(relations));
  assert.equal(panels.length,8);
  for(const rows of panels){
    assert.deepEqual(rows.map(r=>r.id),templates.flatMap(t=>t.ids));
    for(const [j,{key}] of templates.entries()){
      const [first,mirror]=rows.slice(2*j,2*j+2);
      for(const [phase,n,width] of [['train',8,4],['eval',12,3]]){
        const a=first[phase+'A'],b=first[phase+'B'];
        assert.equal(mirror[phase+'A'],b);
        assert.equal(mirror[phase+'B'],a);
        for(const tape of [a,b])assert.ok(/^[01]+$/.test(tape)&&tape.length===width*n);
        for(let i=0;i<n;i++){
          const p=i*width;
          if(key==='persistent'){
            assert.equal(a[p],a[p+2]);
            assert.notEqual(b[p],b[p+2]);
          }else if(key==='reversal'){
            assert.equal(a[p]===a[p+2],phase==='eval'&&i>=4&&i<8);
          }else if(key==='short'){
            assert.equal(a[p],a[p+1]);
            for(let t=0;t<3;t++)assert.notEqual(a[p+t],b[p+t]);
          }
        }
      }
    }
  }
}
export function independentGroups(){
  const expected=generate(),raw=readFileSync(path);
  assert.ok(raw.equals(encode(expected)),'independent groups changed');
  checkRows(JSON.parse(raw));
  return {...expected,sha256:createHash('sha256').update(raw).digest('hex')};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--freeze')writeFileSync(path,encode(generate()),{flag:'wx'});
  const {sha256,panels,retries}=independentGroups();
  console.log(JSON.stringify({sha256,panels:panels.length,rows:panels.flat().length,retries}));
}
