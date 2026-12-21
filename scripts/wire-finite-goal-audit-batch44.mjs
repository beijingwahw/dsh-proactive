import fs from 'node:fs';import path from 'node:path';
const target='src/runtime/finite-evidence-audit',backup='.verifier-tmp/evidence-upgrade-batch53/scripts/lib';
if(fs.existsSync(target))throw Error('audit extraction already performed');fs.mkdirSync(target,{recursive:true});fs.mkdirSync(backup,{recursive:true});
for(const name of ['file-action-audit.mjs','file-finite-reference.mjs','file-finite-control-audit.mjs','process-tree-cost.mjs']){
 const file=path.join('scripts/lib',name);fs.copyFileSync(file,path.join(backup,name));fs.copyFileSync(file,path.join(target,name));
 fs.writeFileSync(file,`// Shared independent verifier; imports no production model, planner or learner.\nexport * from '../../src/runtime/finite-evidence-audit/${name}';\n`);
}
