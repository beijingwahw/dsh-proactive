// Host/verifier-only task mechanism arithmetic. No policy or task generator imports.
import assert from 'node:assert/strict';
export function describeFileTaskSignals(rows){
 assert.ok(Array.isArray(rows)&&rows.length);const contexts=[...new Set(rows.map(r=>r.context))];return contexts.map(context=>{const xs=rows.filter(r=>r.context===context);assert.ok(xs.every(r=>typeof r.q==='boolean'&&typeof r.y==='boolean'));const table=[[0,0],[0,0]];for(const r of xs)table[Number(r.q)][Number(r.y)]++;
  const q0=table[0][0]+table[0][1],q1=table[1][0]+table[1][1],py=(table[0][1]+table[1][1])/xs.length,p0=q0?table[0][1]/q0:null,p1=q1?table[1][1]/q1:null,without=Math.max(py,1-py),withQuery=(Math.max(...table[0])+Math.max(...table[1]))/xs.length;
  return {context,tasks:xs.length,table,goalMarginal:py,goalMarginalPreference:py===.5?null:py>.5?'s0':'s1',queryConditionalGoal:[p0,p1],absoluteConditionalDifference:p0===null||p1===null?null:Math.abs(p1-p0),mechanismOracle:{withoutQuerySuccess:without,withQuerySuccess:withQuery,informationSuccessIncrement:withQuery-without,queryCost:.4,oneTaskNetIncrement:10.5*(withQuery-without)-.4},learnerMayUseMechanism:false};});
}
export function auditFileResearchTaskPlan(plan){
 assert.equal(plan.protocol.taskDesign,'marginal-and-dependence.v1');assert.equal(plan.contexts.length,4);assert.equal(new Set(plan.contexts).size,4);assert.ok(plan.contexts.every(x=>/^r[0-9a-f]{24}$/.test(x)));const ids=new Set();
 for(const [rows,n,phase]of [[plan.training,16,'train'],[plan.evaluation,48,'eval']]){assert.equal(rows.length,n);for(const r of rows){assert.deepEqual(Object.keys(r).sort(),['context','draws','id','phase','q','review','y']);assert.match(r.id,/^e[0-9a-f]{24}$/);assert.ok(!ids.has(r.id));ids.add(r.id);assert.ok(plan.contexts.includes(r.context));assert.equal(r.phase,phase);assert.equal(r.draws.length,2);for(const d of r.draws){assert.deepEqual(Object.keys(d).sort(),['action','prior']);for(const x of Object.values(d))assert.ok(Number.isSafeInteger(x)&&x>=0&&x<2**48);}assert.ok(Number.isSafeInteger(r.review)&&r.review>=0&&r.review<2**48);}
  const stats=describeFileTaskSignals(rows),expected=phase==='train'?[[[1,1],[1,1]],[[1,1],[1,1]],[[2,0],[0,2]],[[0,2],[2,0]]]:[[[1,5],[1,5]],[[5,1],[5,1]],[[6,0],[0,6]],[[0,6],[6,0]]];for(let i=0;i<4;i++)assert.deepEqual(stats.find(r=>r.context===plan.contexts[i]).table,expected[i]);
 }
 const training=describeFileTaskSignals(plan.training),evaluation=describeFileTaskSignals(plan.evaluation);assert.equal(evaluation.filter(r=>r.goalMarginalPreference!==null).length,2);assert.equal(evaluation.filter(r=>r.mechanismOracle.informationSuccessIncrement>0).length,2);
 return {classification:'synthetic task-mechanism validation, not agent performance',training,evaluation,groups:{marginalContexts:plan.contexts.slice(0,2),dependenceContexts:plan.contexts.slice(2)},hiddenMechanismAvailableToLearner:false,oracleUsedForPolicySelection:false,populationBenefitIdentifiable:false};
}
