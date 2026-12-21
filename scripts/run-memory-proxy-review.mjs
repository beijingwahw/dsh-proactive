// Independent probability-table check of arXiv:2606.02976v1, equations (6)/(14).
// Research diagnostic only: no production learner, hidden task label or business action.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,`${a} != ${b}`);
// All marginals and conditionals come from the eight joint cell counts.
// Array order: c, a, q, each in {0,1} with q varying fastest.
function inspect(name,counts){
  assert.equal(counts.length,8);
  assert.ok(counts.every(n=>Number.isSafeInteger(n)&&n>0));
  const cells=counts.map((n,i)=>({c:i>>2,a:(i>>1)&1,q:i&1,n}));
  const sum=filter=>cells.filter(filter).reduce((n,r)=>n+r.n,0);
  const total=sum(()=>true),pa=sum(r=>r.a===1)/total,pq=sum(r=>r.q===1)/total;
  const paq=sum(r=>r.a===1&&r.q===1)/total,paGivenQ=paq/pq;
  const independent=cells.every(({c,a,q,n})=>
    BigInt(n)*BigInt(sum(r=>r.c===c))===BigInt(sum(r=>r.c===c&&r.a===a))*BigInt(sum(r=>r.c===c&&r.q===q)));
  const rows=[0,1].map(c=>{
    const nc=sum(r=>r.c===c),naq=sum(r=>r.c===c&&r.a===1&&r.q===1),nq=sum(r=>r.c===c&&r.q===1);
    const paC=sum(r=>r.c===c&&r.a===1)/nc,pqC=nq/nc,paQC=naq/nq;
    const answer=Math.log(paQC/paGivenQ),query=Math.log(pqC/pq),marginal=Math.log(paC/pa),residual=Math.log(paQC/paC);
    // Independent positive control: the valid chain-rule identity (4).
    close(Math.log((naq/nc)/paq),answer+query);
    return {c,paC,pqC,paQC,answer,query,marginal,residual};
  });
  const delta=key=>rows[0][key]-rows[1][key];
  const lhs6=delta('answer'),rhs6=delta('query')+delta('marginal');
  const lhs14=Math.abs(delta('answer')-delta('query'));
  const rhs14=Math.abs(rows[0].residual)+Math.abs(rows[1].residual)+Math.abs(delta('marginal'));
  // Correct algebra, including when conditional independence does not hold.
  close(delta('answer'),delta('marginal')+delta('residual'));
  const correctedBound=Math.abs(rows[0].residual)+Math.abs(rows[1].residual)+Math.abs(delta('marginal')-delta('query'));
  assert.ok(lhs14<=correctedBound+1e-12);
  return {name,total,cells,probability:{pa,pq,paq,paGivenQ},conditionalIndependenceExact:independent,
    constantMarginalAnswer:Math.abs(delta('marginal'))<1e-12,rows,
    equation6:{applicable:independent,lhs:lhs6,rhs:rhs6,absoluteError:Math.abs(lhs6-rhs6)},
    inequality14:{lhs:lhs14,claimedBound:rhs14,violated:lhs14>rhs14+1e-12,correctedBound},
    strictRankingReversal:delta('answer')*delta('query')<0};
}
const constantAnswer=inspect('independent-answer-varying-query',[2,8,2,8,8,2,8,2]);
assert.equal(constantAnswer.conditionalIndependenceExact,true);assert.equal(constantAnswer.constantMarginalAnswer,true);
close(constantAnswer.equation6.lhs,0);close(constantAnswer.equation6.rhs,Math.log(4));
close(constantAnswer.inequality14.lhs,Math.log(4));close(constantAnswer.inequality14.claimedBound,0);
assert.equal(constantAnswer.inequality14.violated,true);
const reversed=inspect('independent-with-opposite-query-answer-ranking',[8,32,2,8,8,2,32,8]);
assert.equal(reversed.conditionalIndependenceExact,true);assert.equal(reversed.strictRankingReversal,true);
close(reversed.equation6.absoluteError,Math.log(4));assert.equal(reversed.inequality14.violated,true);
const control=inspect('equal-information-control',[1,1,1,1,1,1,1,1]);
close(control.equation6.absoluteError,0);assert.equal(control.inequality14.violated,false);
const dependent=inspect('general-dependent-algebra-control',[4,1,2,3,1,4,3,2]);
assert.equal(dependent.conditionalIndependenceExact,false);
const swapped=inspect('swapped-memory-labels',[...constantAnswer.cells.slice(4).map(r=>r.n),...constantAnswer.cells.slice(0,4).map(r=>r.n)]);
close(swapped.equation6.rhs,-Math.log(4));close(swapped.inequality14.lhs,Math.log(4));
const report={version:'memory-proxy-research-check.v1',source:'https://arxiv.org/pdf/2606.02976v1',
  scope:'Probability counterexamples to equations (6) and (14) in the reviewed v1 only; not an empirical replication or assessment of a later conference revision.',
  cases:[constantAnswer,reversed,control,dependent,swapped],
  conclusions:{chainRuleIdentityVerified:true,statedRankGuaranteeFailsInReviewedVersion:true,correctedAlgebraVerified:true,
    empiricalRetrievalResultsRefuted:false,productionPolicyChanged:false,continualLearningAdvantage:null},passed:true};
if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n',{flag:'wx'});
else console.log(JSON.stringify(report,null,2));
