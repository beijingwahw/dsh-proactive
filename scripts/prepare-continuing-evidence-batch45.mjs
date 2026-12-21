import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
const backup='.verifier-tmp/evidence-upgrade-batch54',out='benchmarks/proactive/evidence-upgrade/phase3-batch45';
if(fs.existsSync(backup)||fs.existsSync(out))throw Error('new batch required');
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
const files=[...walk('src'),...walk('dist'),'scripts/verify-all.mjs','package.json','docs/evidence-learning-upgrade.md'];
fs.mkdirSync(backup,{recursive:true});fs.mkdirSync(out,{recursive:true});
for(const file of ['src/runtime/file-finite-goal-evidence.ts','src/index.ts','scripts/verify-all.mjs','dist/index.mjs','dist/index.d.mts','docs/evidence-learning-upgrade.md']){const dst=path.join(backup,file);fs.mkdirSync(path.dirname(dst),{recursive:true});fs.copyFileSync(file,dst);}
fs.writeFileSync(path.join(backup,'baseline.json'),JSON.stringify(files.map(file=>({file,sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')})),null,2),{flag:'wx'});
console.log(JSON.stringify({files:files.length,backup,out}));
