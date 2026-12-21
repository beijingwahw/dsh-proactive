import {createInterface} from 'node:readline';
import {declarationStatus} from '../../../../src/runtime/release-triage.ts';
import {selectTransportReview} from '../../../../src/runtime/transported-release-review.ts';
import {allocateReview} from '../../../../src/runtime/release-review-allocation.ts';

const budget={periodWeeks:8,maxReads:2,allocation:'evidence'};
let facts, past, pending, intervention;
function fields(value,keys) {
  if (!value || Object.keys(value).length!==keys.length || keys.some(k=>!Object.hasOwn(value,k))) throw Error('unexpected evidence fields');
}
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  const msg=JSON.parse(line); let reply;
  switch(msg.type) {
    case 'start':
      fields(msg,['type','mode','past','facts']);
      if (pending || !['visible','masked','wait'].includes(msg.mode)) throw Error('invalid branch boundary');
      for(const row of msg.past) fields(row,['at','id','version','chosen','predictions']);
      for(const f of msg.facts) {
        fields(f,['consumer','receipt','upstream','range']);
        if (!msg.past.some(r=>r.id===f.receipt && r.chosen===f.consumer)) throw Error('unpaid seed');
      }
      facts=msg.facts.map(f=>({...f,hit:Number(declarationStatus(f.range,f.upstream)==='excluded'),evaluation:true}));
      past=msg.past; intervention=msg.mode; reply={ready:true}; break;
    case 'choose': {
      fields(msg,['type','at','id','version','candidates']);
      if(!past || pending || (past.length && past.at(-1).at>=msg.at)) throw Error('out of order');
      for(const c of msg.candidates) fields(c,['name','version']);
      const plan=selectTransportReview({version:msg.version,candidates:msg.candidates,evaluation:true},facts,{arm:'range',price:.25});
      const result=allocateReview(budget,msg.at,past[0]?.at??msg.at,msg.version,.25,plan,facts,past);
      const chosen=intervention==='wait'?'@skip':result.chosen;
      const record={at:msg.at,id:msg.id,version:msg.version,chosen,predictions:plan.predictions};
      past.push(record);
      reply={proposed:result.chosen,chosen,predictions:plan.predictions,available:result.allocation.available};
      if(chosen!=='@skip' && intervention!=='masked') pending=record;
      intervention=undefined;
      break;
    }
    case 'settle': {
      fields(msg,['type','receipt','name','range']);
      if(!pending || pending.id!==msg.receipt || pending.chosen!==msg.name) throw Error('unbound grant');
      const status=declarationStatus(msg.range,pending.version);
      if(status!=='unsupported') facts.push({receipt:pending.id,consumer:msg.name,upstream:pending.version,range:msg.range,
        hit:Number(status==='excluded'),evaluation:true});
      pending=undefined;reply={status};break;
    }
    default: throw Error('unknown branch request');
  }
  process.stdout.write(JSON.stringify(reply)+'\n');
}
if(pending) throw Error('missing purchased evidence');
