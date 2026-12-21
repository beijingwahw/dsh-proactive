import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync,gzipSync} from 'node:zlib';
import {Context} from '@deepseek-ai/cordis';
import plugin,{runWithExecutionContext} from '../../../../dist/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), script = fileURLToPath(import.meta.url);
const tenant = 'replication', hash = b => createHash('sha256').update(b).digest('hex');
const split = Date.parse('2024-01-07T00:00:00Z');
function prepare(root) {
  const packed=fs.readFileSync(path.join(here,'inputs.json.gz'));
  assert.equal(hash(packed),fs.readFileSync(path.join(here,'input.sha256'),'utf8').trim());
  const corpus=JSON.parse(gunzipSync(packed)), schedule=[];
  for(const area of ['members','offers']) fs.mkdirSync(path.join(root,'catalog',area),{recursive:true});
  for(const m of Object.values(corpus.members)) {
    const raw=Buffer.from(m.bytes,'base64'); assert.equal(hash(raw),m.digest);
    fs.writeFileSync(path.join(root,'catalog/members',m.digest+'.json'),raw);
  }
  for(const [provider,windows] of Object.entries(corpus.streams)) for(const w of windows) {
    if(!w.candidates.length) continue;
    const candidates=w.candidates.map(([name,version])=>({name,version,digest:corpus.members[name+'@'+version].digest}));
    const offer={schema:'release-offer.v1',tenant,at:w.at,provider,upstream:w.version,candidates};
    fs.writeFileSync(path.join(root,'catalog/offers',hash(JSON.stringify([tenant,provider,w.at]))+'.json'),JSON.stringify(offer));
    schedule.push({at:w.at,provider});
  }
  fs.writeFileSync(path.join(root,'schedule.json'),JSON.stringify(schedule));
}
async function execute(root,allocation,phase) {
  const dataDir=path.join(root,'data'), ctx=new Context();
  const fiber=ctx.plugin(plugin,{dataDir,experienceStorePath:path.join(dataDir,'experience.json'),enableProgress:false,
    models:[{id:'unused',endpoint:'http://127.0.0.1:1'}],llm:{fetchImpl:async()=>{throw Error('unexpected model call');}},
    sentinel:{signalSources:[],watchCodeChanges:false,watchErrors:false,watchPerformance:false,aggregationWindow:60},
    autonomy:{enabled:false},encryption:{enabled:false},sync:{localNodeId:'budget-test',peers:[]},
    consensus:{enabled:false},hotReload:{enabled:false},tenants:[],
    releaseReview:{catalogRoot:path.join(root,'catalog'),reviewBudget:{periodWeeks:8,maxReads:2,allocation}}});
  await fiber.await();
  try {
    const tools=ctx.get('schedulerTools'), authority=tools.gateway.contexts;
    for(const {at,provider} of JSON.parse(fs.readFileSync(path.join(root,'schedule.json')))) {
      if(phase==='train' && at>split || phase==='test' && at<=split) continue;
      const handle=authority.issue({scope:'tenant',tenantId:tenant,principal:{kind:'agent',id:'review-test'},
        capabilities:['tool:invoke:review_release'],budget:{tokens:0,cost:.25,wallClockMs:60000},
        expiresAt:Date.now()+60000,audience:'tool-execute',purpose:'review-verification'});
      try {
        const start=performance.now();
        const ack=await runWithExecutionContext(handle,()=>tools.invoke('review_release',{at,provider}));
        fs.appendFileSync(path.join(root,'acks.jsonl'),JSON.stringify({at,provider,ack,wallMs:performance.now()-start})+'\n');
      } finally {authority.revoke(handle,'done');}
    }
  } finally {await fiber.dispose();}
}
if(process.argv[2]==='--worker') {
  await execute(...process.argv.slice(3));
} else {
  const [arm,out]=process.argv.slice(2);
  assert.ok(['arrival','opportunity','evidence','resumed'].includes(arm) && out);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'scarce-credits-'));
  try {
    prepare(root);
    for(const phase of arm==='resumed'?['train','test']:['all'])
      execFileSync(process.execPath,[script,'--worker',root,arm==='resumed'?'evidence':arm,phase],{stdio:'inherit'});
    fs.mkdirSync(out);
    for(const [file,name] of [['data/release-review-v1.sqlite','ledger.sqlite.gz'],['acks.jsonl','acks.jsonl.gz']])
      fs.writeFileSync(path.join(out,name),gzipSync(fs.readFileSync(path.join(root,file))),{flag:'wx'});
  } finally {fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
}
