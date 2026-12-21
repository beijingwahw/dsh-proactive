// Protocol arithmetic only: no production planner/model imports or refit forecasts.
import assert from 'node:assert/strict';
export function auditFileQueryPacing(record,remaining,taskCount,mode,entropy){
 const d=record.information.decision,r=d.context.learningRollout,p=r.pacing,grid=2**48;
 assert.equal(p.version,'budget-paced.v1');assert.equal(p.remainingTasks,taskCount);assert.equal(p.remainingQueries,remaining);assert.equal(p.grid,grid);assert.equal(p.tieTolerance,1e-12);assert.equal(p.optimalityClaimed,false);
 const queries=d.candidates.filter(k=>k!=='none');let best='none';for(const k of queries)if(best==='none'||d.context.predictedGain[k]>d.context.predictedGain[best]+1e-12)best=k;
 const eligible=queries.length>0&&mode!=='none'&&(mode!=='value'||d.context.predictedGain[best]>0),threshold=eligible?Math.floor(Math.min(1,remaining/taskCount)*grid):0;
 assert.equal(p.bestQuery,best);assert.equal(p.gatePassed,eligible);assert.equal(p.threshold,threshold);assert.equal(p.queryProbability,threshold/grid);
 const draw=d.context.randomization;assert.equal(draw.method,entropy?.method??'crypto-uniform-48');if(entropy){assert.equal(draw.sourceId,entropy.sourceId);assert.equal(draw.numerator,entropy.numerator);}assert.ok(Number.isSafeInteger(draw.numerator)&&draw.numerator>=0&&draw.numerator<grid);assert.equal(d.chosenModel,draw.numerator<threshold?best:'none');
 assert.deepEqual(d.behaviorProbabilities,Object.fromEntries(d.candidates.map(k=>[k,k==='none'?1-threshold/grid:k===best?threshold/grid:0])));
 for(const k of d.candidates){const available=remaining-Number(k!=='none'),upper=taskCount===1||available===0?0:Math.floor(Math.min(1,available/(taskCount-1))*grid)/grid;assert.ok(r.continuationQueries[k]>=0&&r.continuationQueries[k]<=upper+1e-12,'future acquisition exceeds paced remaining allowance');}
 return {queryProbability:threshold/grid,chosen:d.chosenModel,remaining,remainingTasks:taskCount};
}
