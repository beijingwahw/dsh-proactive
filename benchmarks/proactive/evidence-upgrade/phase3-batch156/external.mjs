import {readFileSync,writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import assert from 'node:assert/strict';
import {InspectionArchive} from '../../../../src/runtime/file-inspection-archive.ts';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,dirname,join} from 'node:path';
import {reader} from './broker.mjs';

const here=name=>new URL(name,import.meta.url);
const read=name=>JSON.parse(readFileSync(here(name+'.json')));
const fast=process.argv.includes('--threshold');
const hybrid=fast||process.argv.includes('--hybrid');
const joint=process.argv.includes('--joint')||hybrid;
const args=process.argv.slice(2).filter(a=>!['--joint','--hybrid','--threshold'].includes(a));
const methods=fast?['arrival','width','threshold','forecast','exhaustive']:
  joint&&!hybrid?['arrival','width','symmetric','pooled','exhaustive']:read('protocol').review.methods;
const output=fast?'threshold':hybrid?'hybrid':joint?'combined':'acquisitions';
const job=joint?read('jobs')[0]:read('query'),inventory=read('inventory');
const vault=joint?read('vault'):{};
if(joint){
  job.name='joint';
  const terms=new Set(job.input.terms.map(t=>t.revision));
  const byRevision=new Map(Object.entries(inventory.entries).map(([op,x])=>[x.revision,op]));
  for(const revision of terms){
    const operation=byRevision.get(revision);
    if(operation)job.input.available.push({operation,revision});
  }
}
const jobs=[job];
const code=buildSync({entryPoints:[fileURLToPath(here('agent.mjs'))],bundle:true,platform:'node',format:'esm',write:false,
  minify:true}).outputFiles[0].text;
const trials=[];
const warm=args[0]==='--smoke';
const record=args[0]==='--record';
assert.ok(warm||record||args.length===0);
const baseline=record?null:read(output);
async function review(job,method,rep) {
  // New child for every comparison, so a previous run cannot prime its memory.
  const child=spawn(process.execPath,['--permission','--input-type=module','-e',code],
    {stdio:['pipe','pipe','inherit'],windowsHide:true,env:{SystemRoot:process.env.SystemRoot}});
  const done=once(child,'exit');
  const stream=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=x=>child.stdin.write(JSON.stringify(x)+'\n');
  const transcript=[],opened=[];
  const temp=mkdtempSync(join(tmpdir(),'archive-review-'));
  const dbpath=join(temp,'state.sqlite');
  let db=new DatabaseSync(dbpath);
  try{
    // Exclude process startup. Measure from authorization to the final answer,
    // including IPC, scheduling, file opens, parsing, planning and verification.
    assert.equal((await stream.next()).value,'ready');
    const start=performance.now(),cpu=process.cpuUsage();
    const archive=new InspectionArchive(db,inventory,192,operation=>{
      const raw=readFileSync(here('archive/'+operation+'.json'));
      opened.push({operation,bytes:raw.length});
      return raw;
    });
    const saved=joint?reader(job.input,vault,operation=>{
      const raw=readFileSync(here('detached/'+operation+'.json'));
      opened.push({operation,bytes:raw.length});
      return raw;
    }):null;
    send({type:'start',input:job.input,method});
    let meter,host;
    while(true){
      const reply=JSON.parse((await stream.next()).value);
      const status=reply.status;
      assert.equal(status.used,opened.length);
      transcript.push(status);
      if(!status.next){
        host={...process.cpuUsage(cpu),wall:performance.now()-start};
        meter=reply.meter;
        break;
      }
      const q=status.next;
      send({type:'receipt',receipt:saved&&Object.hasOwn(vault,q.operation)?saved(q):archive.read(q)});
    }
    child.stdin.end();
    assert.equal((await stream.next()).done,true);
    assert.equal((await done)[0],0);
    const trace={job:job.name,method,rep,transcript,opened};
    if(baseline)assert.deepEqual(trace,baseline[trials.length].trace);
    const operations=archive.snapshot();
    db.close();
    db=new DatabaseSync(dbpath);
    const recovered=new InspectionArchive(db,inventory,192,()=>{throw Error('repeated read')});
    assert.deepEqual(recovered.snapshot(),operations);
    for(const status of transcript)if(status.next&&!Object.hasOwn(vault,status.next.operation))
      assert.deepEqual(recovered.read(status.next),archiveResult(operations,status.next));
    const result={trace,host,meter,operations};
    trials.push(result);
    console.log(rep,method,opened.length,operations.records.length,transcript.at(-1).reason,host.wall.toFixed(2));
  }finally{
    if(child.exitCode===null)child.kill();
    if(db.isOpen)db.close();
    assert.equal(dirname(resolve(temp)),resolve(tmpdir()));
    rmSync(temp,{recursive:true,force:true});
  }
}
function archiveResult(ops,next){
  const r=ops.records.find(x=>x.id===next.operation);
  assert.equal(r.attempts.length,1);
  assert.equal(r.state,'tool-completed');
  return {...next,qualifies:r.attempts[0].receiptId==='true'};
}
for(const job of warm?jobs.slice(0,1):jobs){
  for(let rep=0;rep<(warm?1:5);rep++)
    for(let i=0;i<methods.length;i++)await review(job,methods[(i+rep)%methods.length],rep);
  if(job.name==='full'||job.name.startsWith('panel')||trials.length%250===0)console.log(job.name,trials.length);
}
if(record)writeFileSync(here(output+'.json'),JSON.stringify(trials),{flag:'wx'});
if(baseline)assert.equal(warm?methods.length:baseline.length,trials.length);
console.log('Replayed',trials.length,'isolated trials.');
