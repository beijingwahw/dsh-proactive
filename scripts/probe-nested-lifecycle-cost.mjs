import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';
import {allocateNestedLifecycleCost} from './lib/nested-lifecycle-cost.mjs';
const [mode,arg]=process.argv.slice(2),root=path.resolve(arg),script=path.resolve('scripts/measure-process-tree.ps1');
const read=f=>JSON.parse(fs.readFileSync(f)),save=(f,x)=>fs.writeFileSync(f,JSON.stringify(x),{flag:'wx'});
const run=(request,report)=>new Promise((resolve,reject)=>{const c=spawn('pwsh',['-NoProfile','-File',script,'-Request',request,'-Report',report],{windowsHide:true,stdio:['ignore','ignore','pipe']});let err='';c.stderr.on('data',x=>err+=x);c.once('error',reject);c.once('close',code=>code===0?resolve():reject(Error(err)));});
if(mode==='--worker')await Promise.all(['a','b'].map(id=>run(path.join(root,id+'.request.json'),path.join(root,id+'.report.json'))));
else{
 assert.equal(mode,'--run');assert.ok(!fs.existsSync(root));fs.mkdirSync(root,{recursive:true});
 for(const id of ['a','b','outer'])save(path.join(root,id+'.request.json'),{version:'process-tree-request.v1',executable:process.execPath,args:id==='outer'?[path.resolve('scripts/probe-nested-lifecycle-cost.mjs'),'--worker',root]:['-e','const c=process.cpuUsage();while(process.cpuUsage(c).user+process.cpuUsage(c).system<200000){};setTimeout(()=>{},750);'],cwd:process.cwd(),budget:{cpuMs:20000,wallMs:20000},pollMs:10});
 await run(path.join(root,'outer.request.json'),path.join(root,'outer.report.json'));
 const receipt=id=>({id,rawRequest:fs.readFileSync(path.join(root,id+'.request.json'),'utf8'),report:read(path.join(root,id+'.report.json'))});
 const result=allocateNestedLifecycleCost({outer:receipt('outer'),children:['a','b'].map(receipt),shares:{a:.5,b:.5}});
 assert.ok(result.parallelOccupancyPremium>0);assert.ok(result.overhead.cpuMs>0&&result.overhead.wallMs>0);assert.ok(result.outer.totalProcesses>=5);
 save(path.join(root,'score.json'),result);console.log(JSON.stringify({passed:true,outer:result.outer,overhead:result.overhead,parallelOccupancyPremium:result.parallelOccupancyPremium}));
}
