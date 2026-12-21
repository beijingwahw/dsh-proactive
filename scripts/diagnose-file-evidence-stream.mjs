// Post-hoc leave-one-read-out simulation. Never used for policy selection.
// First re-run the real training and stream arms and verify every receipt.
// The scorer then simulates the fixed file mechanism with one read removed.
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {streamPanel} from './file-evidence-stream-panel.mjs';
import {runWindows} from './file-evidence-fixture.mjs';
import {scoreInvestment,investmentDraw} from './file-investment-score.mjs';
import {auditHorizonSource} from './evidence-horizon-source.mjs';
import {fitStream} from './file-evidence-horizon-score.mjs';
import {horizonPosterior} from './evidence-horizon-oracle.mjs';
import {priceRenewal} from './evidence-renewal-oracle.mjs';
import {independentActionLaw} from './lib/file-action-audit.mjs';

const base=new URL('../benchmarks/proactive/evidence-upgrade/evidence-stream-v1/',import.meta.url);
const archive=JSON.parse(readFileSync(new URL('summary.json',base)));
const panel=readFileSync(new URL('panel.json',base));
assert.equal(createHash('sha256').update(panel).digest('hex'),'277e5a00128598f47c9751573ead54afc6425fbb0bf63eb43a6e4989db2fda25');
const rows=streamPanel();
assert.deepEqual(rows,JSON.parse(panel).rows);
const scopes=['a','b'];
const changes={a:Array(32).fill(true),b:Array(32).fill(true)};
const byRole=f=>Object.fromEntries(scopes.map(s=>[s,f(s)]));
const round=n=>Number(n.toFixed(6));
const net=p=>10*p-.2-.1-1-.4-.5*(1-p);
const total=(events,k)=>events.reduce((n,e)=>n+e[k],0);
function simulate(row,labels,omit=-1){
  const past={a:[],b:[]},events=[];
  for(let episode=0;episode<12;episode++){
    const profile=byRole(s=>fitStream(labels[s],past[s]));
    const masks={a:'',b:''};
    const renewal={episode,episodes:12,mode:'stream',belief:{a:1,b:1}};
    // Remove the read option for this one group. All earlier choices
    // are replayed as recorded up to the specific omitted read.
    let reads=1;
    for(let tick=0;tick<3;tick++){
      const i=episode*3+tick;
      const input={scopes,profile,masks,changes,tick,reads,renewal};
      const probabilities=horizonPosterior(input);
      const best=net(33/34*probabilities.b)>net(33/34*probabilities.a)?'b':'a';
      const law=independentActionLaw(scopes,best);
      const offer=priceRenewal(input);
      const query=i===omit?'none':offer.selected;
      if(i===omit)assert.notEqual(offer.selected,'none');
      const action=investmentDraw('eval-'+i,'action')<law.thresholds.a?'a':'b';
      const read=Number(query!=='none');
      if(read||i===omit)reads=0;
      // Only now resolve the selected bytes. The other role is hidden.
      const bits=byRole(s=>s===action||query==='inspect:'+s?row[s==='a'?'evalA':'evalB'][i]:'?');
      for(const s of scopes)masks[s]+=bits[s];
      const goal=Number(bits[action]);
      events.push({action,query,goal,read,quote:offer.returns[offer.selected]-offer.never});
    }
    for(const s of scopes)past[s].push(masks[s]);
  }
  return events;
}
const entries=[];
const root=mkdtempSync(join(tmpdir(),'dsh-read-audit-'));
try{
  for(const [index,row] of rows.entries()){
    const source=await runWindows(root,row.trainA,row.trainB,{draw:investmentDraw});
    const trial=await runWindows(root,row.evalA,row.evalB,{source,lookahead:'evidence-stream.v1',
      tenant:'continuation',episodes:12,draw:investmentDraw});
    const score=scoreInvestment({row,source,trial,training:'ordinary',policy:'stream',study:'stream'});
    const {groups,...expected}=archive.runs[index].scores.stream;
    assert.equal(archive.runs[index].id,row.id);
    assert.deepEqual(score,expected);
    const {labels}=auditHorizonSource(source.skill,source.training);
    const events=simulate(row,labels);
    for(const [i,e] of events.entries()){
      const actual=trial.exported.events[i];
      assert.equal(actual.receipt.chosenModel,e.action);
      assert.equal(actual.queryReceipt.chosenModel,e.query);
      assert.equal(Number(actual.outcome==='goal-verified'),e.goal);
      if(!e.read)continue;
      const alt=simulate(row,labels,i),end=i-i%3+3;
      assert.deepEqual(alt.slice(0,i),events.slice(0,i));
      assert.equal(alt[i].action,e.action);
      const effect=limit=>{
        const steps=events.slice(i,limit);
        const control=alt.slice(i,limit);
        const changes=steps.filter((x,j)=>x.action!==control[j].action).length;
        const goals=total(steps,'goal')-total(control,'goal');
        const reads=total(steps,'read')-total(control,'read');
        return {changes,goals,reads,net:round(10.5*goals-.4*reads)};
      };
      const group=effect(end);
      assert.equal(group.reads,1);
      entries.push({id:row.id,task:i+1,query:e.query,action:e.action,quote:round(e.quote),
        duplicate:e.query==='inspect:'+e.action,group,throughEnd:effect(36)});
    }
  }
}finally{rmSync(root,{recursive:true,force:true});}
assert.equal(entries.length,archive.totals.stream.reads);
function stats(k){
  const rows=entries.map(e=>e[k]);
  return {changed:rows.filter(x=>x.changes>0).length,improved:rows.filter(x=>x.net>0).length,
    lost:rows.filter(x=>x.net<0).length,unchanged:rows.filter(x=>!x.net).length};
}
console.log(JSON.stringify({design:'post-hoc-omit-single-read-and-resume-next-group',
  independentEffects:false,additive:false,reads:entries.length,duplicates:total(entries,'duplicate'),
  group:stats('group'),throughEnd:stats('throughEnd'),entries},null,2));
