// Conditional-on-the-realized-prefix diagnostic. The function receives no
// verifier-only labels, raw file bodies, scenario name or future revisions.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';

function opportunity({preferred,selected,hit,inspection}) {
  assert.equal(typeof hit,'boolean');
  assert.ok(['s0','s1'].includes(preferred)&&['s0','s1'].includes(selected));
  const compatible=[];
  for(const s0 of [false,true])for(const s1 of [false,true]){
    const z={s0,s1};
    if(z[selected]!==hit)continue;
    if(inspection!==null&&z[preferred]!==inspection)continue;
    compatible.push(Number(!z[preferred]&&z[preferred==='s0'?'s1':'s0']));
  }
  if(!compatible.length)throw Error('inconsistent observations');
  return [Math.min(...compatible),Math.max(...compatible)];
}

function project(row){
  const {priorDecision:prior,decision,information,verdict,task}=row;
  assert.ok(row.applied&&verdict.conditionalEligible&&row.observation.at<=task.deadlineAt);
  const preferred=prior.context.actionDistribution.preferred;
  const read=information.observation;
  if(read){
    assert.equal(read.scope,preferred);
    assert.equal(read.bytes,row.observation.files[read.scope]);
    assert.equal(typeof read.qualifies,'boolean');
    assert.ok(read.at<=task.deadlineAt);
  }
  return {preferred,selected:decision.chosenModel,hit:verdict.goalAchieved,inspection:read?.qualifies??null};
}

function check(){
  for(const preferred of ['s0','s1'])for(const hit of [false,true]){
    const same={preferred,selected:preferred,hit,inspection:null};
    assert.deepEqual(opportunity(same),hit?[0,0]:[0,1]);
    assert.throws(()=>opportunity({...same,inspection:!hit}),/inconsistent/);
    const other={...same,selected:preferred==='s0'?'s1':'s0'};
    assert.deepEqual(opportunity(other),hit?[0,1]:[0,0]);
    assert.deepEqual(opportunity({...other,inspection:false}),hit?[1,1]:[0,0]);
  }
  const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
  const groups={};
  for(const {key,cohort,swapped} of read('diagnostic.json').paths){
    const data=groups[cohort]??={};
    const path='./'+(swapped?'mirror':'traces')+'/'+key+'-guard.json.gz';
    const rows=JSON.parse(gunzipSync(readFileSync(new URL(path,import.meta.url)))).state.records;
    for(const row of rows.slice(8)){
      const evidence=project(row);
      const [lo,hi]=opportunity(evidence);
      const bucket=evidence.inspection===null?'unpaid':'paid';
      const total=data[bucket]??={windows:0,lower:0,upper:0,unidentified:0};
      total.windows++;total.lower+=lo;total.upper+=hi;total.unidentified+=hi-lo;
      // Only the independent verifier can check coverage. Flipping the
      // unused fact may never change the bounds.
      const truth=row.verdict.accepted;
      const target=evidence.preferred,other=target==='s0'?'s1':'s0';
      const actual=Number(!truth[target]&&truth[other]);
      assert.ok(lo<=actual&&actual<=hi);
      for(const scope of [target,other]){
        if(scope===evidence.selected||scope===target&&evidence.inspection!==null)continue;
        truth[scope]=!truth[scope];
        assert.deepEqual(project(row),evidence);
        truth[scope]=!truth[scope];
      }
    }
  }
  return groups;
}
const result=check();
if(process.argv.includes('--record'))
  writeFileSync(new URL('./partial.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(readFileSync(new URL('./partial.json',import.meta.url))));
console.log(JSON.stringify(result));
