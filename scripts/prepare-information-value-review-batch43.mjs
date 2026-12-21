import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const backup='.verifier-tmp/evidence-upgrade-batch52';
const output='benchmarks/proactive/evidence-upgrade/phase3-batch43';
if(fs.existsSync(backup)||fs.existsSync(output))throw Error('review already started; do not overwrite evidence');
fs.mkdirSync(backup,{recursive:true});fs.mkdirSync(output,{recursive:true});
const walk=p=>fs.readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(p,e.name)):[path.join(p,e.name)]);
const production=[...walk('src'),...walk('dist'),'scripts/verify-all.mjs','package.json'];
const docs=['docs/evidence-learning-upgrade.md','docs/proactive-research-decision-2026-12-06.md'];
for(const file of docs){const target=path.join(backup,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(file,target);}
const digest=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.writeFileSync(path.join(backup,'baseline.json'),JSON.stringify({production:production.map(file=>({file,sha256:digest(file)})),documents:docs.map(file=>({file,sha256:digest(file)}))},null,2),{flag:'wx'});
console.log(JSON.stringify({productionFiles:production.length,backup,output}));
