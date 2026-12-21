import crypto from 'node:crypto';
const grid=2**48,draw=()=>crypto.randomBytes(6).readUIntBE(0,6),opaque=prefix=>prefix+crypto.randomBytes(12).toString('hex');
export function makeFileFiniteNativePlan(protocol){
 const contexts=[opaque('c'),opaque('c')],hiddenModel=crypto.randomBytes(1)[0]%4,noiseCells=Math.floor(grid/10),noise=noiseCells/grid;
 const world={version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],
  models:Array.from({length:4},(_,model)=>({id:'m'+model,prior:.25,contexts:Object.fromEntries(contexts.map((context,index)=>[context,[false,true].flatMap(q=>[false,true].map(y=>({query:[q,!q],goal:[y,!y],probability:.5*((q===y)===!((model>>index)&1)?1-noise:noise)})))]))}))};
 const tasks=Array.from({length:protocol.trainingPairs+protocol.evaluationPairs},(_,i)=>{const phase=i<protocol.trainingPairs?'train':'eval',context=contexts[phase==='train'?0:1],queryDraw=draw(),noiseDraw=draw(),q=queryDraw<grid/2,inverse=!!((hiddenModel>>(phase==='train'?0:1))&1),y=(q!==inverse)!==(noiseDraw<noiseCells);
  return {id:opaque('t'),phase,context,q,y,environmentDraws:{query:queryDraw,noise:noiseDraw},actionDraws:Array.from({length:2},()=>({prior:draw(),action:draw()})),feedbackDraw:draw()};});
 const caseOrder=protocol.cases.map(c=>c.id);for(let i=caseOrder.length-1;i>0;i--){const j=crypto.randomInt(i+1);[caseOrder[i],caseOrder[j]]=[caseOrder[j],caseOrder[i]];}
 return {world,contexts,hidden:{modelId:'m'+hiddenModel,noiseCells,law:'conditional-iid-binary-complement-pairs.v1'},tasks,caseOrder};
}
export function finiteNativeSchedule(tasks,caseId,base){return tasks.map((x,i)=>{const start=base+i*6000,key=x.id+'-'+caseId,target={id:key+'-g',windowStart:start+3000,windowEnd:start+4000,deadlineAt:start+5000};return {
 query:{id:key+'-q',phase:x.phase,purpose:'observation-only',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000,evidencePlan:{context:x.context,target}},
 goal:{...target,phase:x.phase,informationAccess:'unavailable',evidenceFrom:{context:x.context,taskId:key+'-q'}}};});}
