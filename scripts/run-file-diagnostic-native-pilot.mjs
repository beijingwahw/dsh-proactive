import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {spawnSync} from 'node:child_process';
import {makeDiagnosticNativePlan} from './lib/file-diagnostic-native-tasks.mjs';import {auditDiagnosticNativePlan} from './lib/file-diagnostic-native-audit.mjs';import {scoreProcessTree} from './lib/process-tree-cost.mjs';
const root=path.resolve(process.argv[2]),protocolFile=process.argv[3],p=JSON.parse(fs.readFileSync(protocolFile));
if(process.platform!=='win32'||!process.versions.node.startsWith('22.')||fs.existsSync(root)||p.id!=='file-diagnostic-native-v1')throw Error('new registered native Node 22 experiment required');
fs.mkdirSync(root,{recursive:true});
const hash=x=>crypto.createHash('sha256').update(x).digest('hex'),walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name).replaceAll('\\','/')]),sources={};
const scripts=['scripts/run-file-diagnostic-native-pilot.mjs','scripts/run-file-diagnostic-native-worker.mjs','scripts/score-file-diagnostic-native-pilot.mjs','scripts/verify-file-diagnostic-native-score.mjs','scripts/lib/ProcessTreeMeter.cs','scripts/measure-process-tree.ps1'];
for(const file of new Set([protocolFile,...walk('src').filter(f=>f.endsWith('.ts')),...walk('scripts/lib').filter(f=>f.endsWith('.mjs')),'package.json','package-lock.json',...scripts])){
 const to=path.join(root,'source-snapshot',file);fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(file,to);sources[file]=hash(fs.readFileSync(file));}
const write=(file,value)=>{const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,JSON.stringify(value,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
const log=value=>{const fd=fs.openSync(path.join(root,'driver-events.jsonl'),'a');try{fs.writeFileSync(fd,JSON.stringify({at:Date.now(),...value})+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
const plan={protocol:p,...makeDiagnosticNativePlan(p),sources,registeredAt:Date.now(),runtime:process.version,classification:p.classification};
const taskLaw=auditDiagnosticNativePlan(plan);write(path.join(root,'registered-plan.json'),plan);write(path.join(root,'task-law-before.json'),taskLaw);fs.mkdirSync(path.join(root,'process-lifetimes'));log({event:'registered',driverPid:process.pid,runs:plan.runs.length});
let observed=0,successful=0,unresolved=false;
for(const id of plan.runOrder){const c=plan.runs.find(c=>c.id===id),stem=path.join(root,'process-lifetimes',c.id),request={version:'process-tree-request.v1',executable:process.execPath,args:['--import','tsx','scripts/run-file-diagnostic-native-worker.mjs',root,c.id],cwd:process.cwd(),budget:p.processBudget,pollMs:10};
 write(stem+'.request.json',request);log({event:'case-started',caseId:c.id,control:c.controlId,blockId:c.blockId});
 const child=spawnSync('pwsh',['-NoProfile','-File',path.resolve('scripts/measure-process-tree.ps1'),'-Request',stem+'.request.json','-Report',stem+'.report.json'],{encoding:'utf8',windowsHide:true,timeout:p.processBudget.wallMs+30000,maxBuffer:1024*1024});let score;
 try{score=scoreProcessTree(JSON.parse(fs.readFileSync(stem+'.report.json')),fs.readFileSync(stem+'.request.json','utf8'));}catch(e){score={identifiable:false,error:e.message};}
 write(stem+'.completion.json',{exit:child.status,error:child.error?.message??null,stdout:child.stdout?.slice(-4000)??null,stderr:child.stderr?.slice(-4000)??null,score});
 log({event:'case-finished',caseId:c.id,control:c.controlId,score});console.log(JSON.stringify({caseId:c.id,control:c.controlId,...score}));
 if(score.identifiable)observed++;if(score.success)successful++;
 if(!score.identifiable){unresolved=true;process.exitCode=1;break;}
}
write(path.join(root,'driver-completion.json'),{planned:plan.runs.length,observed,successful,unresolved});if(successful!==plan.runs.length)process.exitCode=1;
