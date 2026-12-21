import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {scoreFileCommonPacing} from './score-file-common-pacing.mjs';
import { createHash } from 'node:crypto';
const flag=process.argv.indexOf('--input'),root=path.resolve(flag<0?'benchmarks/proactive/evidence-upgrade/phase3-batch20/experiment-0':process.argv[flag+1]),results=[];
async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
function overlay(mutate,fn){const read=fs.readFileSync;fs.readFileSync=function(file,...args){const raw=read.call(this,file,...args),name=String(file).replaceAll('\\','/');if(!name.startsWith(root.replaceAll('\\','/')+'/')||!name.includes('/full-two/')||!/\.jsonl?$/.test(name))return raw;const lines=raw.toString().trim().split(name.endsWith('.jsonl')?'\n':/$(?!.)/),xs=lines.map(line=>JSON.parse(line)),before=JSON.stringify(xs);for(const x of xs)visit(x);if(JSON.stringify(xs)===before)return raw;const text=xs.map(x=>JSON.stringify(x)).join(name.endsWith('.jsonl')?'\n':'')+(name.endsWith('.jsonl')?'\n':'');return typeof raw==='string'?text:Buffer.from(text);};function visit(x){if(!x||typeof x!=='object')return;if(x.taskType==='verified-file-change'&&x.context?.actionSampling)mutate(x);for(const [key,v]of Object.entries(x))if(key!=='skill')visit(v);}try{return fn();}finally{fs.readFileSync=read;}}
await test('fixed task scores validate every original stage draw and exact interval law',()=>{const s=scoreFileCommonPacing(root);assert.equal(s.identifiable,true);assert.equal(s.training.actionAudit.decisions,16);for(const r of s.runs){assert.equal(r.actionAudit.decisions,32);assert.equal(r.actionAudit.registeredTapeVerified,true);assert.equal(r.actionAudit.exactIntervalLawVerified,true);}assert.equal(s.populationLearningBenefitIdentifiable,false);});
await test('read-only overlay preserves an unmodified complete score',()=>{const original=scoreFileCommonPacing(root);overlay(()=>{},()=>assert.deepEqual(scoreFileCommonPacing(root),original));});
await test('consistently replacing all action receipt copies by ideal epsilon probabilities fails',()=>overlay(d=>{d.behaviorProbabilities=Object.fromEntries(d.candidates.map(k=>[k,.05+(k===d.context.actionDistribution.preferred?.9:0)]));},()=>assert.throws(()=>scoreFileCommonPacing(root),e=>e.code==='ERR_ASSERTION')));
await test('an altered draw still in the same interval cannot evade the registered random tape',()=>overlay(d=>{d.context.actionRandomization.numerator=(d.context.actionRandomization.numerator+1)%(2**48);},()=>assert.throws(()=>scoreFileCommonPacing(root))));
await test('renaming every original action stage as prior cannot make reused entropy legitimate',()=>overlay(d=>{if(d.context.priorDecisionId)d.context.actionRandomization.stage='prior';},()=>assert.throws(()=>scoreFileCommonPacing(root))));
await test('a consistently forged source identity cannot replace the registered action source',()=>overlay(d=>{d.context.actionRandomization.sourceId='forged';},()=>assert.throws(()=>scoreFileCommonPacing(root))));
await test('missing an exact-action worker reports missing cost and prevents suite advantage',()=>{const exists=fs.existsSync;fs.existsSync=function(file){return String(file).replaceAll('\\','/').endsWith('/process-lifetimes/full-two.report.json')?false:exists.call(this,file);};try{const s=scoreFileCommonPacing(root);assert.equal(s.identifiable,false);assert.equal(s.comparisons,null);assert.equal(s.goal.missing[0].cost,null);}finally{fs.existsSync=exists;}});
await test('a self-consistent process report for a sibling experiment cannot supply its costs', () => {
  const stem = path.join(root, 'process-lifetimes', 'full-two');
  const requestFile = stem + '.request.json', reportFile = stem + '.report.json';
  const request = JSON.parse(fs.readFileSync(requestFile));
  const report = JSON.parse(fs.readFileSync(reportFile));
  request.args[3] = path.join(path.dirname(request.args[3]), 'wrong-experiment');
  const bytes = JSON.stringify(request);
  report.request = request;
  report.requestSha256 = createHash('sha256').update(bytes).digest('hex');
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (file === requestFile) return args[0] ? bytes : Buffer.from(bytes);
    if (file === reportFile) return args[0] ? JSON.stringify(report) : Buffer.from(JSON.stringify(report));
    return read.call(this, file, ...args);
  };
  try {
    assert.throws(() => scoreFileCommonPacing(root), { code: 'ERR_ASSERTION' });
  } finally {
    fs.readFileSync = read;
  }
});
const report={suite:'file-action-independent-score',results},arg=process.argv.indexOf('--report');if(arg>=0)fs.writeFileSync(process.argv[arg+1],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));if(results.some(r=>!r.passed))process.exitCode=1;
