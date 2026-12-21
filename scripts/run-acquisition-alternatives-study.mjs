// Run: node --import tsx scripts/run-acquisition-alternatives-study.mjs <new-output.json>
// Deliberately selected synthetic counterexamples, not a policy performance trial.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {FileFinitePolicy} from '../src/runtime/file-finite-policy.ts';
import {ForecastClaimMonitor} from '../src/runtime/forecast-claim-monitor.ts';

const output=process.argv[2];
if(!output)throw Error('new output path required');
const row=(probability,rewards,signals)=>({probability,rewards,signals});
const single=(id,actions,rows,queries,law='deterministic')=>({id,actions,law,baselinePreferred:0,models:[{id:'declared',rows}],queries});
const q=(id,signals,cost)=>({id,signals,cost});
const bits=[0,1].flatMap(x=>[0,1].map(y=>({x,y})));
const cases=[
 single('irrelevant-common-offset',['a','b'],[-100,100].map(z=>row(.5,[z+1,z],{offset:String(z)})),[q('offset',['offset'],.1)]),
 single('noisy-information-is-not-perfect-information',['a','b'],[0,1].flatMap(x=>[0,1].map(z=>row(.5*(x===z?.55:.45),x===0?[10,0]:[0,10],{noisy:String(z),perfect:String(x)}))),[q('noisy',['noisy'],1),q('perfect',['perfect'],1)]),
 single('independent-parameters-have-complementary-value',['00','01','10','11'],bits.map(({x,y})=>row(.25,Array.from({length:4},(_,i)=>i===2*x+y?10:0),{x:String(x),y:String(y)})),[q('x',['x'],1),q('y',['y'],1),q('both',['x','y'],2)]),
 single('xor-requires-two-observations',['a','b'],bits.map(({x,y})=>row(.25,(x^y)===0?[10,0]:[0,10],{x:String(x),y:String(y)})),[q('x',['x'],1),q('y',['y'],1),q('both',['x','y'],2)]),
 {...single('useful-information-despite-optimistic-forecast',['s0','s1'],[row(.5,[5.8,1.6],{state:'0'}),row(.5,[1.6,5.8],{state:'1'})],[q('inspect',['state'],.4)],'epsilon-uniform-48.v1'),
  goalTariff:{benefit:10,failedGoal:.5},goalProbabilities:[[.6,.2],[.2,.6]]},
 {id:'one-policy-must-work-without-hidden-model-id',actions:['a','b'],law:'deterministic',baselinePreferred:0,models:[
  {id:'forward',rows:[row(.5,[10,0],{signal:'0'}),row(.5,[0,10],{signal:'1'})]},
  {id:'reverse',rows:[row(.5,[0,10],{signal:'0'}),row(.5,[10,0],{signal:'1'})]}],queries:[q('inspect',['signal'],.4)]},
];

function receipts(outcomes,familyId){
 const monitor=new ForecastClaimMonitor({familyId,alpha:.05,bet:.5,maxEvents:1024});const trace=[];
 for(const [i,outcome]of outcomes.entries()){
  const receipt={decisionId:'d'+i,operationId:'o'+i,policyVersion:'fixed-original.v1',forecast:.9,at:2*i,deadlineAt:2*i+1};
  const result={decisionId:receipt.decisionId,outcome,at:2*i+1,evidenceId:'e'+i};
  monitor.reserve(receipt);monitor.observe(result);
  const d=monitor.diagnostics();trace.push({receipt,result,logEValue:d.logEValue,rejectedAt:d.rejectedAt,status:d.status});
 }
 return {monitor,trace};
}
const target={id:'g0',windowStart:13000,windowEnd:14000,deadlineAt:15000};
const query={id:'q0',phase:'eval',purpose:'observation-only',windowStart:10000,windowEnd:11000,deadlineAt:12000,evidencePlan:{context:'c',target}};
const config={version:'file-finite-policy.v3',world:{version:'file-finite-evidence-world.v1',scopes:['s0','s1'],assumptions:['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'],models:[{id:'optimistic-copy',prior:1,contexts:{c:[
 {query:[true,false],goal:[true,false],probability:.45},{query:[true,false],goal:[false,true],probability:.05},
 {query:[false,true],goal:[false,true],probability:.45},{query:[false,true],goal:[true,false],probability:.05}]}}]},
 pairs:[{query,goal:{...target,phase:'eval',informationAccess:'unavailable',evidenceFrom:{context:'c',taskId:'q0'}}}],horizon:1,tariffBudget:3.3,maxNodes:40000,queryControl:'value',forecastGuard:{version:'conditional-goal-claim.v1',alpha:.05,bet:.5}};
const policy=new FileFinitePolicy(config,'full'),empty=receipts([],'synthetic-optimism'),failed=receipts(Array(9).fill(false),'synthetic-optimism');
const gate={scope:'actual FileFinitePolicy.query consultation boundary; no dispatch, file evidence, recovery or native trial',config,
 before:policy.query(query,1,empty.monitor.diagnostics()),after:policy.query(query,1,failed.monitor.diagnostics()),originalClaims:failed.trace};
const prefixes=[0,4,32,48,256,500];
const monitors=prefixes.map(prefix=>({prefix,scope:prefix<64?'prefix fits current 64-pair domain':'generic monitor only; exceeds current 64-pair domain',
 ...(({trace})=>({trace}))(receipts([...Array(prefix).fill(true),...Array(80).fill(false)],'prefix-'+prefix))}));
const sources=['scripts/run-acquisition-alternatives-study.mjs','scripts/score-acquisition-alternatives-study.mjs','src/runtime/file-finite-policy.ts','src/runtime/forecast-claim-monitor.ts'];
const report={version:'acquisition-alternatives-input.v1',classification:'synthetic exact-enumeration counterexamples with an actual consultation-boundary probe',
 node:process.version,unit:'synthetic work-credit',costScope:'declared acquisition tariff; common action costs cancel in differences; no process meter',
 totalProcessNetAdvantage:null,empiricalPopulationAdvantage:null,productionPolicyChanged:false,
 sourceHashes:Object.fromEntries(sources.map(p=>[p,createHash('sha256').update(fs.readFileSync(new URL('../'+p,import.meta.url))).digest('hex')])),cases,gate,monitors};
fs.mkdirSync(path.dirname(path.resolve(output)),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({output,cases:cases.length,actualClaims:monitors.reduce((n,x)=>n+x.trace.length,0),policyBoundary:gate.after.status}));
