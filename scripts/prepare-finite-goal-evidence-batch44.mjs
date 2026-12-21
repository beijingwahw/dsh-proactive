import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
const backup='.verifier-tmp/evidence-upgrade-batch53',out='benchmarks/proactive/evidence-upgrade/phase3-batch44';
if(fs.existsSync(backup)||fs.existsSync(out))throw Error('new batch required');
fs.mkdirSync(backup,{recursive:true});fs.mkdirSync(out,{recursive:true});
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
const files=[...walk('src'),...walk('dist'),'scripts/verify-all.mjs','package.json','docs/evidence-learning-upgrade.md'];
const baseline=files.map(file=>({file,sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')}));
for(const file of ['src/index.ts','dist/index.mjs','dist/index.d.mts','scripts/verify-all.mjs','docs/evidence-learning-upgrade.md']){const target=path.join(backup,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(file,target);}
fs.writeFileSync(path.join(backup,'baseline.json'),JSON.stringify(baseline,null,2),{flag:'wx'});
console.log(JSON.stringify({backup,out,files:files.length}));
