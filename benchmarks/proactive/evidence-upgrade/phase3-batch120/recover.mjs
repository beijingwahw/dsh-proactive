// Restore the independent holdout checkpoints with the final bundle.
import { FileChangeDomain } from '../../../../dist/index.mjs';
import { gunzipSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import assert from 'node:assert/strict';

let checkpoints=0, windows=0;

for (const folder of ['training','traces','mirror']) {
  const base=new URL('./'+folder+'/',import.meta.url);
  for(const name of readdirSync(base)){
    assert.match(name,/^[a-f0-9]{16}-[a-z-]+\.json\.gz$/);
    const {state,artifacts}=JSON.parse(gunzipSync(readFileSync(new URL(name,base))));
    assert.deepEqual(state.config.scopes,['s0','s1']);
    const root=mkdtempSync(join(tmpdir(),'b120-restore-'));
    try {
      mkdirSync(join(root,'input'));mkdirSync(join(root,'artifacts'));
      for (const scope of state.config.scopes) {
        const raw=state.records.at(-1).observation.files[scope];
        writeFileSync(join(root,'input',scope+'.txt'),Buffer.from(raw,'base64'));
      }
      for (const [filename,raw] of Object.entries(artifacts)){
        assert.match(filename,/^op1\.[a-f0-9]{64}\.json$/);
        writeFileSync(join(root,'artifacts',filename),raw,{flag:'wx'});
      }
      writeFileSync(join(root,'state.json'),JSON.stringify(state));
      const domain=new FileChangeDomain({...state.config,root,now:()=>state.records.at(-1).task.deadlineAt,
        ...(state.config.informationEntropy?{informationEntropy:{...state.config.informationEntropy,
          draw:()=>{throw Error('recovery cannot resample a purchase');}}}:{}),
        actionEntropy:{...state.config.actionEntropy,draw:()=>{throw Error('recovery cannot draw again');}}});
      assert.deepEqual(domain.snapshot(),state);
      assert.equal(readdirSync(join(root,'artifacts')).length,Object.keys(artifacts).length);
      checkpoints++;windows+=state.records.length;
    }finally{
      assert.equal(dirname(resolve(root)),resolve(tmpdir()));
      rmSync(root,{recursive:true,force:true});
    }
  }
}
assert.equal(checkpoints,510);
assert.equal(windows,12240);
console.log(JSON.stringify({node:process.version,checkpoints,windows,redraws:0}));
