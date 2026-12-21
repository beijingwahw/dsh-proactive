// Synthetic historical OS reports; genuine domain effects. Native authorization
// chronology is separately measured by run-file-budgeted-envelope.mjs.
import fs from 'node:fs';import path from 'node:path';
import {continuingFixture} from './finite-continuing-fixture.mjs';
export async function budgetedContinuingFixture(api,parent){
 const root=path.join(parent,'suite'),budgetRoot=path.join(parent,'budget');
 const limits={cpuMs:100000,wallMs:1000000,credits:1000,queries:100,actions:100,modelTokens:0};
 class Provider extends api.FileFiniteGoalEvidenceProvider {
  constructor(paths,options){super(paths,options);this.pathsForFixture=paths;}
  registerPlan(p){
   p.version='file-finite-goal-suite.v3';p.series.collectionBudgetRoot=budgetRoot;p.collection={budgetRoot,attemptId:p.id};
   const budget=new api.FileCollectionBudget({root:budgetRoot,tenantId:p.programs.baseline.source.tenantId,limits,now:()=>p.series.predecessorId?p.registeredAt:0});
   budget.reserve({id:p.id,operationId:p.id+'-collection',occurrence:'once',outputRoot:this.pathsForFixture[p.phase],request:p.costStages.at(-1).request,toolBudget:{tariff:150,queries:30,actions:30}});budget.claimLaunch(p.id);
   super.registerPlan(p);
  }
  evaluate(c,b,phase){
   try{const dir=this.pathsForFixture[phase],p=JSON.parse(fs.readFileSync(path.join(dir,'plan.json'))),budget=api.FileCollectionBudget.open(budgetRoot),entry=budget.snapshot().attempts.find(a=>a.id===p.collection.attemptId),report=path.join(dir,'costs',p.costStages.at(-1).id,'report.json');
    if(entry&&!fs.existsSync(entry.reportPath)&&fs.existsSync(report))fs.copyFileSync(report,entry.reportPath);
   }catch{}
   return super.evaluate(c,b,phase);
  }
 }
 const f=await continuingFixture({...api,FileFiniteGoalEvidenceProvider:Provider},root);return {...f,budgetRoot,budget:()=>api.FileCollectionBudget.open(budgetRoot)};
}
