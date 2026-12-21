import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {independentActionLaw} from '../src/runtime/finite-evidence-audit/file-action-audit.mjs';

const [root,scorePath,output]=process.argv.slice(2),grid=2**48;
const pBytes=fs.readFileSync(path.join(root,'protocol.json')),p=JSON.parse(pBytes),score=JSON.parse(fs.readFileSync(scorePath));
assert.equal(score.protocol,createHash('sha256').update(pBytes).digest('hex'));
const goal=p.config.finiteEvidence.pairs[1].goal.id,draw=p.entropy[goal].action;
const scopes=['s0','s1'];
const law0=independentActionLaw(scopes,'s0'),law1=independentActionLaw(scopes,'s1');
const edges=[0,law1.thresholds.s0,law0.thresholds.s0,grid];
const cells=edges.slice(0,-1).map((lo,i)=>({lo,hi:edges[i+1],mass:(edges[i+1]-lo)/grid,
  firstTargets:[0,0],lastTargets:[0,0],queries:[0,0],tariffNet:[0,0]}));
const actual=cells.find(cell=>cell.lo<=draw&&draw<cell.hi);
assert.equal(score.runs.length,8);assert.ok(actual);
for(const r of score.runs){
  const state=JSON.parse(fs.readFileSync(path.join(root,r.id,'state.json'))),terminal=state.records[3],decision=terminal.decision;
  assert.equal(decision.context.actionRandomization.numerator,draw);
  const best=scopes.reduce((a,b)=>decision.predictions[b]>decision.predictions[a]?b:a);
  const law=independentActionLaw(scopes,best);
  assert.deepEqual(law.probabilities,decision.behaviorProbabilities);
  const valid=scopes.filter(s=>JSON.parse(Buffer.from(terminal.observation.files[s],'base64').toString()).value===42);
  assert.deepEqual(valid,['s'+r.m]);
  for(const cell of cells){
    const arm=r.horizon-1;
    const at=x=>scopes.find(s=>x<law.thresholds[s]);
    const a=at(cell.lo);assert.equal(at(cell.hi-1),a);
    if(cell===actual)assert.equal(a,decision.chosenModel);
    const ok=valid[0]===a;
    cell.firstTargets[arm]+=Number(r.rows[0].success);
    cell.lastTargets[arm]+=Number(ok);
    cell.queries[arm]+=Number(r.rows[0].paid);
    cell.tariffNet[arm]+=r.rows[0].tariffNet+10*Number(ok)-2.4-.5*Number(!ok);
  }
}
const weighted=key=>[0,1].map(i=>cells.reduce((v,c)=>v+c.mass*c[key][i],0));
const expectedTariff=weighted('tariffNet');
assert.equal(cells.reduce((v,c)=>v+c.hi-c.lo,0),grid);
assert.deepEqual(actual.lastTargets,score.summary.map(r=>r.secondGoals));
assert.ok(Math.abs((expectedTariff[1]-expectedTariff[0])/4-4.325)<1e-10);
const audit={protocol:score.protocol,unit:'work-credit',scope:'fixed first decisions and fixed terminal bytes across four registered tasks; integrate only fresh uniform final-action entropy',
  sharedTerminalDraw:draw,realizedCell:cells.indexOf(actual),cells,
  expectedTerminalGoals:weighted('lastTargets'),expectedTariffNet:expectedTariff,perTrajectoryTariffDifference:(expectedTariff[1]-expectedTariff[0])/4,
  expectedOSCost:null,expectedNetIncludingOS:null,observedNetDifference:score.netDifference};
fs.writeFileSync(output,JSON.stringify(audit,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(audit));
