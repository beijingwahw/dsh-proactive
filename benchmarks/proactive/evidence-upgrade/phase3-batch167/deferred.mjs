// Evaluator-only archive replay. The policy receives a prefix of factual
// observations and has to commit its review before inspecting future labels.
import { InspectionTrial } from '../../../../src/runtime/file-inspection-factorial-trial.ts';
import { sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
import { readFileSync } from 'node:fs';
import { DeferredInspection } from '../../../../src/runtime/file-inspection-deferred.ts';
import { MatchedInspection } from '../../../../src/runtime/file-inspection-factorial.ts';
import { InspectionArchive } from '../../../../src/runtime/file-inspection-archive.ts';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url)));
const prior=read('prior');
const inventory=read('inventory');
const uses=['reconcile','learn','both'];
for(const batch of [155,156,158,159,160,162,163,164,165,166,167]){
  const root='../phase3-batch'+batch+'/';
  const {cases,protocol}=read(root+'inputs'),{tapes}=read(root+'protocol');
  for(let k=0;k<4;k++){
    const panel=cases.filter((_,j)=>j%4===k);
    const trial=new InspectionTrial(prior,'none',panel.map(x=>x.key),protocol);
    const simulate=(i,p)=>{
      const first=p.quotes.map(q=>q.first);
      return panel.map((x,j)=>{
        const draw=x.draws[i][1],a=first[j];
        const inspected=j===p.selected?x.values[i][a]<=1000:null;
        const roles=[String(a),String(1-a)];
        const chosen=Number(sampleFileAction(roles,roles[Number(inspected===false)],draw).chosen);
        return {draw,chosen,inspected,hit:x.values[i][chosen]<=1000};
      });
    };
    for(let i=0;i<64;i++){
      const p=trial.plan(panel.map(x=>i<32?x.swaps[i]:0),tapes[k][i]);
      trial.settle(simulate(i,p));
    }
    const spec=trial.audit();
    for(const use of uses){
      const args=[use,protocol,panel.map(x=>x.key),spec.cells,spec.weights];
      const controller=new DeferredInspection(...args),early=new MatchedInspection(...args);
      const path=[];
      // Independent host for each policy. On old data the host alone looks
      // up a bit, on B167 it reopens the bound revision through the archive.
      const host=new DatabaseSync(':memory:');
      let loads=0;
      const reader=batch===167?new InspectionArchive(host,inventory,1,operation=>{
        loads++;
        return readFileSync(new URL('archive/'+operation+'.json',import.meta.url));
      }):null;
      for(let i=64;i<96;i++){
        const request=controller.offer();
        const q=request.next;
        const answer=q=>({operation:q.operation,revision:q.revision,qualifies:panel[q.stream].values[q.index][1-q.role]<=1000});
        const w=q?(reader?reader.read(q):answer(q)):null;
        if(w)controller.accept(w);
        const coin=tapes[k][i];
        const actual=controller.admit(coin);
        const selected=actual.decision.choice;
        const facts=simulate(i,{quotes:actual.quotes,selected});
        const state=controller.settle(facts);
        const ref=early.offer();
        if(ref.next)early.accept(answer(ref.next));
        const p=early.admit(coin);
        assert.deepEqual(p.decision,actual.decision);
        const other=early.settle(facts);
        if(state.used)assert.deepEqual(state,other);
        path.push({index:i,w,selected,goals:facts.map(f=>f.hit),
          day:request.alternatives?{q:request.alternatives.question.index,p:request.alternatives.p,
            pass:request.alternatives.pass.choice,fail:request.alternatives.fail.choice}:null,
          stop:request.stop,probabilities:request.probabilities,lower:state.bound.floor,weights:state.weights});
      }
      if(reader)assert.equal(loads,path.filter(x=>x.w).length);
      host.close();
      console.log(JSON.stringify({batch,k,use,path}));
    }
  }
}
