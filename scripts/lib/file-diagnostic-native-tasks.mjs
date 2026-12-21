import crypto from 'node:crypto';
const grid=2**48,draw=()=>crypto.randomBytes(6).readUIntBE(0,6),opaque=prefix=>prefix+crypto.randomBytes(12).toString('hex');
export function makeDiagnosticNativePlan(protocol){
 const blocks=[];const noiseCells=Math.floor(grid/10),noise=noiseCells/grid;
 for(let seed=0;seed<protocol.repetitions;seed++)for(const regime of protocol.regimes){
  const id=opaque('b'),context=opaque('c');
  const world={version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],
   models:[0,1].map(m=>({id:'m'+m,prior:m?1e-10:1-1e-10,contexts:{[context]:[false,true].flatMap(q=>[false,true].map(y=>({query:[q,!q],goal:[y,!y],probability:.5*((q!==!!m)===y?1-noise:noise)})))}}))};
  const tasks=Array.from({length:protocol.trainingPairs+protocol.evaluationPairs},(_,i)=>{
   const inverse=regime==='stationary-inverse'||regime==='shift-after-training'&&i>=protocol.trainingPairs||regime==='recovery-after-eleven'&&i<11;
   const query=draw(),error=draw(),q=query<grid/2,y=(q!==inverse)!==(error<noiseCells);
   return {id:opaque('t'),phase:i<protocol.trainingPairs?'train':'eval',context,q,y,environmentDraws:{query,noise:error},actionDraws:Array.from({length:2},()=>({prior:draw(),action:draw()})),feedbackDraw:draw()};
  });
  blocks.push({id,context,world,tasks,hidden:{regime,repetition:seed,noiseCells}});
 }
 const runs=blocks.flatMap(block=>protocol.controls.map(control=>({...control,id:opaque('r'),blockId:block.id,controlId:control.id})));
 const runOrder=runs.map(r=>r.id);for(let i=runOrder.length-1;i>0;i--){const j=crypto.randomInt(i+1);[runOrder[i],runOrder[j]]=[runOrder[j],runOrder[i]];}
 return {blocks,runs,runOrder};
}
export function diagnosticNativeSchedule(tasks,id,base){return tasks.map((x,i)=>{const at=base+i*4000,key=x.id+'-'+id,target={id:key+'-g',windowStart:at+2000,windowEnd:at+3000,deadlineAt:at+4000};return {
 query:{id:key+'-q',phase:x.phase,purpose:'observation-only',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000,evidencePlan:{context:x.context,target}},
 goal:{...target,phase:x.phase,informationAccess:'unavailable',evidenceFrom:{context:x.context,taskId:key+'-q'}}};});}
