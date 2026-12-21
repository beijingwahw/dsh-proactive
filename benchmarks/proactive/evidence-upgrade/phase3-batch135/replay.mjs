import {packVerifiedSeries,unpackVerifiedSeries} from '../../../../src/runtime/file-paired-coupling.ts';
import {RetentionFilter} from '../../../../src/runtime/file-paired-retention.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
const read=p=>readFileSync(new URL(p,import.meta.url));
const spec=JSON.parse(read('protocol.json'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const worlds=[];
for(const x of [.1,.3,.5,.7,.9])for(const y of [.1,.3,.5,.7,.9])for(const r of [-.75,0,.75]){
  const p=x*y+Math.abs(r)*((r<0?Math.max(0,x+y-1):Math.min(x,y))-x*y);
  worlds.push([1-x-y+p,y-p,x-p,p]);
}
function extract(w,cfg,i){
  const r=w.saved.records[0],a=JSON.parse(w.receipt);
  const picked=cfg.scopes.indexOf(r.decision.chosenModel);
  const paid=i%4===0,first=cfg.scopes.indexOf(w.saved.config.scopes[0]);
  assert.equal(r.task.id,a.id);
  assert.equal(r.task.id,cfg.series+'-'+(i+32));
  assert.equal(w.saved.config.tenantId,cfg.tenantId);
  assert.equal(w.result.decisionId,r.decision.id);
  assert.equal(w.result.operationId,r.operationId);
  assert.equal(w.result.queryId,r.information.decision.id);
  assert.equal(r.information.attempts,Number(paid));
  assert.equal(a.enable,paid);
  assert.ok(r.applied&&r.verdict.conditionalEligible);
  assert.equal(r.decision.context.actionRandomization.stage,'action');
  const read=r.information.observation;
  if(paid){
    assert.equal(read.scope,cfg.scopes[first]);
    assert.equal(read.bytes,r.observation.files[read.scope]);
    assert.equal(read.decisionId,r.information.decision.id);
  }
  return {first,picked,paid,hit:r.verdict.goalAchieved,inspected:paid?read.qualifies:null,
    numerator:r.decision.context.actionRandomization.numerator};
}
function decode(seed,bytes){
  const {actions,extra}=unpackVerifiedSeries(bytes);
  const model=new RetentionFilter('adapt',worlds,seed);
  const marginal=k=>worlds.reduce((v,q,i)=>v+q[k]*seed[i],0);
  const ref=Number(marginal(1)-marginal(2)>1e-12);
  const steps=actions.map((a,i)=>{
    const p=model.plan(ref,null);
    if(!a.paid)assert.equal(a.first,p.preferred);
    const labels=[null,null];
    if(a.paid)labels[a.first]=a.inspected;
    labels[a.picked]=a.hit;
    const retained=model.observe(labels);
    return {labels,retained,joint:p.joint,forecasts:p.forecasts,posterior:i%32===31?model.snapshot():null};
  });
  return {actions,steps,extra};
}
const cases=[];
for(const [batch,mode] of Object.entries(spec.arms)){
  const folder='../phase3-batch'+batch+'/';
  const manifest=JSON.parse(read(folder+'binding.json'));
  function trusted(name){
    const bytes=read(folder+name);
    assert.equal(sha(bytes),manifest['benchmarks/proactive/evidence-upgrade/phase3-batch'+batch+'/'+name]);
    return bytes;
  }
  for(const c of JSON.parse(trusted('inputs.json')).cases){
    const t=JSON.parse(gunzipSync(trusted('traces/'+c.key+'-'+mode+'.json.gz')));
    const evals=t.windows.slice(32);
    const actions=evals.map((w,i)=>extract(w,t.cfg,i));
    const row={batch,key:c.key};
    for(const encoding of ['identity','reflected']){
      const raw=packVerifiedSeries(encoding,actions);
      const {actions:recovered,steps,extra}=decode(t.checkpoints[0].weights,raw);
      assert.deepEqual(recovered,actions);
      for(const [i,s] of steps.entries()){
        const w=evals[i],a=JSON.parse(w.receipt);
        assert.deepEqual(s.forecasts,a.retention.forecasts);
        assert.deepEqual(s.joint,a.retention.joint);
        assert.deepEqual(s.labels,w.result.labels);
        assert.deepEqual(s.retained,w.result.retained);
        if(s.posterior)assert.deepEqual(s.posterior,t.checkpoints[(i+1)/32].retention);
      }
      row[encoding]={bytes:raw.length,extra,payload:Buffer.from(raw).toString('base64')};
    }
    cases.push(row);
  }
}
const result={scope:'post-hoc exact replay',cases};
if(process.argv[2]==='--record')writeFileSync(new URL('series.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('series.json')));
console.log(cases.length,'series with exact draws, decisions, forecasts and filtering states');
