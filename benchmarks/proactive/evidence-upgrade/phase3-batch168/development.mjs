// Evaluator-only archive replay. The policy receives a prefix of factual
// observations and has to commit its review before inspecting future labels.
import { InspectionTrial } from '../../../../src/runtime/file-inspection-factorial-trial.ts';
import { FutureInspection } from '../../../../src/runtime/file-inspection-value.ts';
import { sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
import { readFileSync } from 'node:fs';
const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url)));
const prior=read('prior');

for(const batch of [155,156,158,159,160,162,163,164,165,166]){
  const root='../phase3-batch'+batch+'/';
  const {cases,protocol}=read(root+'inputs'),{tapes}=read(root+'protocol');
  for(let k=0;k<4;k++)for(const mode of ['reconcile','learn','both','masked','unpaid','passive']){
    const panel=cases.filter((_,j)=>j%4===k);
    const trial=new InspectionTrial(prior,mode,panel.map(x=>x.key),protocol);
    const path=[];
    let audit;
    for(let i=0;i<96;i++){
      const coin=tapes[k][i];
      if(i===64){
        const spec=trial.audit();
        const review=new FutureInspection(spec);
        const steps=[];
        const answer=q=>({revision:q.revision,operation:q.operation,
          qualifies:panel[q.stream].values[q.index][1-q.role]<=1000});
        while(review.status().next){
          const before=review.status();
          const w=answer(before.next);
          steps.push({before,answer:w});
          review.accept(w);
        }
        const proof={steps,stop:review.status(),decision:review.decide(coin)};
        trial.confirm(proof,coin,answer);
        audit={spec,proof};
      }
      const request=trial.offer();
      const q=request?.next;
      const witness=q?{operation:q.operation,revision:q.revision,qualifies:panel[q.stream].values[q.index][1-q.role]<=1000}:null;
      if(witness)trial.accept(witness);
      const p=trial.plan(panel.map(x=>i<32?x.swaps[i]:0),coin);
      const first=p.quotes.map(q=>q.first);
      const facts=panel.map((x,j)=>{
        const draw=x.draws[i][1],a=first[j];
        const inspected=j===p.selected?x.values[i][a]<=1000:null;
        const roles=[String(a),String(1-a)];
        const chosen=Number(sampleFileAction(roles,roles[Number(inspected===false)],draw).chosen);
        return {draw,chosen,inspected,hit:x.values[i][chosen]<=1000};
      });
      path.push({first,selected:p.selected,request,witness,authorization:p.authorization,state:trial.settle(facts)});
    }
    console.log(JSON.stringify({batch,k,mode,path,audit}));
  }
}

