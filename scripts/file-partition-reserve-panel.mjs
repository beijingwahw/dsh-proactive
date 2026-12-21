// Post-hoc transfer design. Freeze the task labels before running any policies.
// This generator has no access to policy code, prior scores or action tapes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateEvidencePanel,panel,confirmation} from './file-evidence-investment-panel.mjs';
import {streamPanel} from './file-evidence-stream-panel.mjs';
import {reliabilityPanels} from './file-evidence-reliability-panel.mjs';
import {jointPanels} from './file-joint-panel.mjs';
import {crossPanels} from './file-cross-panel.mjs';
import {marginalPanels} from './file-marginal-panel.mjs';
import {filterPanels} from './file-filter-panel.mjs';
import {contingentPanels} from './file-contingent-panel.mjs';
import {partitionPanels} from './file-partition-panel.mjs';
import {independentGroups,split} from './file-partition-iid-panel.mjs';

const file=new URL('../benchmarks/proactive/evidence-upgrade/partition-confirmation-v1/reserve-panels.json',import.meta.url);
const version='file-partition-reserve.v1';
const protocol={
  policies:['reserve','partition','free','frozen','baseline','prior'],
  protection:'reserve minus partition',acquisition:'reserve minus free',online:'reserve minus frozen',
  primary:'reserve minus baseline',transfer:'reserve minus prior',
  roles:'partition uses the adaptive signed partition posterior with optional paid peer inspections. reserve changes only the pricing of these inspections. free uses partition without inspections. frozen permits inspections under the original partition pricing and freezes the training posterior between groups. baseline and prior are the previous contingent policies with paid inspections, respectively online and frozen between groups. All six condition on acquired labels within each group.',
  reserve:'For pricing each read, retain the peer signal with probability 1/2 and allow a worst case of an uninformative read with probability 1/2. In either case spend the grant and pay 0.4. Keep the selected action label. During execution always release every successful inspection. Do not censor observations or draw extra randomness.',
  scope:'The online and acquisition contrasts involve a change in pricing as well as the named control. Report them as policy comparisons. Do not infer an isolated learning or inspection effect.',
  sampling:'Alternate balanced and independent panels, starting with balanced. Reject complete role tapes shared with any of the 61 preceding panels or a previously accepted panel. Try /test-N, then /test-N/retry-K with K increasing from 1. Allow the intended mirrors within each panel.',
  unit:'Sum verified net evaluation work credits across rows. Include each orientation once. Ordinary training and the 36-window budgets are shared. Charge 0.2 reasoning, 0.1 waiting, 1 execution, 0.4 verification, 0.5 per failure and 0.4 per paid inspection. Each verified goal earns 10.',
  verification:'Reuse the paired-horizon.v1 action draws and lock the current action before any optional inspection. Run the first panel on disk and check all decisions against independent replay. Simulate all eight panels and include the first panel once in pooled results.',
  thresholds:'Require strictly positive protection, acquisition, online, primary and transfer both on the first disk panel and pooled. Report all contrasts per panel, by balance type and by mechanism even on failure. No automatic promotion.',
  automaticPromotion:false,
};

function independentRows(prefix,templates){
  return templates.flatMap(({key,ids})=>{
    const train=split(prefix,key,'train'),test=split(prefix,key,'eval');
    return ids.map((id,k)=>({id,trainA:train[k],trainB:train[1-k],evalA:test[k],evalB:test[1-k]}));
  });
}
function generate(){
  const balanced=partitionPanels(),independent=independentGroups();
  assert.equal(balanced.sha256,'3d92c294dbd7c48054e05c449e004abc864bd89431f9650c1de38ede3b14288b');
  assert.equal(independent.sha256,'692841815bc7c317eebdc6030a7a6f3267f5095e2abf0b2e19c1e05f56f200c6');
  const earlier=[panel(),confirmation(),streamPanel(),...reliabilityPanels(),...jointPanels().panels,
    ...crossPanels().panels,...marginalPanels().panels,...filterPanels().panels,...contingentPanels().panels,
    ...balanced.panels,...independent.panels];
  assert.equal(earlier.length,61);
  const seen=new Set();
  function admit(rows){
    const tapes=new Set(rows.flatMap(r=>[r.trainA,r.trainB,r.evalA,r.evalB]));
    for(const tape of tapes)if(seen.has(tape))return false;
    for(const tape of tapes)seen.add(tape);
    return true;
  }
  for(const rows of earlier)assert.ok(admit(rows),'repeated tape in prior panels');
  const templates=balanced.templates.map(({key,ids,relation},k)=>{
    const other=independent.templates[k];
    assert.equal(key,other.key);
    assert.deepEqual(ids,other.ids);
    return {key,ids,relation:{balanced:relation,independent:other.relation}};
  });
  const design={...balanced.design,kind:'post-hoc synthetic robustness transfer',
    sampling:{balanced:balanced.design.sampling,independent:independent.design.sampling},
    balance:{balanced:balanced.design.balance,independent:independent.design.balance},
    limitations:'Synthetic tasks with dependent mirrors and shared draws. The independent generator imposes no exact balance. No population benefit or causal effect is inferred.'};
  const balance=[],panels=[],prefixes=[],retries=[];
  for(let i=0;i<8;i++){
    const kind=i%2===0?'balanced':'independent';
    for(let retry=0;;retry++){
      const prefix=version+'/test-'+(i+1)+(retry?'/retry-'+retry:'');
      const rows=kind==='balanced'?generateEvidencePanel(prefix).rows:independentRows(prefix,templates);
      if(!admit(rows))continue;
      balance.push(kind);
      panels.push(rows);
      prefixes.push(prefix);
      retries.push(retry);
      break;
    }
  }
  return {version,generator:{balanced:balanced.generator,independent:independent.generator},
    design,templates,balance,prefixes,retries,protocol,panels};
}
const encode=data=>Buffer.from(JSON.stringify(data,null,2)+'\n');
export function reservePanels(){
  const expected=generate(),raw=readFileSync(file);
  assert.ok(raw.equals(encode(expected)),'frozen reserve panels changed');
  const {panels,balance,templates}=JSON.parse(raw);
  assert.equal(panels.length,8);
  for(const [i,rows] of panels.entries()){
    assert.equal(balance[i],i%2===0?'balanced':'independent');
    assert.equal(rows.length,8);
    assert.deepEqual(rows.map(r=>r.id),templates.flatMap(t=>t.ids));
    for(const [k,{key}] of templates.entries()){
      const [first,mirror]=rows.slice(2*k,2*k+2);
      for(const [phase,n,w] of [['train',8,4],['eval',12,3]]){
        const a=first[phase+'A'],b=first[phase+'B'];
        assert.equal(mirror[phase+'A'],b);
        assert.equal(mirror[phase+'B'],a);
        for(const bits of [a,b]){
          assert.ok(/^[01]+$/.test(bits)&&bits.length===n*w);
          if(balance[i]==='balanced')for(let t=0;t<w;t++){
            const ones=Array.from({length:n},(_,j)=>bits[w*j+t]).filter(x=>x==='1');
            assert.equal(ones.length,n/2);
          }
        }
        for(let j=0;j<n;j++){
          const p=w*j;
          if(key==='persistent'){
            assert.equal(a[p],a[p+2]);
            assert.notEqual(b[p],b[p+2]);
          }else if(key==='reversal')assert.equal(a[p]===a[p+2],phase==='eval'&&j>=4&&j<8);
          else if(key==='short'){
            assert.equal(a[p],a[p+1]);
            for(let t=0;t<3;t++)assert.notEqual(a[p+t],b[p+t]);
          }else assert.equal(key,'noisy');
        }
      }
    }
  }
  return {...expected,sha256:createHash('sha256').update(raw).digest('hex')};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--freeze')writeFileSync(file,encode(generate()),{flag:'wx'});
  const {sha256,panels,balance,retries}=reservePanels();
  console.log(JSON.stringify({sha256,panels:panels.length,rows:panels.flat().length,balance,retries}));
}
