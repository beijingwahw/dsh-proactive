import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {fitSchedules,read,readArm,round,sha,study} from './lib/fit-paired-read-schedule.mjs';
import {rowLabels,scoreTrajectory,assessNoQuerySupport} from './score-optional-native-dispatch.mjs';
import {auditReleaseWeeks} from './lib/audit-release-week-index.mjs';

const file=name=>path.join(study,name);
const registration=read(file('registration.json')),protocol=read(file('protocol.json'));
const diagnostic=read(file('diagnostic/protocol.json'));
const fit=fitSchedules(registration);
assert.deepEqual(fit,read(file('fit.json')));
assert.equal(fit.selected,protocol.selectedRule);
assert.equal(protocol.fitSha256,sha(file('fit.json')));
assert.equal(protocol.registrationSha256,sha(file('registration.json')));
assert.equal(diagnostic.primaryProtocolSha256,sha(file('protocol.json')));
assert.equal(diagnostic.frozenBuildSha256,protocol.frozenBuildSha256);
assert.deepEqual(protocol.panels,registration.panels);assert.deepEqual(diagnostic.panels,registration.panels);
const bestAge=fit.candidates.filter(r=>r.rule.startsWith('paired-age-')).reduce((a,b)=>b.integrated>a.integrated?b:a);
assert.equal(diagnostic.selectedRule,bestAge.rule);
const key=rule=>'full/value/observed-value/'+rule;
const first=key('paired-first.v1'),second=key('paired-second.v1'),selected=key(fit.selected);
const controls=[first,second,key('paired-opportunity.v1'),'full/value/observed-value','full/none/observed-value',
  ...['frozen','reset','shuffled'].map(mode=>[mode,'value','observed-value',fit.selected].join('/')),
  'static/value/observed-value/paired-first.v1','static/value/observed-value/paired-second.v1'];
const catalog=read(file('inputs/release-catalog.json.gz'));
const report={version:'native-cadence-transfer.v1',fitWinner:fit.selected,diagnosticRule:bestAge.rule,
  metric:'total verified net work credits over 42 evaluation weeks',panels:{}};

for(const panel of protocol.panels){
  assert.ok(panel.first>registration.fitLast);
  const data=read(file('inputs/'+panel.id+'.json.gz')),tape=read(file(panel.id+'-tape.json'));
  auditReleaseWeeks(panel,data,catalog);
  const labels=rowLabels(data),scores={},arms={};
  let diagnosticRun;
  for(const [p,folder] of [[protocol,study],[diagnostic,file('diagnostic')]]){
    assert.deepEqual(read(path.join(folder,'runs',panel.id+'-tape.json')),tape);
    for(const arm of p.arms){
      const name=arm.join('/'),run=readArm(folder,panel,arm);
      const score=()=>scoreTrajectory(p,panel,labels,tape,run,...arm);
      const s=score();
      if(p===diagnostic){
        diagnosticRun=run;
        const receipt=run.records[panel.train].query.context.pairedRead.cadence;
        const source=receipt.sources[0];
        receipt.sources[0]=run.records[panel.train+1].prior.id;
        try{assert.throws(score,{code:'ERR_ASSERTION'});}finally{receipt.sources[0]=source;}
        receipt.quiet=!receipt.quiet;
        try{assert.throws(score,{code:'ERR_ASSERTION'});}finally{receipt.quiet=!receipt.quiet;}
      }
      assert.equal(s.trainQueries,0);assert.ok(s.queries<=p.informationBudget);
      scores[name]=s;
      arms[name]={net:s.net,integrated:s.integratedNet,goals:s.goals,reads:s.queries,priorBrier:s.priorBrier,
        atDispatchBrier:s.actionBrier,cpuMs:s.cpuMs,wallMs:s.wallMs};
    }
  }
  const challenger=scores[key(bestAge.rule)],pairs=[];
  for(let i=0;i<challenger.rows.length;i+=2){
    const a=challenger.rows.slice(i,i+2),slot=a[0].query!==null?1:2;
    assert.equal(a.filter(row=>row.query!==null).length,1);
    const amounts=(s,k)=>round(s.rows[i][k]+s.rows[i+1][k]);
    const actualSource=slot===1?scores[first]:scores[second];
    for(let j=0;j<2;j++){
      const actual=a[j],reference=actualSource.rows[i+j];
      for(const field of ['id','labels','query','actual','success','actualNet','expectedNet'])
        assert.deepEqual(actual[field],reference[field]);
    }
    pairs.push({tasks:a.map(r=>r.id),cadence:diagnosticRun.records[panel.train+i].query.context.pairedRead.cadence,
      actualSlot:slot,net:amounts(challenger,'actualNet'),readFirstOverSecond:round(amounts(scores[first],'actualNet')-amounts(scores[second],'actualNet')),
      integratedFirstOverSecond:round(amounts(scores[first],'expectedNet')-amounts(scores[second],'expectedNet'))});
  }
  const contrasts=Object.fromEntries(controls.map(k=>[k,{realized:round(scores[selected].net-scores[k].net),
    integrated:round(scores[selected].integratedNet-scores[k].integratedNet)}]));
  const gate=Object.values(contrasts).every(c=>c.realized>0&&c.integrated>0);
  const ope=assessNoQuerySupport(diagnosticRun.records,key(bestAge.rule));
  assert.equal(ope.trajectoryValue,null);assert.equal(ope.supportGaps,21);
  const contextGroups=[true,false,null].map(quiet=>{
    const group=pairs.filter(p=>p.cadence.quiet===quiet);
    return {quiet,n:group.length,firstOverSecond:round(group.reduce((v,p)=>v+p.readFirstOverSecond,0)),
      integratedFirstOverSecond:round(group.reduce((v,p)=>v+p.integratedFirstOverSecond,0))};
  });
  // Perfect hindsight only over the two fixed schedules with the same dispatch.
  const bestPossible=(k,base)=>round(base+pairs.reduce((v,p)=>v+Math.max(0,-p[k]),0));
  const hindsight={net:bestPossible('readFirstOverSecond',scores[first].net),
    integrated:bestPossible('integratedFirstOverSecond',scores[first].integratedNet)};
  report.panels[panel.id]={arms,contrasts,pairs,contextGroups,hindsight,diagnosticNoReadOpe:ope,registeredGatePassed:gate};
  console.log(JSON.stringify({panel:panel.id,selected:arms[selected],diagnostic:arms[key(bestAge.rule)],second:arms[second],
    greedy:arms['full/value/observed-value'],firstSlots:pairs.filter(p=>p.actualSlot===1).length,gate}));
}
const result=file('study-results.json');
if(process.argv.includes('--record'))fs.writeFileSync(result,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
else {
  assert.deepEqual(report,read(result));
  execFileSync(process.execPath,['--import','tsx',fileURLToPath(new URL('./check-paired-age.mjs',import.meta.url))],
    {stdio:'inherit',windowsHide:true});
}
