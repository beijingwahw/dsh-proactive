import {readFileSync,writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import assert from 'node:assert/strict';
import {reader} from '../phase3-batch156/broker.mjs';

const here=name=>new URL(name,import.meta.url);
const read=name=>JSON.parse(readFileSync(here(name+'.json')));
const methods=['width','slack0','slack1'];
const jobs=read('jobs'),manifest=read('vault');
const code=buildSync({entryPoints:[fileURLToPath(here('agent.mjs'))],bundle:true,platform:'node',format:'esm',write:false,
  minify:true}).outputFiles[0].text;
const trials=[];
const warm=process.argv[2]==='--smoke';
const record=process.argv[2]==='--record';
assert.ok(warm||record||process.argv.length===2);
const baseline=record?null:read('measurements');
async function review(job,method,rep) {
  // New child for every comparison, so a previous run cannot prime its memory.
  const child=spawn(process.execPath,['--permission','--input-type=module','-e',code],
    {stdio:['pipe','pipe','inherit'],windowsHide:true,env:{SystemRoot:process.env.SystemRoot}});
  const done=once(child,'exit');
  const stream=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=x=>child.stdin.write(JSON.stringify(x)+'\n');
  const transcript=[],opened=[];
  try{
    const ask=reader(job.input,manifest,operation=>{
      const raw=readFileSync(here('detached/'+operation+'.json'));
      opened.push({operation,bytes:raw.length});
      return raw;
    });
    // Exclude process startup. Measure from authorization to the final answer,
    // including IPC, scheduling, file opens, parsing, planning and verification.
    assert.equal((await stream.next()).value,'ready');
    const start=performance.now(),cpu=process.cpuUsage();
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
      send({type:'receipt',receipt:ask(status.next)});
    }
    child.stdin.end();
    assert.equal((await stream.next()).done,true);
    assert.equal((await done)[0],0);
    const trace={job:job.name,method,rep,transcript,opened};
    if(baseline)assert.deepEqual(trace,baseline[trials.length].trace);
    const result={trace,host,meter};
    trials.push(result);
    if(job.name==='full')console.log(rep,method,opened.length,transcript.at(-1).reason,host.wall.toFixed(2));
  }finally{
    if(child.exitCode===null)child.kill();
  }
}
for(const job of warm?jobs.slice(0,1):jobs){
  for(let rep=0;rep<(warm?1:5);rep++)
    for(let i=0;i<methods.length;i++)await review(job,methods[(i+rep)%methods.length],rep);
  if(job.name==='full'||job.name.startsWith('panel')||trials.length%250===0)console.log(job.name,trials.length);
}
if(record)writeFileSync(here('measurements.json'),JSON.stringify(trials),{flag:'wx'});
if(baseline)assert.equal(warm?methods.length:baseline.length,trials.length);
console.log('Replayed',trials.length,'isolated trials.');
