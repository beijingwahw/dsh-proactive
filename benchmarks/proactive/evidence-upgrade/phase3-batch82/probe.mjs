import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync,gzipSync} from 'node:zlib';
import {replayDeclaredRelease} from '../../../../scripts/lib/replay-declared-release.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const read=file=>fs.readFileSync(path.resolve(here,file));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const packed=file=>JSON.parse(gunzipSync(read(file+'.json.gz')));
const protocol=JSON.parse(read('protocol.json'));
const files=['binding.json','probe.mjs','probe-actor.mjs','score-probes.py',
  ...protocol.panels.map(p=>'runs/'+p.id+'-world.json.gz')];
const manifest=Object.fromEntries(files.map(f=>[f,sha(read(f))]));
const reg='probe-binding.json';
if(process.argv.includes('--bind')){
  fs.writeFileSync(path.join(here,reg),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
}else{
  assert.deepEqual(manifest,JSON.parse(read(reg)));
  for(const [f,digest] of Object.entries(JSON.parse(read('binding.json')))) assert.equal(sha(read(f)),digest,f);
  const out=path.resolve(process.argv[2]??path.join(here,'probes'));
  fs.mkdirSync(out,{recursive:true});
  for(const panel of protocol.panels){
    const base=packed('runs/'+panel.id+'-world');
    const panelData=packed('inputs/'+panel.id), index=packed('inputs/'+panel.provider+'-index');
    const events=Object.keys(packed('inputs/'+panel.provider+'-offers')).map(version=>({version,at:Date.parse(index[version][0])}))
      .sort((a,b)=>a.at-b.at||a.version.localeCompare(b.version));
    let pairs=0;
    for(let i=protocol.train;i<base.records.length;i++){
      const root=base.records[i].advance.decision;
      if(root.candidates.length!==2)continue;
      assert.deepEqual(root.candidates,['read','wait']);
      for(const choice of root.candidates){
        const arm='probe-'+i+'-'+choice;
        const target=path.join(out,panel.id+'-'+arm+'.json.gz');
        assert.ok(!fs.existsSync(target),'existing recording');
        const start=performance.now();
        const result=await replayDeclaredRelease(panel,arm,panelData,events,protocol,path.join(here,'probe-actor.mjs'));
        fs.writeFileSync(target,gzipSync(JSON.stringify({...result,hostWallMs:performance.now()-start,
          binding:sha(read(reg)),root:root.id})),{flag:'wx'});
      }
      pairs++;
    }
    console.log(panel.id,pairs,'paired interventions');
  }
}
