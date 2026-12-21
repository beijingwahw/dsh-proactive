import {GuardedInspection} from '../../../../src/runtime/file-inspection-guard.ts';
import {InspectionStopping} from '../../../../src/runtime/file-inspection-stopping.ts';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
assert.ok(process.permission&&!['fs.read','fs.write','child','worker'].some(k=>process.permission.has(k)));
console.log('ready');
let engine,start,cpu;
for await(const line of createInterface({input:process.stdin})){
  const msg=JSON.parse(line);
  if(msg.type==='start'){
    assert.ok(!engine);
    start=performance.now();
    cpu=process.cpuUsage();
    const mode=msg.method;
    engine=mode.startsWith('guard')?new GuardedInspection(msg.input,192,Number(mode.slice(5))):
      new InspectionStopping(msg.input,mode,192);
  }else{
    assert.equal(msg.type,'receipt');
    engine.accept(msg.receipt);
  }
  const status=engine.status();
  console.log(JSON.stringify({status,meter:status.next?null:{...process.cpuUsage(cpu),elapsed:performance.now()-start}}));
  if(!status.next)engine=null;
}
assert.ok(!engine);
