// Post-hoc diagnostic on the second panel. No fitting on outcome labels.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {confirmation} from './file-evidence-investment-panel.mjs';
import {runWindows,selectFileEvidencePlan} from './file-evidence-fixture.mjs';
import {fit} from './file-evidence-horizon-score.mjs';
import {priceRenewal} from './evidence-renewal-oracle.mjs';
import {auditHorizonSource} from './evidence-horizon-source.mjs';
import {investmentDraw,scoreInvestment} from './file-investment-score.mjs';
import {review} from './review-file-evidence-investment.mjs';

const base=new URL('../benchmarks/proactive/evidence-upgrade/evidence-investment-v1/',import.meta.url);
const frozen=readFileSync(new URL('confirmation.json',base));
const hash=createHash('sha256').update(frozen).digest('hex');
assert.equal(hash,'8d4fe1da1e671ccd392ab3763f9a0a9a5dca0306e560f40dea86cb86e302a84f');
const rows=confirmation();
assert.deepEqual(rows,JSON.parse(frozen).rows);
const root=mkdtempSync(join(tmpdir(),'dsh-plan-'));
const runs=[];
const round=x=>Number(x.toFixed(6));
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9);
try{
  for(const [index,row] of rows.entries()){
    const source=await runWindows(root,row.trainA,row.trainB,{collect:'pair-budget.v1',draw:investmentDraw});
    const plan=selectFileEvidencePlan(source.skill,'file-evidence-plan.v2');
    const {labels,changes,scopes}=auditHorizonSource(source.skill,source.training);
    const profile=Object.fromEntries(scopes.map(s=>[s,fit(labels[s])]));
    const offer=priceRenewal({scopes,profile,changes,reads:1,remaining:3,tick:0,masks:{a:'',b:''},
      renewal:{mode:'myopic',episode:0,episodes:12,belief:{a:.9,b:.9}}});
    close(offer.returns[offer.selected],plan.review.withReadOption);
    close(offer.never,plan.review.withoutReads);
    const gain=offer.returns[offer.selected]-offer.never;
    close(gain,plan.review.gain);
    assert.equal(offer.selected,plan.review.firstChoice);
    assert.equal(plan.skillDigest,source.skill.digest);
    assert.equal(plan.version,'file-evidence-plan.v2');
    assert.equal(plan.evaluationTasks,36);
    const allowed=Object.values(plan.values).some(x=>x>0)&&gain>1e-10;
    const policy=allowed?'myopic':'full';
    const {mode,information,informationLookahead,informationBudget}=plan.options;
    const trial=await runWindows(root,row.evalA,row.evalB,{source,mode,information,lookahead:informationLookahead,
      episodes:informationBudget,draw:investmentDraw,tenant:'replica-'+(1+index%2)});
    const score=scoreInvestment({source,row,trial,training:'shared',policy});
    runs.push({id:row.id,policy,values:plan.values,firstChoice:offer.selected,firstGroupGain:round(gain),score});
  }
}finally{rmSync(root,{recursive:true,force:true});}

// Only now open earlier evaluation results. Confirm exactly the same
// sampled actions' aggregate outcomes as the corresponding control.
const prior=JSON.parse(readFileSync(new URL('confirmation-summary.json',base)));
review(prior,true);
for(const [i,x] of runs.entries()){
  const previous=prior.runs[i];
  assert.equal(x.id,previous.id);
  assert.deepEqual(x.values,previous.results.shared.values);
  assert.deepEqual(x.score,previous.results.shared.scores[x.policy]);
}
const metrics=Object.fromEntries(['trainNet','goals','reads','net','total'].map(k=>[k,round(runs.reduce((n,x)=>n+x.score[k],0))]));
console.log(JSON.stringify({design:'post-hoc-route-diagnostic',panelSha256:hash,version:'file-evidence-plan.v2',
  causalEffectIdentified:false,independentHoldout:false,metrics,
  deltaVsFirstPlan:round(metrics.total-prior.holdout.shared.selected.total),
  deltaVsOrdinaryFull:round(metrics.total-prior.holdout.ordinary.full.total),runs},null,2));
