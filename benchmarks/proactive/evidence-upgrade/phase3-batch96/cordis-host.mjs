import {Context} from '@deepseek-ai/cordis';
import path from 'node:path';
import plugin, {runWithExecutionContext} from '../../../../dist/index.mjs';

export async function openReviewHost({dataDir, catalogRoot, calibrateThrough, probeMajorChanges=false, reviewBudget}) {
  const ctx=new Context();
  const fiber=ctx.plugin(plugin,{
    dataDir,experienceStorePath:path.join(dataDir,'experience.json'),enableProgress:false,autonomy:{enabled:false},
    models:[{id:'unused',endpoint:'http://127.0.0.1:1'}],llm:{fetchImpl:async()=>{throw Error('unexpected model call');}},
    sentinel:{signalSources:[],watchCodeChanges:false,watchErrors:false,watchPerformance:false,aggregationWindow:60},
    encryption:{enabled:false},sync:{localNodeId:'review-test',peers:[]},consensus:{enabled:false},hotReload:{enabled:false},tenants:[],
    ...(catalogRoot ? {releaseReview:{catalogRoot,calibrateThrough,probeMajorChanges,...(reviewBudget ? {reviewBudget} : {})}} : {})
  });
  await fiber.await();
  const tools=ctx.get('schedulerTools');
  const invoke=(tenant,at,provider='lib',cost=1)=>{
    const authority=tools.gateway.contexts;
    const handle=authority.issue({scope:tenant?'tenant':'system',...(tenant?{tenantId:tenant}:{}),
      principal:{kind:tenant?'agent':'host-session',id:'release-review-test'},capabilities:['tool:invoke:review_release'],
      budget:{tokens:0,cost,wallClockMs:60000},expiresAt:Date.now()+60000,audience:'tool-execute',purpose:'review-test'});
    return runWithExecutionContext(handle,()=>tools.invoke('review_release',{provider,at})).finally(()=>authority.revoke(handle,'done'));
  };
  return {tools,invoke,dispose:()=>fiber.dispose()};
}
