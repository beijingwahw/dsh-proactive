import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {auditReleaseWeeks} from '../../../../scripts/lib/audit-release-week-index.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const plain=file=>JSON.parse(fs.readFileSync(file));
const compressed=file=>JSON.parse(gunzipSync(fs.readFileSync(file)));
const sha=v=>createHash('sha256').update(v).digest('hex');
const protocol=plain(path.join(here,'protocol.json'));
const bindingFile=path.join(here,'run-binding.json'),binding=sha(fs.readFileSync(bindingFile));
const hashes=plain(bindingFile);
assert.equal(binding,'7c3a0d9d0ca13e7054e96575d78bb40d417b250ee7118936911722b26d1d2479');
assert.equal(hashes['protocol.json'],'c883b848ff78debb6c003157670527dbe3fc13fe189781cde2c1dfc2a2677bb4');
// Historical scoring needs the frozen inputs. Live producer code is verified
// by run.mjs when executing a replay and may evolve independently afterwards.
for(const [name,digest] of Object.entries(hashes)){
  if(name==='protocol.json'||name.startsWith('providers/'))assert.equal(sha(fs.readFileSync(path.resolve(here,name))),digest);
}
const dataDir=path.resolve(process.argv[2]??path.join(here,'runs'));
const stable=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const costs=[0,.5,1,2];
const verifiedProviders=new Map(), panels={}, checks=[];

function receiptForecast(arm,labels,phase){
  if(['prefetch','per-offer','reactive'].includes(arm))return null;
  let seq=labels.slice();
  if(phase==='eval'){
    if(arm==='reset')seq=[];
    if(arm==='frozen')seq.length=protocol.train;
    if(arm==='shuffled'){
      for(let k=protocol.train;k+3<labels.length;k+=4){
        for(let offset=0;offset<4;offset++)seq[k+offset]=labels[k+3-offset];
      }
    }
  }
  const window=seq.slice(-protocol.forecast.history);
  let yes=protocol.forecast.priorSuccess,n=protocol.forecast.priorFailure+yes;
  for(let j=0;j<window.length;j++){
    const mass=Math.pow(protocol.forecast.decay,window.length-1-j);
    yes+=window[j]*mass;n+=mass;
  }
  return yes/n;
}
function declaredVerdict(range,offer){
  if(typeof range!=='string'||range[0]!=='^'||!stable.test(range.slice(1)))return null;
  const lower=range.slice(1).split('.').map(Number),v=offer.split('.').map(Number);
  if(!lower[0]||![...v,...lower].every(Number.isSafeInteger))return null;
  for(const [i,n] of lower.entries()){
    if(v[i]!==n)return i!==0&&v[i]>n;
  }
  return true;
}
function canonical(v){
  if(Array.isArray(v))return v.map(canonical);
  if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
  return v;
}
function labelDiagnostic(data,panel,feed){
  const phases=[{yes:0,no:0,unknown:0},{yes:0,no:0,unknown:0}];
  for(const [i,row] of data.rows.slice(0,-1).entries()){
    const lo=Date.parse(row.cutoff),hi=Date.parse(data.rows[i+1].cutoff);
    const slot=row.sources.findIndex(s=>s.name===panel.consumer);
    const source=JSON.parse(Buffer.from(data.blobs[row.blobs[slot]],'base64'));
    const counts=phases[Number(i>=protocol.train)];
    for(const event of feed.filter(r=>r.timestamp>lo&&r.timestamp<=hi)){
      const y=declaredVerdict(source.dependencies?.[panel.provider],event.version);
      counts[y===null?'unknown':y?'yes':'no']++;
    }
  }
  const [train,heldout]=phases,majority=train.yes===train.no?null:train.yes>train.no;
  return {train,heldout,unverifiedTrainingMajority:majority,correctWithoutSource:majority===null?0:heldout[majority?'yes':'no'],
    abstainedWithoutSource:majority===null?heldout.yes+heldout.no:0};
}
// Secondary sensitivity of the recorded decisions. This does not refit the
// policy to a new price or select a price for the registered test.
function cheaperThanControls(adaptive,controls){
  let lower=0,lowerOpen=false,upper=Infinity;
  for(const other of controls){
    const intercept=other.evalReads-adaptive.evalReads;
    const slope=adaptive.arrivalReads-other.arrivalReads;
    if(slope===0&&intercept<=0)return null;
    if(slope>0)upper=Math.min(upper,intercept/slope);
    if(slope<0&&intercept/slope>=lower){lower=intercept/slope;lowerOpen=true;}
  }
  return lower<upper?{lower,lowerOpen,upper:Number.isFinite(upper)?upper:null,upperOpen:true}:null;
}
function score(run,panel,arm,data,feed){
  const tenant='release-range/'+panel.consumer;
  assert.deepEqual([run.consumer,run.provider,run.tenant,run.arm,run.binding],[panel.consumer,panel.provider,tenant,arm,binding]);
  assert.equal(run.records.length,protocol.train+protocol.eval);
  assert.ok(Number.isFinite(run.cpuMs)&&run.cpuMs>=0&&Number.isFinite(run.wallMs)&&run.wallMs>0);
  const cached=new Map(),ids=new Set(),attempts=new Set(),operations=new Map(),history=[],early=new Set(),used=new Set();
  const m={offers:0,affirmative:0,negative:0,missing:0,wrong:0,earlyReads:0,arrivalReads:0,cacheAnswers:0,
    readBytes:0,identityChecks:0,brierSum:0,forecasts:0,evalWeeks:0,emptyWeeks:0,evalReadSourcesAcrossWeeks:0};
  let spent;
  for(const [index,{advance,arrivals}] of run.records.entries()){
    const row=data.rows[index],at=Date.parse(row.cutoff),through=Date.parse(data.rows[index+1].cutoff);
    const slot=row.sources.findIndex(s=>s.name===panel.consumer);assert.ok(slot>=0);
    const src=row.sources[slot],digest=row.blobs[slot],ref={name:src.name,version:src.version,integrity:src.integrity,digest};
    const raw=Buffer.from(data.blobs[digest],'base64');
    const range=JSON.parse(raw).dependencies?.[panel.provider]??null;
    const key=JSON.stringify([tenant,ref,panel.provider]);
    const evalWeek=index>=protocol.train,phase=evalWeek?'eval':'train';
    if(index===0||index===protocol.train){spent=0;if(evalWeek&&arm==='per-offer')cached.clear();}
    const starting=cached.get(key),p=receiptForecast(arm,history,phase);
    const events=feed.filter(v=>v.timestamp>at&&v.timestamp<=through);
    assert.equal(arrivals.length,events.length,'eligible offer count');
    const canRead=!starting&&spent<protocol.readsPerPhase;
    const choice=evalWeek&&canRead&&(arm==='prefetch'||(p!==null&&p>.5))?'read':'wait';
    function validateDecision(step,kind,suffix,when,options,chosen,ctx,prediction){
      const d=step.decision;
      assert.match(d.id,/^decision\.[0-9a-f-]{36}$/);assert.ok(!ids.has(d.id));ids.add(d.id);
      assert.equal(d.at,when);assert.equal(d.nodeId,row.id+'/'+suffix);assert.equal(d.taskType,'dependency-'+kind);
      assert.equal(d.policyVersion,'declared-release-review.v1/'+arm);
      assert.deepEqual(d.context,{phase,consumer:ref,provider:panel.provider,...ctx});
      assert.equal(d.chosenModel,chosen);assert.deepEqual(d.candidates,options);
      assert.deepEqual(d.budget,{tokens:0,cost:protocol.readsPerPhase-spent,wallClockMs:null});
      assert.deepEqual(d.behaviorProbabilities,Object.fromEntries(options.map(k=>[k,Number(k===chosen)])));
      assert.deepEqual(Object.keys(d.predictions).sort(),[...options].sort());
      for(const obj of options){
        if(prediction===null)assert.equal(d.predictions[obj],null);
        else assert.ok(typeof d.predictions[obj]==='number'&&Math.abs(d.predictions[obj]-prediction)<1e-14,'receipt forecast');
      }
      if(chosen!=='read'){assert.equal(step.lease,undefined);assert.equal(step.bytes,undefined);}
    }
    function read(step,kind){
      const d=step.decision,identity={tenantId:tenant,instanceId:d.nodeId,occurrence:'manifest-read'};
      const id='op1.'+sha(JSON.stringify([tenant,d.nodeId,'manifest-read']));
      assert.equal(step.lease.operationId,id);assert.ok(!operations.has(id));
      const attempt=step.lease.attemptId;
      assert.match(attempt,/^attempt\.[0-9a-f-]{36}$/);assert.ok(!attempts.has(attempt));attempts.add(attempt);
      const fact={range,source:d.id,operation:id,attempt,at:d.at};
      assert.deepEqual(step.fact,fact);assert.equal(step.bytes,raw.length);
      const binding=sha(JSON.stringify(canonical(['read-declared-range',{consumer:ref,provider:panel.provider}])));
      operations.set(id,{id,identity,binding,state:'tool-completed',cancelRequested:false,attempts:[{id:attempt,state:'tool-completed',
        startedAt:d.at,updatedAt:d.at,evidence:digest}]});
      spent++;
      assert.ok(spent<=protocol.readsPerPhase);
      if(evalWeek){
        m.readBytes+=raw.length;
        if(kind==='advance'){m.earlyReads++;early.add(d.id);}else m.arrivalReads++;
      }
      const record={fact,index};
      if(!(evalWeek&&arm==='per-offer'))cached.set(key,record);
      return record;
    }
    validateDecision(advance,'advance','advance',at,canRead?['read','wait']:['wait'],choice,{
      source:starting?.fact.source??null,target:'at-least-one-eligible-offer-before-week-end',through},p);
    if(choice==='read')read(advance,'advance');else assert.equal(advance.fact,undefined);
    assert.equal(advance.artifact,undefined);
    if(evalWeek){
      m.evalWeeks++;m.identityChecks++;if(!events.length)m.emptyWeeks++;
      if(p!==null){m.forecasts++;m.brierSum+=(advance.decision.predictions[choice]-Number(events.length>0))**2;}
    }
    for(const [k,event] of events.entries()){
      const step=arrivals[k],prior=cached.get(key);
      const act=prior?'reuse':spent<protocol.readsPerPhase?'read':'missing';
      validateDecision(step,'offer',event.version,event.timestamp,[act],act,{offer:event.version,
        source:prior?.fact.source??null,target:'manifest-declares-offer-compatible'},null);
      const receipt=act==='read'?read(step,'offer'):prior;
      assert.deepEqual(step.fact,receipt?.fact??null);
      const truth=declaredVerdict(range,event.version);
      if(evalWeek){m.offers++;m.identityChecks++;if(act==='reuse')m.cacheAnswers++;}
      if(receipt&&truth!==null){
        assert.ok(step.artifact,'missing persisted answer');
        const bytes=Buffer.from(step.artifact.bytes,'base64'),goal=JSON.parse(bytes);
        assert.equal(sha(bytes),step.artifact.digest);
        assert.equal(step.artifact.name,'goals/'+step.decision.id+'.json');
        const expected={schema:'declared-range-answer.v1',tenant,consumer:ref,provider:panel.provider,
          version:event.version,decisionId:step.decision.id,source:receipt.fact.source,operation:receipt.fact.operation,
          attempt:receipt.fact.attempt,verdict:truth};
        assert.deepEqual(goal,expected,'persisted judgment or provenance conflicts with release evidence');
        assert.equal(step.answer,goal.verdict);
        if(evalWeek){
          m[truth?'affirmative':'negative']++;
          used.add(receipt.fact.source);
          if(receipt.index<index)m.evalReadSourcesAcrossWeeks++;
        }
      }else{
        assert.equal(step.artifact,null);assert.equal(step.answer,null);
        if(evalWeek)m.missing++;
      }
    }
    history.push(Number(events.length>0));
  }
  assert.equal(run.operations.version,1);
  assert.equal(run.operations.records.length,operations.size);
  for(const rec of run.operations.records){assert.deepEqual(rec,operations.get(rec.id));operations.delete(rec.id);}
  assert.equal(operations.size,0);
  const byWaitPremium=Object.fromEntries(costs.map(w=>[w,m.earlyReads+(1+w)*m.arrivalReads]));
  const brier=m.forecasts?m.brierSum/m.forecasts:null;
  delete m.brierSum;
  return {...m,evalReads:m.earlyReads+m.arrivalReads,unusedEarly:[...early].filter(id=>!used.has(id)).length,
    byWaitPremium,brier,wholeRunCpuMs:run.cpuMs,wholeRunWallMs:run.wallMs};
}

for(const panel of protocol.panels){
  const prior=path.resolve(here,'..',panel.previous);
  const filename=path.resolve(here,'..',panel.file);
  assert.equal(sha(fs.readFileSync(filename)),panel.sha256);
  const data=compressed(filename);
  auditReleaseWeeks(plain(path.join(prior,'protocol.json')).panels.find(p=>p.id===panel.panel),data,
    compressed(path.join(prior,'inputs/release-catalog.json.gz')));
  const provider=compressed(path.join(here,'providers',panel.provider+'.json.gz'));
  assert.equal(provider.name,panel.provider);
  const feed=Object.entries(provider.index).filter(([v])=>stable.test(v)).map(([version,v])=>({version,timestamp:Date.parse(v.time)}));
  assert.ok(feed.every(r=>Number.isFinite(r.timestamp)));feed.sort((a,b)=>a.timestamp-b.timestamp||a.version.localeCompare(b.version));
  const relevant=feed.filter(r=>r.timestamp>Date.parse(data.rows[0].cutoff)&&r.timestamp<=Date.parse(data.rows.at(-1).cutoff));
  if(!verifiedProviders.has(provider.name))verifiedProviders.set(provider.name,new Set());
  for(const ev of relevant){
    const v=ev.version,meta=provider.index[v],manifest=JSON.parse(Buffer.from(provider.members[v],'base64'));
    assert.deepEqual([manifest.name,manifest.version],[provider.name,v]);
    assert.match(meta.integrity,/^sha512-[A-Za-z0-9+/]{86}==$/);
    assert.equal(meta.tarball,'https://registry.npmjs.org/'+provider.name+'/-/'+provider.name+'-'+v+'.tgz');
    verifiedProviders.get(provider.name).add(v);
  }
  const result={};
  for(const arm of protocol.arms){
    const run=compressed(path.join(dataDir,panel.consumer+'-'+arm+'.json.gz'));
    const scoreThis=r=>score(r,panel,arm,data,feed);
    result[arm]=scoreThis(run);
    if(panel===protocol.panels[0]&&arm==='adaptive'){
      const example=r=>r.records.find(w=>w.arrivals.length).arrivals[0];
      const trials={
        forecast:r=>{r.records[protocol.train].advance.decision.predictions.wait=.99;},
        propensity:r=>{r.records[0].advance.decision.behaviorProbabilities=null;},
        choiceTime:r=>{example(r).decision.at++;},
        fabricatedOffer:r=>{r.records[0].arrivals.push(example(r));},
        missingOffer:r=>{r.records.find(w=>w.arrivals.length).arrivals.pop();},
        evidence:r=>{example(r).fact.source='different';},
        artifact:r=>{const a=example(r).artifact;const g=JSON.parse(Buffer.from(a.bytes,'base64'));g.verdict=!g.verdict;
          const b=Buffer.from(JSON.stringify(g));a.digest=sha(b);a.bytes=b.toString('base64');},
        missingArtifact:r=>{example(r).artifact=null;},
        ledger:r=>{r.operations.records[0].attempts[0].state='goal-verified';}
      };
      for(const [name,mutate] of Object.entries(trials)){
        const clone=structuredClone(run);mutate(clone);assert.throws(()=>scoreThis(clone),assert.AssertionError,name);checks.push(name);
      }
    }
  }
  const eligible=result.reactive.offers>0;
  const correct=Object.values(result).every(r=>r.missing===0&&r.wrong===0&&r.affirmative+r.negative===r.offers);
  const controls=['frozen','reset','shuffled','prefetch','reactive'];
  panels[panel.consumer]={provider:panel.provider,arms:result,labelDiagnostic:labelDiagnostic(data,panel,feed),
    strictCheaperWaitPremium:cheaperThanControls(result.adaptive,controls.map(a=>result[a])),
    reuse:eligible?correct&&result.reactive.evalReads<result['per-offer'].evalReads:null,
    learning:eligible?correct&&controls.every(arm=>result.adaptive.byWaitPremium[1]<result[arm].byWaitPremium[1]):null};
}
for(const [name,checked] of verifiedProviders){
  const p=compressed(path.join(here,'providers',name+'.json.gz'));
  assert.deepEqual([...checked].sort(),Object.keys(p.members).sort());
}
const eligible=Object.values(panels).filter(p=>p.learning!==null);
const results={protocol:hashes['protocol.json'],runBinding:binding,panels,checks,
  providerMembers:Object.fromEntries([...verifiedProviders].map(([k,v])=>[k,v.size])),
  reuseGate:eligible.length>0&&eligible.every(p=>p.reuse),learningGate:eligible.length>0&&eligible.every(p=>p.learning),
  offPolicyValue:{identifiable:false,reason:'Deterministic behavior has zero support for unchosen timing actions. Comparisons use separate direct replays.'}};
const resultFile=process.argv[3]??path.join(here,'results.json');
const serialized=JSON.stringify(results,null,2)+'\n';
if(fs.existsSync(resultFile))assert.deepEqual(plain(resultFile),results);else fs.writeFileSync(resultFile,serialized,{flag:'wx'});
for(const [name,p] of Object.entries(panels))console.log(name,p.arms.reactive.offers,
  protocol.arms.map(a=>p.arms[a].byWaitPremium[1]).join('/'),p.reuse,p.learning);
console.log('score tamper controls',checks.length);
