import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';

const retain=process.argv.includes('--retain-checkpoints');
const [protocolFile,dataFile,destination,byteChangeModelArg] = process.argv.slice(2).filter(x=>x!=='--retain-checkpoints');
const protocol=JSON.parse(fs.readFileSync(protocolFile));
const historyProbe=protocol.version==='synthetic-history-probe.v1';
const scarce=protocol.version==='scarce-native-dispatch.v1';
if(scarce && protocol.frozenBuildSha256!==undefined){
  const actorBuild=fs.readFileSync(new URL('../dist/index.mjs',import.meta.url));
  assert.equal(createHash('sha256').update(actorBuild).digest('hex'),protocol.frozenBuildSha256,
    'runner differs from the frozen build in the study protocol');
}
const optionalProtocol=scarce||historyProbe||['optional-native-dispatch.v1','observed-native-dispatch.v1'].includes(protocol.version);
const byteChangeModel=byteChangeModelArg ?? (optionalProtocol?'joint-pair.v1':undefined);
if(byteChangeModel!==undefined)assert.ok(['joint-pair.v1','lagged-pair.v1'].includes(byteChangeModel) && protocol.models?.includes(byteChangeModel));
const rawData = fs.readFileSync(dataFile);
const data = JSON.parse(dataFile.endsWith('.gz') ? gunzipSync(rawData) : rawData);
const panel=protocol.panels.find(p=>p.id===data.panel);
assert.ok(panel && panel.tip===data.tip && panel.parents+1===data.rows.length);
assert.equal(data.kind,protocol.sourceKind);
const informationBudget=(scarce||historyProbe)?protocol.informationBudget:panel.parents;
assert.ok(Number.isSafeInteger(informationBudget)&&informationBudget>=0);
const rowId=row=>data.kind==='npm-release-weeks.v1'?row.id:row.commit;
const output=path.resolve(destination);
fs.mkdirSync(output,{recursive:true});
const tapeFile=path.join(output,panel.id+'-tape.json');
if (optionalProtocol) {
  const source = path.join(path.dirname(protocolFile), panel.id + '-tape.json');
  const bytes = fs.readFileSync(source);
  const tape = JSON.parse(bytes);
  assert.deepEqual(Object.keys(tape).sort(), data.rows.slice(1).map(rowId).sort());
  const randomizedPairs = protocol.arms.some(arm => arm[3] === 'paired-random.v1');
  for (const [index, row] of data.rows.slice(1).entries()) {
    const item = tape[rowId(row)];
    const pairStart = randomizedPairs && index >= panel.train && (index - panel.train) % 2 === 0;
    assert.deepEqual(Object.keys(item).sort(), pairStart ? ['action', 'pair', 'prior'] : ['action', 'prior']);
    for (const draw of Object.values(item)) assert.ok(Number.isSafeInteger(draw) && draw >= 0 && draw < 2 ** 48);
  }
  if (!fs.existsSync(tapeFile)) fs.writeFileSync(tapeFile, bytes, {flag:'wx'});
  assert.deepEqual(JSON.parse(fs.readFileSync(tapeFile)), tape, 'run tape differs from protocol directory');
} else if(!fs.existsSync(tapeFile)){
  const tape=Object.fromEntries(data.rows.slice(1).map(row=>[rowId(row),
    {prior:randomBytes(6).readUIntBE(0,6),action:randomBytes(6).readUIntBE(0,6)}]));
  fs.writeFileSync(tapeFile,JSON.stringify(tape)+'\n',{flag:'wx'});
}
const tape=JSON.parse(fs.readFileSync(tapeFile));
const actor=fileURLToPath(new URL('./lib/native-file-history-actor.mjs',import.meta.url));
const {scopes}=protocol;
// Calendar dates are local instance ids. Bind the experiment tenant to the
// actual ordered release sources so different package pairs can share a store.
const tenantId=(protocol.version==='native-rule-return.v1'||optionalProtocol)?'release-weeks-'+createHash('sha256')
  .update(JSON.stringify([protocol.sourceKind,panel.paths])).digest('hex'):'natural-file-'+panel.id;

async function run(armSpec){
  const [mode,arm,dispatch,pairRule] = armSpec;
  const acquisitionRule=scarce?pairRule:arm==='earned'?'verified-excess-return.v1':arm==='quiet'?'previous-quiet-read.v1':undefined;
  const optionalDispatch=optionalProtocol?dispatch:undefined;
  const information=acquisitionRule?'value':arm;
  if(acquisitionRule&&!scarce)assert.equal(protocol.version,'native-rule-return.v1');
  if(arm==='quiet')assert.equal(protocol.skill?.version,acquisitionRule);
  const name=[panel.id,mode,arm,...(pairRule?[pairRule]:[]),...(dispatch==='observed-value'||(dispatch==='execute'&&arm==='none')?[dispatch]:[]),...(byteChangeModel?[byteChangeModel]:[])].join('-');
  const out=path.join(output,name+'.json.gz');
  if(fs.existsSync(out)){
    if(retain)assert.ok(fs.existsSync(path.join(output,name+'.checkpoint.json.gz')));
    const prior=JSON.parse(gunzipSync(fs.readFileSync(out)));
    assert.deepEqual(prior.records.map(r=>r.task.id),data.rows.slice(1).map(rowId));
    assert.equal(prior.config.mode,mode); assert.equal(prior.config.information,information);
    assert.equal(prior.config.acquisitionRule,acquisitionRule);
    assert.equal(prior.config.dispatchPolicy,optionalDispatch);
    assert.equal(prior.config.tenantId,tenantId);
    assert.equal(prior.config.byteChangeModel,byteChangeModel);
    assert.equal(prior.config.informationBudget,informationBudget);
    let spent=0;
    for(const [i,r] of prior.records.entries()){assert.equal(r.prior.context.actionRandomization.numerator,tape[r.task.id].prior);
      assert.equal(r.action.context.actionRandomization.numerator,tape[r.task.id].action);
      if(pairRule==='paired-random.v1'){
        const assign=i>=panel.train && (i-panel.train)%2===0 && spent<informationBudget;
        assert.equal(r.query.context.randomization?.numerator,assign?tape[r.task.id].pair:undefined);
        spent+=r.queryAttempts.length;
      }
    }
    return;
  }
  const prefix=historyProbe?'dsh-native-probe-':'dsh-native-'+name+'-';
  const root=fs.mkdtempSync(path.join(os.tmpdir(),prefix));
  const input=path.join(root,'input');
  fs.mkdirSync(input);
  function release(row){
    scopes.forEach((s,i)=>fs.writeFileSync(path.join(input,s+'.txt'),Buffer.from(data.blobs[row.blobs[i]],'base64')));
  }
  release(data.rows[0]);
  const config={tenantId,scopes,seed:1,mode,objective:'change',
    ...(acquisitionRule?{acquisitionRule}:{}),
    ...(acquisitionRule==='paired-random.v1'?{informationEntropy:{method:'host-uniform-48.v1',sourceId:'native-pair-timing.v1'}}:{}),
    ...(optionalDispatch?{dispatchPolicy:optionalDispatch}:{}),
    forecast:'task-window',...(byteChangeModel?{byteChangeModel}:{}),information,trainingInformation:'none',informationBudget,
    actionSampling:'epsilon-uniform-48.v1'};
  const worker=fork(actor,[],{cwd:root,execArgv:[],stdio:['ignore','ignore','inherit','ipc']});
  const stopped=new Promise(resolve=>worker.once('exit',resolve));
  const call=m=>new Promise((resolve,reject)=>{
    const cleanup=()=>{worker.off('exit',onExit);worker.off('message',onMessage);worker.off('error',onError);};
    const onError=e=>{cleanup();reject(e);};
    const onExit=(code,signal)=>onError(Error('actor ended '+code+' '+signal));
    const onMessage=r=>{cleanup();if(r.error)reject(Error(r.error));else resolve(r);};
    worker.once('exit',onExit);worker.once('error',onError);worker.once('message',onMessage);worker.send(m);
  });
  try{
    await call({stage:'open',config});
    const records=[];
    for(let i=1;i<data.rows.length;i++){
      const row=data.rows[i], at=10000+3000*(i-1);
      const task={id:rowId(row),phase:i<=panel.train?'train':'eval',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000};
      const first=await call({stage:'plan',task,entropy:tape[task.id]});
      release(row);
      const q=first.query.chosenModel;
      const prepared=await call({stage:'prepare',acquired:q==='none'?null:q.slice('inspect:'.length)});
      const entry=i%2?'ordinary':'prospective';
      const settled=await call({stage:'execute',chosen:prepared.action.chosenModel,
        dispatch:prepared.action.context.dispatch?.selected==='skip'?'skip':'execute',entry,
        restart:i===panel.train || i===panel.parents || (scarce && i===panel.train+1)});
      records.push({task,entry,...first,...prepared,...settled});
    }
    const resources=await call({stage:'close'});
    if(retain)fs.writeFileSync(path.join(output,name+'.checkpoint.json.gz'),gzipSync(fs.readFileSync(path.join(root,'state.json'))),{flag:'wx'});
    fs.writeFileSync(out,gzipSync(JSON.stringify({config,resources,records})),{flag:'wx'});
    console.log(JSON.stringify({name,tasks:records.length,resources}));
  } finally {
    if(!fs.existsSync(out) && worker.connected)worker.kill();
    await stopped;
    // An incomplete run keeps its checkpoint for diagnosis.
    if(fs.existsSync(out))fs.rmSync(root,{recursive:true,force:true});
  }
}
for(const arm of protocol.arms)await run(arm);
