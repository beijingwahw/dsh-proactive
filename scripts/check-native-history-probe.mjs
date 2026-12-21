import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';

const dir=fileURLToPath(new URL('../benchmarks/proactive/evidence-upgrade/phase3-batch74/mechanism/',import.meta.url));
const read=name=>{
  const bytes=fs.readFileSync(path.join(dir,name));
  return JSON.parse(name.endsWith('.gz')?gunzipSync(bytes):bytes);
};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const protocol=read('protocol.json'), scopes=['root','secondary'], grid=2**48;
assert.equal(protocol.version,'synthetic-history-probe.v1');
assert.equal(protocol.informationBudget,1);
assert.deepEqual(protocol.scopes,scopes);
assert.deepEqual(read('world-a-tape.json'),read('world-b-tape.json'));
const paired={}, worlds={};
for (const [worldIndex,panel] of protocol.panels.entries()) {
  const data=read(panel.id+'.json'), tape=read(panel.id+'-tape.json');
  assert.deepEqual(read('runs/'+panel.id+'-tape.json'),tape);
  assert.equal(panel.train,6);
  assert.equal(panel.parents,15);
  assert.equal(data.rows.length,16);
  const blobs=Object.fromEntries(Object.entries(data.blobs).map(([key,value])=>{
    const b=Buffer.from(value,'base64');assert.equal(sha(b),key);return [key,b];
  }));
  worlds[panel.id]={};
  for (const [mode,information,dispatch] of protocol.arms) {
    const run=read('runs/'+[panel.id,mode,information,dispatch,'joint-pair.v1'].join('-')+'.json.gz');
    assert.equal(run.config.informationBudget,1);
    assert.deepEqual(run.config.scopes,scopes);
    assert.equal(run.config.mode,mode);
    assert.equal(run.records.length,15);
    const tenant='release-weeks-'+sha(JSON.stringify([protocol.sourceKind,panel.paths]));
    assert.equal(run.config.tenantId,tenant);
    let queries=0, attempts=0, episodeNet=0, cost=0, hits=0, probe;
    for (const [i,r] of run.records.entries()) {
      const row=data.rows[i+1], last=data.rows[i];
      const labels=row.blobs.map((id,j)=>!blobs[id].equals(blobs[last.blobs[j]]));
      assert.deepEqual(labels,scopes.map((_,j)=>i>=6&&j===worldIndex));
      const start=10000+i*3000;
      assert.deepEqual(r.task,{id:'step-'+(i+1),phase:i<6?'train':'eval',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000});
      assert.equal(row.commit,r.task.id);
      assert.equal(r.prior.at,start);
      assert.equal(r.query.at,start);
      assert.equal(r.action.at,start+1000);
      assert.equal(r.verifiedAt,start+1000);
      assert.equal(r.entry,i%2?'prospective':'ordinary');
      assert.equal(r.restarted,i===5||i===14);
      assert.deepEqual(r.prior.context.baselineDigests,Object.fromEntries(scopes.map((s,j)=>[s,last.blobs[j]])));
      assert.equal(r.action.context.priorDecisionId,r.prior.id);
      assert.equal(r.action.context.informationDecisionId,r.query.id);
      assert.deepEqual(r.verificationReads,scopes);
      const inspected=r.query.chosenModel;
      const paid=inspected!=='none';
      assert.deepEqual(r.queryReads,paid?[inspected.slice(8)]:[]);
      assert.equal(r.queryAttempts.length,Number(paid));
      if(paid){
        assert.ok(i>=6&&i<14);
        assert.equal(r.queryArtifact.decisionId,r.query.id);
        assert.equal(r.queryArtifact.operationId,r.queryOperation);
        assert.equal(r.queryArtifact.digest,row.blobs[scopes.indexOf(r.queryArtifact.scope)]);
      }else assert.equal(r.queryArtifact,null);
      queries+=Number(paid);
      const executed=!r.dispatchSkipped;
      const chosen=r.action.chosenModel, j=scopes.indexOf(chosen);
      assert.ok(j>=0);
      const hit=executed&&labels[j];
      assert.equal(r.attempts.length,Number(executed));
      assert.deepEqual(r.actionReads,executed?[chosen]:[]);
      if(executed){
        assert.equal(r.operation,'op1.'+sha(JSON.stringify([tenant,r.task.id,'verify-window-v1'])));
        assert.deepEqual(r.artifact,{version:'file-change.v1',taskId:r.task.id,decisionId:r.action.id,
          operationId:r.operation,scope:chosen,digest:row.blobs[j]});
      }else assert.equal(r.artifact,null);
      assert.equal(r.observedGoal,executed?hit:null);
      const costTenths=7+4*Number(paid)+10*Number(executed)+5*Number(executed&&!hit);
      const opportunity=labels.some(Boolean)&&!hit?20:0;
      const netTenths=100*Number(hit)-costTenths-opportunity;
      assert.ok(Math.abs(netTenths/10-r.reportedNet)<1e-12);
      attempts+=Number(executed); cost+=costTenths; episodeNet+=netTenths; hits+=Number(hit);
      if(i!==14)continue;
      assert.equal(queries,1);
      assert.equal(paid,false);
      assert.deepEqual(r.query.candidates,['none']);
      assert.deepEqual(r.query.behaviorProbabilities,{none:1});
      assert.deepEqual(last.blobs,scopes.map(()=>sha('anchor')));
      const counts=[6,0,0,0];
      if(mode==='full')counts[worldIndex===0?2:1]=8;
      if(mode==='shuffled')counts[worldIndex===0?1:2]=8;
      if(mode==='reset')counts[0]=0;
      assert.deepEqual(r.prior.context.windowForecast.joint.counts,counts);
      const total=counts.reduce((a,b)=>a+b)+2;
      const ps={root:(counts[2]+counts[3]+1)/total,secondary:(counts[1]+counts[3]+1)/total};
      assert.deepEqual(r.prior.predictions,ps);
      assert.deepEqual(r.action.predictions,ps);
      const threshold=Number(BigInt(ps.root>=ps.secondary?19:1)*BigInt(grid)/20n);
      const law={root:threshold/grid,secondary:1-threshold/grid};
      assert.deepEqual(r.action.behaviorProbabilities,law);
      assert.equal(r.action.context.actionRandomization.numerator,tape[row.commit].action);
      assert.equal(chosen,tape[row.commit].action<threshold?'root':'secondary');
      for(const scope of scopes) {
        const probability=125*ps[scope]>15?law[scope]:0;
        assert.equal(r.action.context.dispatch.probabilities['execute:'+scope],probability);
      }
      assert.equal(executed,125*ps[chosen]>15);
      // Skip on a changed window costs 2.7. A hit adds 11 relative to
      // skipping and an unsuccessful execution subtracts another 1.5.
      const dispatchLaw=r.action.context.dispatch.probabilities;
      const mean=-2.7+11*dispatchLaw['execute:'+scopes[worldIndex]]-1.5*dispatchLaw['execute:'+scopes[1-worldIndex]];
      probe={task:r.task,baseline:r.prior.context.baselineDigests,query:inspected,predictions:ps,chosen,executed,hit,
        net:netTenths/10,integratedNet:Number(mean.toFixed(9))};
    }
    assert.equal(queries,1);
    worlds[panel.id][mode]={probe,episodeNet:episodeNet/10,episodeCost:cost/10,attempts,queries,hits};
  }
}
for(const [mode] of protocol.arms) {
  const a=worlds['world-a'][mode], b=worlds['world-b'][mode];
  assert.deepEqual(a.probe.task,b.probe.task);
  assert.deepEqual(a.probe.baseline,b.probe.baseline);
  const mean=(x,y)=>Number(((x+y)/2).toFixed(9));
  paired[mode]={meanProbe:mean(a.probe.net,b.probe.net),meanIntegratedProbe:mean(a.probe.integratedNet,b.probe.integratedNet),
    meanEpisode:mean(a.episodeNet,b.episodeNet)};
}
assert.ok(paired.full.meanIntegratedProbe>2.05);
for(const mode of ['static','reset','frozen'])assert.ok(Math.abs(paired[mode].meanIntegratedProbe-2.05)<1e-9);
assert.ok(paired.shuffled.meanIntegratedProbe<2.05);
const result={kind:'synthetic matched histories; equal world weights',historyIndependentCeiling:2.05,paired,worlds};
const out=path.join(dir,'probe-results.json');
if(process.argv.includes('--record'))fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
else assert.deepEqual(result,read('probe-results.json'));
console.log(JSON.stringify(paired));
