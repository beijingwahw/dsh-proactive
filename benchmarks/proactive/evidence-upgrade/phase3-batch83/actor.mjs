import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdirSync,readFileSync} from 'node:fs';
import {startDeclaredReview} from '../../../../scripts/lib/declared-release-worker.mjs';
import {WorldReadPolicy} from '../../../../src/runtime/world-read-policy.ts';
import {isYieldArm,planRevisionYield} from '../../../../src/runtime/revision-yield.ts';

const refKey=ref=>JSON.stringify([ref.name,ref.version,ref.integrity,ref.digest]);
const rangeShape=/^[~^]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function withinRange(version,range){
  const prefix=/^[~^]/.test(range)?range[0]:'';
  const lower=range.slice(prefix.length).split('.').map(BigInt), candidate=version.split('.').map(BigInt);
  const compare=(a,b)=>{for(let k=0;k<3;k++){if(a[k]<b[k])return -1;if(a[k]>b[k])return 1;}return 0;};
  if(!prefix)return compare(candidate,lower)===0;
  const pivot=prefix==='~'?1:lower[0]>0n?0:lower[1]>0n?1:2;
  const upper=lower.map((value,k)=>k<pivot?value:k===pivot?value+1n:0n);
  return compare(candidate,lower)>=0&&compare(candidate,upper)<0;
}

// Only listen to the actor's own IPC stream. In particular, a source manifest
// can enter this journal only after the existing worker purchased it.
class VerifiedWeeks {
  rows=[];
  seenGoals=new Set();
  reads=new Map();
  ranges=new Map();
  current=null;
  pathUses=0;
  constructor(open){this.open=open;}

  accept(message){
    if(message.stage==='start'){
      this.closeWeek();
      assert.equal(message.index,this.rows.length);
      this.current={ref:message.ref,versions:[]};
    }else if(message.stage==='offer'){
      this.current.versions.push(message.version);
    }else if(message.stage==='bytes'){
      const bytes=Buffer.from(message.base64,'base64'), ref=this.current.ref;
      assert.equal(createHash('sha256').update(bytes).digest('hex'),ref.digest);
      const doc=JSON.parse(bytes);
      assert.equal(doc.name,ref.name);
      assert.equal(doc.version,ref.version);
      const key=refKey(ref);
      this.reads.set(message.decisionId,key);
      this.ranges.set(key,doc.dependencies?.[this.open.provider]??null);
    }else if(message.stage==='close'){
      this.closeWeek();
    }
  }

  closeWeek(){
    if(!this.current)return;
    const {ref,versions}=this.current, key=refKey(ref), byVersion=new Map();
    const range=this.ranges.get(key);
    const supported=typeof range==='string' && rangeShape.test(range);
    if(versions.length){
      for(const file of readdirSync('goals')){
        if(this.seenGoals.has(file))continue;
        const goal=JSON.parse(readFileSync('goals/'+file));
        assert.equal(file,goal.decision+'.json');
        assert.equal(goal.schema,'revision-verdict.v1');
        assert.equal(goal.tenant,this.open.tenant);
        assert.equal(goal.provider,this.open.provider);
        assert.deepEqual(goal.ref,ref);
        assert.equal(this.reads.get(goal.source),key);
        assert.ok(versions.includes(goal.version)&&!byVersion.has(goal.version)&&supported);
        assert.equal(goal.allowed,withinRange(goal.version,range));
        byVersion.set(goal.version,goal.decision);
        this.seenGoals.add(file);
      }
    }
    // Arrival decisions may lack a read when budget is exhausted. A read
    // that supplied a supported range must yield one durable verdict per offer.
    if(supported)assert.equal(byVersion.size,versions.length);
    this.rows.push({ref:key,offers:versions.map(version=>({version,goal:byVersion.get(version)??null}))});
    this.current=null;
  }

  controller(arm){
    const journal=this;
    return {
      observe(){}, // Journal closes every calendar week, including those after the first offer.
      get modelUpdates(){return journal.pathUses;},
      forecast(d){
        const p=planRevisionYield(journal.rows,{...d,ref:refKey(journal.current.ref)},arm);
        journal.pathUses+=p.evidence.length;
        return p;
      },
    };
  }
}

let journal;
process.on('message',m=>{
  if(m.stage==='open'&&isYieldArm(m.arm))journal=new VerifiedWeeks(m);
  else journal?.accept(m);
});
startDeclaredReview({policyVersion:'revision-yield.v1',worldPolicyForArm:arm=>
  isYieldArm(arm)?journal.controller(arm):arm==='world'?new WorldReadPolicy('world'):undefined});
