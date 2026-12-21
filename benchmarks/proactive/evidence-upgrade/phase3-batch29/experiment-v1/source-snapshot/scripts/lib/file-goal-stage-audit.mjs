// Independent arithmetic from verified selected-goal events. No runtime imports.
import assert from 'node:assert/strict';
const close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-10,`${a} != ${b}`);
export function auditGoalJoint(joint,events,context,scopes,query,paired){
 assert.equal(joint.version,'query-goal-joint.v1');assert.equal(joint.interpretation,'marginal-compatible projected contrast; not causal or conditional calibration');
 const f=joint.goalForecast;assert.equal(f.version,'goal-stage-forecast.v1');assert.equal(f.target,'goal-acceptance-given-revision-change-and-valid-execution');assert.equal(f.context,context);assert.equal(f.estimator,'prior-smoothed-self-normalized-propensity');assert.equal(f.populationIdentifiable,false);assert.deepEqual(f.prior,{successWeight:1,failureWeight:1});assert.deepEqual(Object.keys(f.scopes),scopes);assert.deepEqual(Object.keys(joint.conditional),scopes);
 for(const scope of scopes){const rows=events.filter(e=>e.context===context&&e.scope===scope),weights=rows.map(r=>1/r.behaviorProbability),w=weights.reduce((a,b)=>a+b,0),w2=weights.reduce((a,b)=>a+b*b,0),yes=rows.reduce((n,r,i)=>n+Number(r.outcome)*weights[i],0),m=(1+yes)/(2+w),p=f.scopes[scope];assert.equal(p.observations,rows.length);close(p.weight,w);close(p.successWeight,yes);close(p.squaredWeight,w2);close(p.effectiveSampleSize,w2?w*w/w2:0);close(p.probability,m);
  const c=joint.conditional[scope],q=query[scope],raw=paired[scope].true.probability-paired[scope].false.probability;assert.ok(q>0&&q<1);assert.ok(c.false>=0&&c.false<=1&&c.true>=0&&c.true<=1);close((1-q)*c.false+q*c.true,m);close(c.true-c.false,c.contrast);close(c.requestedContrast,raw);
  // Feasible conditional probabilities and the nearest retained raw contrast.
  const lo=Math.max((m-1)/q,-m/(1-q)),hi=Math.min(m/q,(1-m)/(1-q));close(c.lower,lo);close(c.upper,hi);close(c.contrast,raw<lo?lo:raw>hi?hi:raw);
 }
}
