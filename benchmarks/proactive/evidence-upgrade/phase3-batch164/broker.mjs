import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { RescueAudit } from '../../../../src/runtime/file-inspection-audit.ts';
import assert from 'node:assert/strict';
const code=buildSync({entryPoints:[fileURLToPath(new URL('agent.mjs',import.meta.url))],
  platform:'node',bundle:true,format:'esm',write:false,minify:true}).outputFiles[0].text;
export async function collect(spec,read,coin){
  const child=spawn(process.execPath,['--permission','--input-type=module','-e',code],
    {windowsHide:true,env:{SystemRoot:process.env.SystemRoot},stdio:['pipe','pipe','inherit']});
  const exit=once(child,'exit');
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const receive=async()=>JSON.parse((await lines.next()).value);
  const ask=x=>child.stdin.write(JSON.stringify(x)+'\n');
  const control=new RescueAudit(spec.items,spec.method,spec.budget);
  const steps=[];
  try{
    assert.equal((await lines.next()).value,'ready');
    ask({spec});
    for(;;){
      const before=await receive();
      assert.deepEqual(before,control.status());
      if(!before.next){
        ask({coin});
        child.stdin.end();
        const {decision,meter}=await receive();
        assert.deepEqual(decision,control.decide(coin));
        assert.equal((await exit)[0],0);
        return {proof:{steps,stop:before,decision},meter};
      }
      const answer=read(before.next);
      control.accept(answer);
      steps.push({before,answer});
      ask({answer});
    }
  }finally{
    if(!child.stdin.writableEnded)child.stdin.end();
    if(child.exitCode===null)child.kill();
  }
}
