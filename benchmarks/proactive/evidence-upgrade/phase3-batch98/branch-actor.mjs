import {createInterface} from 'node:readline';
import {selectTransportReview} from '../../../../src/runtime/transported-release-review.ts';
import {declarationStatus} from '../../../../src/runtime/release-triage.ts';

let history, pending;
const seen=new Set();
function fields(value, keys) {
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==keys.length ||
      keys.some(k=>!Object.hasOwn(value,k))) throw Error('unexpected branch input fields');
}
const price=.25;
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  const msg=JSON.parse(line);
  let reply;
  switch(msg.type) {
    case 'start':
      fields(msg,['type','visible']);
      if(pending) throw Error('unsettled purchase');
      seen.clear();
      for(const row of msg.visible) {
        fields(row,['receipt','consumer','upstream','range']);
        if (seen.has(row.receipt)) throw Error('duplicate prior receipt');
        seen.add(row.receipt);
      }
      history=msg.visible.map(row=>({...row,hit:Number(declarationStatus(row.range,row.upstream)==='excluded'),evaluation:true}));
      reply={ready:true};
      break;
    case 'choose': {
      if(!history || pending) throw Error('invalid decision order');
      fields(msg,['type','window']);
      fields(msg.window,['id','version','candidates']);
      const {id,version,candidates}=msg.window;
      for(const candidate of candidates) fields(candidate,['name','version']);
      if(seen.has(id)) throw Error('duplicate branch decision id');
      seen.add(id);
      const plan=selectTransportReview({version,candidates,evaluation:true},history,{arm:'range',price});
      const names=[...candidates.map(c=>c.name),'@skip'];
      reply={id,version,candidates:names,chosen:plan.chosen,predictions:plan.predictions,budget:price,
        behaviorProbabilities:Object.fromEntries(names.map(n=>[n,Number(n===plan.chosen)]))};
      if(plan.chosen!=='@skip') pending={id,consumer:plan.chosen,upstream:version};
      break;
    }
    case 'settle': {
      fields(msg,['type','id','consumer','range']);
      if(!pending || msg.id!==pending.id || msg.consumer!==pending.consumer) throw Error('grant does not match original choice');
      const hit=Number(declarationStatus(msg.range,pending.upstream)==='excluded');
      history.push({receipt:pending.id,consumer:pending.consumer,upstream:pending.upstream,range:msg.range,hit,evaluation:true});
      pending=null;
      reply={accepted:true};
      break;
    }
    default: throw Error('unknown branch request');
  }
  process.stdout.write(JSON.stringify(reply)+'\n');
}
if(pending) throw Error('unsettled purchase at end');
