import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync,gzipSync} from 'node:zlib';
import {replayDeclaredRelease} from '../../../../scripts/lib/replay-declared-release.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const previous=path.resolve(here,'../phase3-batch82');
const read=(dir,name)=>fs.readFileSync(path.resolve(dir,name));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=dir=>sha(read(dir,'binding.json'));
for(const dir of [here,previous]){
  for(const [name,hash] of Object.entries(JSON.parse(read(dir,'binding.json'))))assert.equal(sha(read(dir,name)),hash,name);
}
const binding=sha(Buffer.from(JSON.stringify(['feedback-diagnostic.v1',digest(here),digest(previous),
  sha(read(here,'feedback-replay.mjs')),sha(read(here,'score-feedback.py'))])));
const protocol=JSON.parse(read(here,'protocol.json'));
const archived=JSON.parse(read(previous,'protocol.json'));
for(const key of ['horizon','train','evaluation','readCost','coldPremium','readsPerPhase'])assert.equal(protocol[key],archived[key]);
const packed=name=>JSON.parse(gunzipSync(read(previous,'inputs/'+name+'.json.gz')));
const out=path.resolve(process.argv[2]??path.join(here,'feedback-runs'));
fs.mkdirSync(out,{recursive:true});
for(const panel of archived.panels){
  const index=packed(panel.provider+'-index');
  const events=Object.keys(packed(panel.provider+'-offers')).map(version=>({version,at:Date.parse(index[version][0])}))
    .sort((a,b)=>a.at-b.at||a.version.localeCompare(b.version));
  for(const arm of ['yield','public']){
    const start=performance.now();
    const run=await replayDeclaredRelease(panel,arm,packed(panel.id),events,protocol,path.join(here,'actor.mjs'));
    fs.writeFileSync(path.join(out,panel.id+'-'+arm+'.json.gz'),gzipSync(JSON.stringify({...run,hostWallMs:performance.now()-start,binding})),{flag:'wx'});
  }
}
