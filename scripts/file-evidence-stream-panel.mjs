// Scorer-only input. Never pass the tapes, seeds, template or row index to a policy.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateEvidencePanel,panel,confirmation} from './file-evidence-investment-panel.mjs';

const root=new URL('../benchmarks/proactive/evidence-upgrade/',import.meta.url);
const directory=new URL('evidence-stream-v1/',root);
const file=new URL('panel.json',directory);
const version='file-evidence-stream.v1',trial='trial-1';
const tapes=rows=>rows.flatMap(({trainA,trainB,evalA,evalB})=>[trainA,trainB,evalA,evalB]);
function generate(){
  const artifact={version,trial,...generateEvidencePanel(version+'/'+trial)};
  const prior=new Set(tapes([...panel(),...confirmation()]));
  for(const tape of tapes(artifact.rows))assert.ok(!prior.has(tape),'repeated sequence across panels');
  return artifact;
}

export function streamPanel(){return generate().rows;}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const artifact=generate();
  const seeds=[artifact.seeds];
  for(const [name,expected] of [['panel',panel()],['confirmation',confirmation()]]){
    const archived=JSON.parse(readFileSync(new URL('evidence-investment-v1/'+name+'.json',root),'utf8'));
    assert.ok(JSON.stringify(archived.rows)===JSON.stringify(expected),'prior panel changed');
    seeds.push(archived.seeds);
  }
  const all=seeds.flatMap(s=>Object.values(s).flatMap(pair=>Object.values(pair)));
  assert.equal(new Set(all).size,24);
  const expected=Buffer.from(JSON.stringify(artifact,null,2)+'\n');
  if(process.argv[2]==='--freeze'){
    mkdirSync(directory,{recursive:true});
    writeFileSync(file,expected,{flag:'wx'});
  }
  const bytes=readFileSync(file);
  assert.ok(expected.equals(bytes),'frozen stream panel changed');
  const sha256=createHash('sha256').update(bytes).digest('hex');
  console.log(JSON.stringify({status:'PASS',version,trial,templates:artifact.templates.length,rows:artifact.rows.length,
    train:32,eval:36,previousPanels:2,sharedSequences:0,sha256}));
}
