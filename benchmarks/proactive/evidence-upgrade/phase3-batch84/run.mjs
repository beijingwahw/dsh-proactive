import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {gunzipSync,gzipSync} from 'node:zlib';
import {replayDeclaredRelease} from '../../../../scripts/lib/replay-declared-release.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const read=(name)=>fs.readFileSync(path.resolve(here,name));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const protocol=JSON.parse(read('protocol.json'));
const actor=path.resolve(here,'../phase3-batch83/actor.mjs');
const files=['protocol.json','run.mjs','score-prices.py'];
for(const batch of protocol.sourceBatches){
  const base='../phase3-batch'+batch+'/';
  files.push(base+'binding.json');
  for(const [file,digest] of Object.entries(JSON.parse(read(base+'binding.json'))))assert.equal(hash(read(base+file)),digest,file);
}
const binding=Object.fromEntries(files.map(file=>[file,hash(read(file))]));
if(process.argv.includes('--bind')){
  fs.writeFileSync(path.join(here,'binding.json'),JSON.stringify(binding,null,2)+'\n',{flag:'wx'});
}else{
  assert.deepEqual(binding,JSON.parse(read('binding.json')));
  const fingerprint=hash(read('binding.json')), out=path.resolve(process.argv[2]??path.join(here,'runs'));
  fs.mkdirSync(out,{recursive:true});
  for(const batch of protocol.sourceBatches){
    const base='../phase3-batch'+batch+'/';
    const source=JSON.parse(read(base+'protocol.json'));
    for(const key of ['train','evaluation','readCost'])assert.equal(source[key],protocol[key]);
    const unpack=name=>JSON.parse(gunzipSync(read(base+'inputs/'+name+'.json.gz')));
    for(const panel of source.panels){
      const index=unpack(panel.provider+'-index'),data=unpack(panel.id);
      const events=Object.keys(unpack(panel.provider+'-offers')).map(version=>({version,at:Date.parse(index[version][0])})).sort((a,b)=>a.at-b.at||a.version.localeCompare(b.version));
      for(const price of protocol.coldPremiums){
        for(const arm of protocol.arms){
          const target=path.join(out,[batch,panel.id,price,arm].join('-')+'.json.gz');
          assert.ok(!fs.existsSync(target),'existing execution '+target);
          const start=performance.now();
          const result=await replayDeclaredRelease(panel,arm,data,events,{...source,coldPremium:price},actor);
          fs.writeFileSync(target,gzipSync(JSON.stringify({...result,hostWallMs:performance.now()-start,price,batch,binding:fingerprint})),{flag:'wx'});
        }
      }
      console.log(batch,panel.id,'complete');
    }
  }
}
