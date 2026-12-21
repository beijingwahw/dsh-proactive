import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';
import {build} from 'esbuild';
import {replayDeclaredRelease} from '../../../../scripts/lib/replay-declared-release.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = p=>path.resolve(here,p);
const read = p=>fs.readFileSync(file(p));
const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
const protocol = JSON.parse(read('protocol.json'));
assert.equal(sha(read('protocol.json')),'163273dcba15638a06677b636a2af01b469edbb06b294d1dc2b76db66446eabc');
const graph = await build({entryPoints:[file('run.mjs'),file('actor.mjs')],absWorkingDir:here,
  bundle:true,write:false,platform:'node',format:'esm',packages:'external',metafile:true,outdir:'unused'});
const included = new Set(['protocol.json','source.json','source.py','score.py','collect.py','mechanism.mjs',
  '../phase3-batch80/score.py','../phase3-batch82/score.py','../phase3-batch83/score.py','../phase3-batch83/binding.json',
  '../phase3-batch80/collect.py','../phase3-batch82/audit-sources.py','../phase3-batch80/audit-archives.py',
  '../../../../scripts/collect-native-release-weeks.py','../../../../package-lock.json','../../../../pnpm-lock.yaml',
  '../../../../tsconfig.json','../../../../package.json',...Object.keys(graph.metafile.inputs).map(p=>p.replaceAll('\\','/'))]);
const source = JSON.parse(read('source.json'));
for (const archive of source.archives) included.add('../phase3-batch83/runs/'+archive.panel+'-reactive.json.gz');
for (const dir of ['inputs','registries']) for (const name of fs.readdirSync(file(dir))) included.add(dir+'/'+name);
const binding = Object.fromEntries([...included].sort().map(p=>[p,sha(read(p))]));
if (process.argv.includes('--bind')) {
  fs.writeFileSync(file('binding.json'),JSON.stringify(binding,null,2)+'\n',{flag:'wx'});
} else {
  assert.deepEqual(binding,JSON.parse(read('binding.json')));
  const fingerprint = sha(read('binding.json')), out = file(process.argv[2] ?? 'runs');
  fs.mkdirSync(out,{recursive:true});
  const unpack = p=>JSON.parse(gunzipSync(read('inputs/'+p+'.json.gz')));
  for (const panel of protocol.panels) {
    const data = unpack(panel.id),index = unpack(panel.provider+'-index');
    const events = Object.keys(unpack(panel.provider+'-offers')).map(version=>({version,at:Date.parse(index[version][0])}))
      .sort((a,b)=>a.at-b.at || a.version.localeCompare(b.version));
    for (const price of protocol.coldPremiums) {
      for (const arm of protocol.arms) {
        const dest = path.join(out,[panel.id,price,arm].join('-')+'.json.gz');
        assert.ok(!fs.existsSync(dest),'existing execution '+dest);
        const start = performance.now();
        const result = await replayDeclaredRelease(panel,arm,data,events,{...protocol,coldPremium:price},file('actor.mjs'));
        const hostWallMs = performance.now()-start;
        fs.writeFileSync(dest,gzipSync(JSON.stringify({...result,hostWallMs,price,binding:fingerprint})),{flag:'wx'});
      }
    }
    console.log(panel.id,'complete');
  }
}
