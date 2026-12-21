// Bundled into an isolated Node process. The worker has no file permissions.
import { InspectionStopping } from '../../../../src/runtime/file-inspection-stopping.ts';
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
    active=new InspectionStopping(message.input,message.method,192);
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
