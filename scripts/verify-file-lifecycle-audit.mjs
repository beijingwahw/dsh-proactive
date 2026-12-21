import fs from 'node:fs';import assert from 'node:assert/strict';
import path from 'node:path';import {FileChangeDomain} from '../dist/index.mjs';
import {read,hash,digest,auditLifecycleConsumer} from './lib/file-finite-lifecycle-audit.mjs';
const args=process.argv.slice(2),at=args.indexOf('--report');
const output=(at>=0?args[at+1]:args[0])??`.verifier-tmp/file-lifecycle-audit-${Date.now()}.json`;assert.ok(!fs.existsSync(output));fs.mkdirSync(path.dirname(path.resolve(output)),{recursive:true});
const fixtureRoot=path.resolve(output+'.fixtures');assert.ok(!fs.existsSync(fixtureRoot));fs.mkdirSync(path.join(fixtureRoot,'input'),{recursive:true});
let now=10000;for(const s of ['s0','s1'])fs.writeFileSync(path.join(fixtureRoot,'input',s+'.txt'),'before');
const domain=new FileChangeDomain({root:fixtureRoot,scopes:['s0','s1'],tenantId:'lifecycle-audit-fixture',seed:17,mode:'full',now:()=>now});domain.enableOutcomeDelivery();
for(let i=0;i<12;i++){now=10000+2000*i;const r=await domain.plan({id:'t'+i,phase:'train',windowStart:now,windowEnd:now+1000,deadlineAt:now+1100});fs.writeFileSync(path.join(fixtureRoot,'input',r.decision.chosenModel+'.txt'),'after-'+i);now+=1000;await domain.execute(r.task.id,i%2?'prospective':'ordinary');domain.settle(r.task.id);}
const initial=read(path.join(fixtureRoot,'state.json'));
const fixture=()=>{
 const s=structuredClone(initial),events=s.decisions.policyOutbox;
 assert.equal(events.length,12);const c={version:'file-finite-lifecycle-consumer.v1',events,goals:events.map(e=>{const r=s.records.find(r=>r.decision.id===e.decision.id);return {decisionId:e.decision.id,policyVersion:e.decision.policyVersion,goalAchieved:r.verdict.goalAchieved,originalForecast:e.decision.predictions[e.chosenModel],artifactSha256:hash(r.observation.artifact)};}),lostAcknowledgements:1,duplicateDeliveries:1,lostSequence:1};
 s.decisions.policyOutbox=[];s.outcomeDelivery.acknowledged=events.map(e=>({sequence:e.sequence,digest:digest(e)}));return {s,c};
};
const results=[];function test(name,f){try{f();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1200)});}}
test('all twelve original events and goal references survive the ten-event tail',()=>{const {s,c}=fixture();assert.equal(s.decisions.records.length,10);assert.equal(auditLifecycleConsumer(s,c,12).events,12);});
const bad=(name,mutate,reseal=false)=>test(name,()=>{const {s,c}=fixture();mutate(s,c);if(reseal)s.outcomeDelivery.acknowledged=c.events.map(e=>({sequence:e.sequence,digest:digest(e)}));assert.throws(()=>auditLifecycleConsumer(s,c,12));});
bad('re-signed changed original forecast fails semantic equality',(s,c)=>{c.events[0].decision.predictions[c.events[0].chosenModel]=.999;},true);
bad('re-signed changed execution cost fails original timing check',(s,c)=>{c.events[0].costs.actionMs+=1;},true);
bad('a consumer cannot convert tool completion into a different goal verdict',(s,c)=>{c.goals[0].goalAchieved=!c.goals[0].goalAchieved;});
bad('a replacement policy version cannot take historical credit',(s,c)=>{c.goals[0].policyVersion+='-new';});
bad('missing outcome cannot be hidden by trimming the audit tail',(s,c)=>{c.events.shift();});
bad('a re-signed duplicate decision cannot replace another execution',(s,c)=>{const sequence=c.events[1].sequence;c.events[1]=structuredClone(c.events[0]);c.events[1].sequence=sequence;},true);
bad('acknowledgement loss is not an extra goal outcome',(s,c)=>{c.goals.push(structuredClone(c.goals[0]));});
const report={version:'file-lifecycle-audit-regressions.v1',results,classification:'independent consumer scoring against a fresh real-file fixture with synthetic clock; in-memory fault mutations only',productionImprovementEstablished:false};fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({checks:results.length,passed:results.every(r=>r.passed)}));if(results.some(r=>!r.passed))process.exitCode=1;
