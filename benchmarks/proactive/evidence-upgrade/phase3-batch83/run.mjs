import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync, gzipSync} from 'node:zlib';
import {build} from 'esbuild';
import {replayDeclaredRelease} from '../../../../scripts/lib/replay-declared-release.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = name => path.resolve(here, name);
const read = name => fs.readFileSync(file(name));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const protocol = JSON.parse(read('protocol.json'));
assert.equal(sha(read('protocol.json')), '8ea28f5333df01ced0233a31b8b6ca7abc7448eeaa7e90f279b524ee964296f6');
const load = name => JSON.parse(gunzipSync(read('inputs/' + name + '.json.gz')));
const required = new Set(['release-catalog']);
for (const p of protocol.panels) {
  for (const name of [p.id,p.consumer+'-index',p.provider+'-index',p.provider+'-offers']) required.add(name);
}
assert.deepEqual(fs.readdirSync(file('inputs')).sort(),[...required].map(name=>name+'.json.gz').sort());
const artifacts = new Map();
function bind(name) {
  if (artifacts.has(name)) return;
  const bytes = read(name);
  artifacts.set(name, sha(bytes));
}
const graph = await build({entryPoints:[file('actor.mjs'),file('run.mjs')],absWorkingDir:here,
  bundle:true,write:false,platform:'node',format:'esm',packages:'external',metafile:true,outdir:'unused'});
for (const source of Object.keys(graph.metafile.inputs)) bind(source.replaceAll('\\','/'));
for (const name of ['protocol.json','run.mjs','actor.mjs','score.py','../phase3-batch80/score.py','../phase3-batch82/score.py',
  '../../../../tsconfig.json','../../../../package.json','../../../../pnpm-lock.yaml','../../../../package-lock.json',
  ...fs.readdirSync(file('inputs')).sort().map(p=>'inputs/'+p)]) bind(name);
const binding = Object.fromEntries([...artifacts].sort(([a],[b])=>a<b?-1:a>b?1:0));
if (process.argv.includes('--bind')) {
  fs.writeFileSync(file('binding.json'), JSON.stringify(binding,null,2)+'\n',{flag:'wx'});
} else {
  assert.deepEqual(binding, JSON.parse(read('binding.json')));
  const fingerprint = sha(read('binding.json'));
  const out = path.resolve(process.argv[2] ?? file('runs'));
  fs.mkdirSync(out,{recursive:true});
  for (const panel of protocol.panels) {
    const data = load(panel.id), index = load(panel.provider+'-index');
    const events = Object.keys(load(panel.provider+'-offers')).map(version=>({version,at:Date.parse(index[version][0])}))
      .sort((a,b)=>a.at-b.at || a.version.localeCompare(b.version));
    for (const arm of protocol.arms) {
      const target = path.join(out,panel.id+'-'+arm+'.json.gz');
      assert.ok(!fs.existsSync(target),'recording already exists');
      const start = performance.now();
      const result = await replayDeclaredRelease(panel,arm,data,events,protocol,file('actor.mjs'));
      const hostWallMs = performance.now()-start;
      fs.writeFileSync(target,gzipSync(JSON.stringify({...result,hostWallMs,binding:fingerprint})),{flag:'wx'});
    }
    console.log(panel.id, protocol.arms.length, 'completed');
  }
}
