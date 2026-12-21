import assert from 'node:assert/strict';
import {priceObservation, selectPaidLookahead} from '../../../../src/runtime/paid-review-lookahead.ts';
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,JSON.stringify({a,b}));
let value=priceObservation({p:.2,price:.25,q:1,theta0:0,theta1:1,horizon:1});
close(value.readQ,.10);close(value.skipQ,0);
close(priceObservation({p:.2,price:.25,q:1,theta0:0,theta1:1,horizon:0}).advantage,-.05);
close(priceObservation({p:.2,price:.25,q:0,theta0:0,theta1:1,horizon:12}).advantage,-.05);
close(priceObservation({p:.2,price:.25,q:1,theta0:.6,theta1:.6,horizon:12}).advantage,-.05);
assert.throws(()=>priceObservation({p:.2,price:.25,q:1,theta0:0,theta1:1,horizon:-1}));
// Independent exhaustive enumeration over latent states and public opportunities.
function tree(h,belief,q,transition,cost) {
  if (!h) return 0;
  const next=belief[0]*transition[0]+belief[1]*transition[1];
  const branch=p=>tree(h-1,[1-p,p],q,transition,cost);
  return (1-q)*tree(h-1,belief,q,transition,cost)+q*Math.max(branch(next),
    belief[1]-cost+belief[0]*branch(transition[0])+belief[1]*branch(transition[1]));
}
for(const p of [.07,.2,.6])for(const q of [.3,.9])for(const h of [1,2,4]) {
  const [lo,hi]=[.04,.91], t=x=>tree(h,[1-x,x],q,[lo,hi],.25);
  const fit=priceObservation({p,price:.25,q,theta0:lo,theta1:hi,horizon:h});
  close(fit.readQ,p-.25+p*t(hi)+(1-p)*t(lo)); close(fit.skipQ,t((1-p)*lo+p*hi));
}
const week=i=>({index:i,remaining:20,evaluation:i>=25,version:'4.0.0',candidates:[{name:'lib',version:'1.0.'+i}]});
const facts=Array.from({length:25},(_,i)=>({index:i,upstream:'4.0.0',consumer:'lib',receipt:'r'+i,
  range:'^4.0.0',hit:0,evaluation:false}));
const state={weeks:facts.map(()=>['lib']),paid:facts};
const normal=selectPaidLookahead(week(25),state,'range',.25);
const masked=selectPaidLookahead(week(25),{...state,paid:facts.map(r=>({...r,visible:false}))},'range',.25);
assert.equal(normal.chosen,'@skip');close(normal.statistics.lookahead.p,1/27);
assert.equal(normal.statistics.lookahead.transitions,24);close(normal.statistics.lookahead.theta0,1/27);
assert.equal(masked.predictions.lib,.5);assert.equal(masked.statistics.lookahead,null);
console.log('passed analytic prices, independent finite trees, terminal cost, missing evidence, calendar and transition calibration');
