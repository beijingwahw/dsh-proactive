import assert from 'node:assert/strict';
import {planTriage} from '../../../../src/runtime/release-triage.ts';
import {selectReview} from '../../../../src/runtime/selective-release-review.ts';

const names=['a','b'];
const window={version:'2.0.0',evaluation:true,candidates:names.map(name=>({name,version:'1.0.0'}))};
const history=Array.from({length:11},(_,i)=>({receipt:'paid-'+i,consumer:'a',version:'1.0.0',
  offered:names,range:i%2?'^1.0.0':'^2.0.0',evaluation:i>4}));
const mask=paid=>planTriage(window,paid,'erased');
const run=(name,f,all)=>{try{f();all.push({name,passed:true});}catch(error){all.push({name,passed:false,error:error.message});}};
const tests=[];
run('masked labels retain the model prior at every sampling depth',()=>{
  for(const k of [0,1,6,11])for(const n of names)assert.equal(mask(history.slice(0,k)).predictions[n],1/3);
},tests);
run('no hidden receipt enters the content posterior',()=>{
  assert.deepEqual(mask(history).globalOrigins,[]);
  assert.deepEqual(mask(history).localOrigins,{a:[],b:[]});
},tests);
run('known exposure still discounts exploration without admitting outcomes',()=>{
  const plan=mask(history);
  assert.equal(plan.chosen,'b');
  assert.ok(Math.abs(plan.scores.a-(1/3+.25*12/(13*7)))<1e-12);
  assert.ok(Math.abs(plan.scores.b-(1/3+.25*12/13))<1e-12);
},tests);
run('actual purchased absent declaration remains an observed zero',()=>{
  const real=planTriage(window,history.map(r=>({...r,range:null})),'greedy');
  assert.ok(real.predictions.a<real.predictions.b && real.predictions.b<1/3);
  assert.deepEqual(mask(history),mask(history.map(row=>({...row,range:'1.2.3'}))));
},tests);
run('a quarter-price gate cannot learn to skip from erased content',()=>{
  const s=selectReview(window,history,{arm:'erased',ordinal:2,remaining:6,price:.25});
  assert.deepEqual([s.chosen,s.reason],['a','positive-margin']);
},tests);
run('half-price probe uses visits despite an unmodified prior',()=>{
  const s=selectReview(window,history,{arm:'erased',ordinal:8,remaining:6,price:.5});
  assert.deepEqual([s.chosen,s.reason,s.predictions.a],['b','probe',1/3]);
},tests);
console.log(JSON.stringify({passed:tests.filter(t=>t.passed).length,total:tests.length,tests},null,2));
if(tests.some(t=>!t.passed))process.exitCode=1;
