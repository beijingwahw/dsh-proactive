// Build the finite transition table once from the real execution paths.
// Reuse representatives of identical sufficient states only in this synthetic test.
import {writeFileSync,readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {cells,instance,scopes} from './instance.mjs';
import {planPairRead} from '../../../../src/runtime/file-pair-transfer.ts';

const bytes=readFileSync(new URL('./protocol.json',import.meta.url));
const hash=createHash('sha256').update(bytes).digest('hex');
assert.equal(hash,'a4cf939e8d3024fb5742eb7535a35077d367e9c06f209ff25977913999b6e901');
const spec=JSON.parse(bytes);
const tenantId='mechanism';
const cfg={tenantId,contract:'fixed-equal-or-opposite.v1',firstAt:10000,scopes};
const rows=[];
const timed=process.argv[3]==='--meter';
const start=performance.now(),cpu=process.cpuUsage();
const order=timed?[false,true].flatMap(eq=>(eq?[...spec.arms].reverse():spec.arms).map(arm=>[arm,eq])):
    spec.arms.flatMap(arm=>[[arm,false],[arm,true]]);
for(const [arm,equal] of order){
  let reachable=new Map([['unknown',[]]]);
  for(let i=0;i<3;i++){
    const next=new Map();
    for(const [state,indices] of reachable){
      const stamp=10000+3000*i;
      const enable=arm==='never'?false:arm==='always'||arm==='reset'?true:
          arm==='inverted'?state!=='opposite':state!=='equal';
      for(let j=0;j<2;j++)for(const [cell,[draw]] of cells.entries()){
        const values=[500+1000*j,500+1000*(equal?j:1-j)];
        const id=randomUUID();
        // The replay of an abstract state has a new series identifier. For
        // transitions that need history, construct a fresh, properly linked
        // sequence of actual instances, using exactly the saved tape.
        const path=[...indices.map(k=>rows[k].stimulus),{values,draw,enable}];
        const domains=[];
        const receipts=[];
        const config={...cfg,series:id};
        for(const [n,x] of path.entries()){
          const b=timed?process.cpuUsage():null,t=timed?performance.now():0;
          let decision=null;
          if(arm==='memory'||arm==='inverted'){
            decision=planPairRead(config,domains,10000+n*3000);
            const choose=arm==='memory'?decision.enable:decision.relation!=='opposite';
            assert.equal(x.enable,choose);
            x.enable=choose;
          }
          const frozen=JSON.stringify({arm,enable:x.enable,decision});
          const {row,result:domain}=await instance(tenantId,id,n,x.enable,x.draw,x.values,d=>d);
          const delta=timed?process.cpuUsage(b):null;
          const clock=delta?{cpuMs:(delta.user+delta.system)/1000,wallMs:performance.now()-t}:undefined;
          const snapshot=domain.snapshot();
          domains.push(domain);
          receipts.push({clock,frozen,row,ops:snapshot.operations.records,config:snapshot.config});
        }
        const decision=JSON.parse(receipts.at(-1).frozen);
        if(decision.decision)assert.equal(state,decision.decision.relation);
        const post=i===2||!['memory','inverted'].includes(arm)?null:planPairRead(config,domains,stamp+3000);
        const k=rows.length;
        rows.push({arm,equal,i,state,j,cell,series:id,stimulus:path.at(-1),receipts,post});
        if(i<2&&!next.has(post?.relation??'unknown'))next.set(post?.relation??'unknown',[...indices,k]);
      }
    }
    reachable=next;
  }
}
const meters={cpu:process.cpuUsage(cpu),wallMs:performance.now()-start};
const result={...(timed?{meteredReplay:true}:{}),synthetic:true,node:process.version,hash,meters,rows};
writeFileSync(process.argv[2],gzipSync(JSON.stringify(result)),{flag:'wx'});
console.log(JSON.stringify({rows:rows.length,windows:rows.reduce((n,r)=>n+r.receipts.length,0),meters}));
