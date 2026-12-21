import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {gunzipSync, gzipSync} from 'node:zlib';
import {openReviewHost} from './cordis-host.mjs';

const script=fileURLToPath(import.meta.url);
const here=path.dirname(script);
const frozen=path.join(here,'../phase3-batch95');
const hash=b=>createHash('sha256').update(b).digest('hex');
const cutoff=Date.parse('2024-01-07T00:00:00Z');
const tenant='replication';

function provision(root, inputs, expectedDigest) {
  const bytes=fs.readFileSync(inputs);
  assert.equal(hash(bytes),expectedDigest);
  const data=JSON.parse(gunzipSync(bytes));
  const schedule=[];
  for(const area of ['members','offers']) fs.mkdirSync(path.join(root,area),{recursive:true});
  for(const m of Object.values(data.members)) {
    const raw=Buffer.from(m.bytes,'base64');
    assert.equal(hash(raw),m.digest);
    fs.writeFileSync(path.join(root,'members',m.digest+'.json'),raw);
  }
  for(const [provider,windows] of Object.entries(data.streams)) for(const w of windows) {
    if(!w.candidates.length) continue;
    schedule.push({provider,at:w.at});
    const candidates=w.candidates.map(([name,version])=>({name,version,digest:data.members[name+'@'+version].digest}));
    const doc={schema:'release-offer.v1',tenant,provider,at:w.at,upstream:w.version,candidates};
    fs.writeFileSync(path.join(root,'offers',hash(JSON.stringify([tenant,provider,w.at]))+'.json'),JSON.stringify(doc));
  }
  return schedule;
}

async function replay(root, phase, design) {
  const host=await openReviewHost({dataDir:path.join(root,'data'),catalogRoot:path.join(root,'catalog'),calibrateThrough:design.calibration?cutoff:undefined,
    probeMajorChanges:design.probe===true,reviewBudget:design.reviewBudget});
  try {
    for(const {provider,at} of JSON.parse(fs.readFileSync(path.join(root,'schedule.json'),'utf8'))) {
      if((phase==='train' && at>cutoff) || (phase==='test' && at<=cutoff)) continue;
      const start=performance.now();
      const ack=await host.invoke(tenant,at,provider,.25);
      fs.appendFileSync(path.join(root,'acks.jsonl'),JSON.stringify({provider,at,ack,wallMs:performance.now()-start})+'\n');
    }
  } finally { await host.dispose(); }
}

export async function runReviewStudy({entry,inputs,expectedDigest,designs}) {
  if(process.argv[2]==='--worker') {
    const [, , , root, phase, mode]=process.argv;
    assert.ok(Object.hasOwn(designs,mode));
    await replay(root,phase,designs[mode]);
    return;
  }
  const [mode,out]=process.argv.slice(2);
  assert.ok(Object.hasOwn(designs,mode) && out,'supply a registered mode and a new output directory');
  fs.mkdirSync(out);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'review-replay-'));
  try {
    const schedule=provision(path.join(root,'catalog'),inputs,expectedDigest);
    fs.writeFileSync(path.join(root,'schedule.json'),JSON.stringify(schedule));
    for(const phase of designs[mode].restart?['train','test']:['all']) {
      const r=spawnSync(process.execPath,[entry,'--worker',root,phase,mode],{stdio:'inherit'});
      if(r.error) throw r.error;
      assert.equal(r.status,0);
    }
    for(const [input,output] of [['data/release-review-v1.sqlite','ledger.sqlite.gz'],['acks.jsonl','acks.jsonl.gz']]) {
      fs.writeFileSync(path.join(out,output),gzipSync(fs.readFileSync(path.join(root,input))),{flag:'wx'});
    }
  } finally { fs.rmSync(root,{force:true,recursive:true,maxRetries:3}); }
}

if(process.argv[1] && path.resolve(process.argv[1])===script) {
  await runReviewStudy({entry:script,inputs:path.join(frozen,'inputs.json.gz'),
    expectedDigest:'b124be022cf02ec2bf740cf61b00d8b5c219a0f9e9b7bcdde9b9bedc49725298',
    designs:{resumed:{calibration:true,restart:true},continuous:{calibration:true},priced:{}}});
}
