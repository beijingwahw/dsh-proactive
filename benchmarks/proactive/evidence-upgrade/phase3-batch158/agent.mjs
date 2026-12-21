// Bundled into an isolated Node process. The worker has no file permissions.
import { GuardedInspection } from '../../../../src/runtime/file-inspection-guard.ts';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
assert.ok(process.permission && !process.permission.has('fs.read') && !process.permission.has('fs.write')
  && !process.permission.has('child') && !process.permission.has('worker'));
let active, cpu, start;
console.log('ready');
for await (const line of createInterface({input:process.stdin})) {
  const message=JSON.parse(line);
  let status;
  if(message.type==='start'){
    assert.ok(!active);
    start=performance.now();
    cpu=process.cpuUsage();
    active=new GuardedInspection(message.input,192,message.method==='slack1'?1:0,message.method==='width'?'width':'threshold');
    status=active.status();
  }else{
    assert.ok(active && message.type==='receipt');
    status=active.accept(message.receipt);
  }
  const meter=status.next?null:{...process.cpuUsage(cpu),elapsed:performance.now()-start};
  console.log(JSON.stringify({status,meter}));
  if(!status.next)active=null;
}
assert.ok(!active);
