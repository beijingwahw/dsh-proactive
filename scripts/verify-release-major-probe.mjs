import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openReviewHost} from '../benchmarks/proactive/evidence-upgrade/phase3-batch96/cordis-host.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'major-probe-'));
const first=Date.UTC(2024,0,7),week=7*86400000;
const catalogRoot=path.join(root,'catalog'),dataDir=path.join(root,'data');
for(const folder of ['offers','members']) fs.mkdirSync(path.join(catalogRoot,folder),{recursive:true});
function publish(i,upstream,corrupt=false) {
  const at=first+i*week;
  const candidates=(corrupt?['zulu','client']:['client']).map(name=>{
    const version='1.0.'+i;
    const bytes=JSON.stringify({name,version});
    fs.writeFileSync(path.join(catalogRoot,'members',sha(bytes)+'.json'),corrupt?'{}':bytes);
    return {name,version,digest:sha(bytes)};
  });
  fs.writeFileSync(path.join(catalogRoot,'offers',sha(JSON.stringify(['one','lib',at]))+'.json'),
    JSON.stringify({schema:'release-offer.v1',tenant:'one',provider:'lib',at,upstream,candidates}));
  return at;
}
let host;
try {
  const open=()=>openReviewHost({dataDir,catalogRoot,probeMajorChanges:true});
  host=await open();
  for(const [i,v,out] of [[0,'1.0.0','client'],[1,'1.0.1','client'],[2,'1.1.0','@skip'],
    [3,'2.0.0','client'],[4,'2.9.0','@skip'],[5,'1.0.9','@skip'],[6,'9007199254740992.0.0','client'],[7,'9007199254740993.0.0','client']]){
    const at=publish(i,v,i===3);
    if(i===4){await host.dispose();host=await open();}
    const a=await host.invoke('one',at,'lib',.25);
    assert.equal(a.choice,out,'action at week '+i);
    if(i===3) assert.equal(a.evidenceKind,'capability-failure');
  }
  const db=new DatabaseSync(path.join(dataDir,'release-review-v1.sqlite'),{readOnly:true});
  try {
    const rows=db.prepare('SELECT receipt FROM decisions ORDER BY at').all().map(r=>JSON.parse(r.receipt));
    assert.equal(rows[3].context.priorPaidMajor,'1');
    assert.equal(rows[3].context.reason,'major-change-probe');
    assert.equal(rows[3].predictions.client,.25);
    assert.equal(rows[3].behaviorProbabilities.client,1);
    assert.equal(rows[4].context.priorPaidMajor,'2');
    assert.equal(rows[4].context.evidenceCursor,3);
    assert.equal(rows[7].context.priorPaidMajor,'9007199254740992');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM grants').get().n,5);
  } finally {db.close();}
  const before=await host.invoke('one',first+7*week);
  await host.dispose();
  host=await openReviewHost({dataDir,catalogRoot});
  const existing=await host.invoke('one',first+7*week);
  assert.equal(existing.digest,before.digest);
  const next=await host.invoke('one',publish(8,'9007199254740994.0.0'));
  assert.equal(next.choice,'@skip');
  console.log('passed: priced tie, minor change, charged failure, restart, major rollback and large adjacent majors');
} finally {await host?.dispose();fs.rmSync(root,{recursive:true,force:true});}
