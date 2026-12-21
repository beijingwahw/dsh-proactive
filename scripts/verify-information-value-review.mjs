// Run under each supported Node runtime; all outputs are new, immutable artifacts.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {scoreReview} from './score-information-value-review.mjs';
const dir=process.argv[2];if(!dir||fs.existsSync(dir))throw Error('new output directory required');
fs.mkdirSync(dir,{recursive:true});
const run=(script,args)=>{const p=spawnSync(process.execPath,[script,...args],{encoding:'utf8',timeout:30000});assert.equal(p.status,0,p.stderr||p.stdout);};
const input=path.join(dir,'input.json'),output=path.join(dir,'independent-score.json');
run('scripts/run-information-value-review.mjs',[input]);run('scripts/score-information-value-review.mjs',[input,output]);
const d=JSON.parse(fs.readFileSync(input,'utf8')),scored=JSON.parse(fs.readFileSync(output,'utf8'));
assert.equal(scored.groups,6);assert.deepEqual(scoreReview(d),scored);
const mutations=[
 ['oracle benefit credited to a signal-ignoring consumer',x=>x.signal.consumers[1].netGain=4],
 ['query cost removed',x=>x.signal.queryCost=0],
 ['entropy treated as utility',x=>x.signal.nuisanceGain=3],
 ['utility variance treated as information value',x=>x.signal.potentialGain=0],
 ['stale evidence credited as current',x=>x.delay[3].staleGain=4],
 ['signal probability changed',x=>x.delay[1].rows[0].p=.5],
 ['marginal probabilities substituted for conditional behavior',x=>x.allocation.schedules[0].conditional=x.allocation.schedules[0].conditional.map(()=>[.5,.5])],
 ['randomized design credited with sequential confounding',x=>x.allocation.meanRandomizedDifference=1],
 ['missing support hidden',x=>x.allocation.conditionalSupportComplete=true],
 ['historical winner presented as future certificate',x=>x.transport.futureWinnerIdentifiable=true],
 ['negative reward ratio used as additive improvement',x=>x.units.gain=.2],
 ['finite effective history claimed to erase initial prior',x=>x.temperedPrior.limitingMean=0],
 ['production advantage invented',x=>x.fullProcessAdvantage=1],
 ['synthetic study grants promotion',x=>x.promotionAuthorized=true],
];
for(const [name,mutate]of mutations){const bad=structuredClone(d);mutate(bad);assert.throws(()=>scoreReview(bad),undefined,name);}
const before=fs.readFileSync(output),overwrite=spawnSync(process.execPath,['scripts/score-information-value-review.mjs',input,output],{encoding:'utf8',timeout:30000});
assert.notEqual(overwrite.status,0);assert.deepEqual(fs.readFileSync(output),before);
const baseline=JSON.parse(fs.readFileSync('.verifier-tmp/evidence-upgrade-batch52/baseline.json','utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
for(const x of baseline.production)assert.equal(hash(fs.readFileSync(x.file)),x.sha256,`production changed: ${x.file}`);
const report={node:process.version,groups:6,rejectedSemanticForgeries:mutations.map(([name])=>name),overwriteRejected:true,
 unchangedProductionFiles:baseline.production.length,independentScoreSha256:hash(before),productionPromoted:false,activeGoalComplete:false};
fs.writeFileSync(path.join(dir,'verification.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report));
