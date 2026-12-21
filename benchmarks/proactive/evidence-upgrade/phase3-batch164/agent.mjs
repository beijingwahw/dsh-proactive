import { RescueAudit } from '../../../../src/runtime/file-inspection-audit.ts';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
assert.ok(process.permission && !process.permission.has('fs.read') && !process.permission.has('fs.write')
  && !process.permission.has('child') && !process.permission.has('worker'));
let review,cpu;
console.log('ready');
for await(const line of createInterface({input:process.stdin})){
  const message=JSON.parse(line);
  if(!review){
    cpu=process.cpuUsage();
    const {method,items,budget}=message.spec;
    review=new RescueAudit(items,method,budget);
  }else if(message.answer)review.accept(message.answer);
  else{
    assert.equal(review.status().next,null);
    const decision=review.decide(message.coin);
    console.log(JSON.stringify({decision,meter:process.cpuUsage(cpu)}));
    break;
  }
  console.log(JSON.stringify(review.status()));
}
