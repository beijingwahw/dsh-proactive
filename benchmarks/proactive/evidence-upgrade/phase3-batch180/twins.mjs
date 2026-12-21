// Post hoc synthetic counterexample on one unchanged historical prefix.
// Recompute every dispatch and learning update. Never send a simulated event
// to the native ledger. The measured benchmark lives in separate files.
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {InspectionPurchase} from '../../../../src/runtime/file-inspection-purchase.ts';
import {sampleFileAction} from '../../../../src/runtime/file-action-sampling.ts';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const read=name=>readFileSync(new URL(name,import.meta.url));
const trace=name=>JSON.parse(gunzipSync(read(name+'.json.gz')));
const inputs=JSON.parse(read('inputs.json'));
const prior=JSON.parse(read('../phase3-batch172/prior.json'));
const i=inputs.eligible.indexOf(5);
assert.ok(i>=0);
const change=3;
const replacement=inputs.cases[4*i].values[97][0];
assert.equal(inputs.dates[i][104+change],'2026-12-03');
const audit=JSON.parse(read('audits/'+i+'.json'));
const results=[];
for(let k=0;k<4;k++){
  const c=inputs.cases[4*i+k],flip=k%2;
  const pre=trace('traces/'+i+'-'+k+'-random').days.slice(32);
  const direct=trace('native/'+i+'-'+k+'-never');
  const history=pre.map(x=>x.state.samples[0]).concat(direct.days.map(x=>x.w.sample));
  const anchor=hash([direct.saved.head,audit.head]);
  const run=(mode,edit)=>{
    const old=trace('future/'+i+'-'+k+'-'+mode);
    const scope=hash([inputs.protocol,i,k,old.series,c.key,anchor]);
    const policy=new InspectionPurchase(prior,history,{scope,mode,flips:c.flips});
    const path=[];
    for(let j=0;j<16;j++){
      const {key,plan}=policy.plan();
      const paid=plan.action>=2;
      const labels=c.values[96+j].slice();
      if(edit&&j===change)labels[flip]=replacement;
      const first=plan.first,draw=c.draws[96+j][1];
      const inspected=paid?labels[first]<=1000:null;
      const roles=[String(first),String(1-first)];
      const chosen=Number(sampleFileAction(roles,roles[Number(inspected===false)],draw).chosen);
      const fact={draw,chosen,inspected,hit:labels[chosen]<=1000};
      if(!edit||mode==='never'||j<change){
        assert.deepEqual(fact,old.days[j].w.fact);
        assert.equal(plan.action,JSON.parse(old.days[j].admission).plan.action);
      }
      // Synthetic receipt. Its digest is local and says nothing about
      // unchosen files. It cannot authorize production settlement.
      const binding=hash(['simulation',key,j,fact]);
      policy.settle({key,binding,fact});
      path.push({key,action:plan.action,fact});
    }
    return path;
  };
  const visible=run('never',false);
  assert.deepEqual(run('never',true),visible);
  const actual=run('support',false),other=run('support',true);
  assert.equal(visible[change].fact.chosen,1-flip);
  assert.equal(actual[change].key,other[change].key);
  results.push({visible,actual,other});
}
console.log(JSON.stringify(results));
