// Replay both policy definitions and calculate the preregistered contrasts on identical dates.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {scoreNatural} from './score-native-file-history.mjs';
const [protocolPath,inputs,evidence,output]=process.argv.slice(2);
const read=f=>JSON.parse(fs.readFileSync(f));
const protocol=read(protocolPath),panels=[];
const delta=(a,b)=>({realized:Number((a.net-b.net).toFixed(6)),
  integrated:Number((a.fixedBytesTimelyManifestExpectedNet-b.fixedBytesTimelyManifestExpectedNet).toFixed(6))});
for(const p of protocol.panels){
  const data=read(path.join(inputs,p.id+'.json')),tape=read(path.join(evidence,p.id+'-tape.json'));
  const catalog=data.kind?read(path.join(inputs,'release-catalog.json')):undefined;
  const summaries={},failures=[],models=['joint-pair.v1','lagged-pair.v1'];
  for(const model of models){
    const runs=protocol.arms.map(([m,i])=>JSON.parse(gunzipSync(fs.readFileSync(path.join(evidence,[p.id,m,i,model].join('-')+'.json.gz')))));
    const calc=()=>scoreNatural(protocol,data,tape,runs,model,catalog);
    const report=calc();
    assert.equal(report.gatePassed,null);
    assert.deepEqual(report,read(path.join(evidence,p.id+'-'+model+'-score.json')));
    summaries[model]=report.summaries;
    if(model!=='lagged-pair.v1')continue;
    const tasks=runs[0].records;
    for(let i=p.train;i<tasks.length;i++){
      const r=tasks[i],favoured=r.prior.context.actionDistribution.preferred;
      const changes=data.rows[i+1].blobs.map((b,j)=>!Buffer.from(data.blobs[b],'base64').equals(Buffer.from(data.blobs[data.rows[i].blobs[j]],'base64')));
      if(!changes[protocol.scopes.indexOf(favoured)]&&changes.some(Boolean)){
        failures.push({id:r.task.id,priorPreferred:favoured,query:r.query.chosenModel,changed:changes,executed:r.action.chosenModel,goal:r.observedGoal});
      }
    }
    const j=tasks.at(-1).prior.context.windowForecast.joint;
    for(const [obj,key,fake] of [[j.source,'decisionId',tasks[0].action.id],[j,'contextWeight',j.contextWeight+.01],
      [j,'shuffled',!j.shuffled],[tasks.at(-1),'reportedNet',1e6]]){
      const original=obj[key];obj[key]=fake;
      try{assert.throws(calc);}finally{obj[key]=original;}
    }
    const fixed=runs.find(r=>r.config.mode==='static'&&r.config.information==='always');
    if(fixed){
      for(const [i,r] of fixed.records.entries()){
        if(i<p.train)continue;
        const changed=data.rows[i+1].blobs.map((b,j)=>b!==data.rows[i].blobs[j]);
        const preferFirst=changed[0],edge=Number((2n**48n*BigInt(preferFirst?19:1))/20n);
        const choice=tape[r.task.id].action<edge?0:1;
        assert.equal(r.observedGoal,changed[choice]);
        assert.equal(r.queryAttempts.length,1);
      }
    }
  }
  const lag=summaries[models[1]],pool=summaries[models[0]],full=lag['full/value'];
  const contrasts={acquisition:delta(full,lag['full/none']),priorHistory:delta(lag['full/none'],pool['full/none']),
    conditionalVersusPooled:delta(full,pool['full/value']),learningVersusFrozen:delta(full,lag['frozen/value']),
    learningVersusReset:delta(full,lag['reset/value']),learningVersusShuffled:delta(full,lag['shuffled/value']),
    versusStatic:delta(full,lag['static/none']),...(lag['static/always']?{versusFixedRead:delta(full,lag['static/always'])}:{})};
  panels.push({panel:p.id,train:p.train,eval:p.parents-p.train,contrasts,
    strongGate:Object.values(contrasts).every(c=>c.realized>0&&c.integrated>0),alternativeOnlyCases:failures});
}
const report={version:'native-history-comparison.v1',unit:'work-credit',panels,
  allPanelsPassed:panels.every(p=>p.strongGate),productionValue:null};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(panels.map(p=>[p.panel,p.strongGate,p.contrasts.acquisition,p.contrasts.priorHistory])));
