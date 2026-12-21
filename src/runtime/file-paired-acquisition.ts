import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT } from './file-change-contract.js';
import { fileActionDistribution, FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import { projectFourWindows } from './file-paired-continuation.js';
import type { RetentionFilter, RetentionPlan } from './file-paired-retention.js';

const modes=['acquire','myopic','impact','tree','entropy','fair','uniform','noRead','masked','shuffle','frozen','reset','static'] as const;
type Mode=typeof modes[number];
export type AcquisitionConfig={rule:'paired-acquisition.v1';coins:number[]} & (
  {mode:'shuffle';swaps:number[]} | {mode:Exclude<Mode,'shuffle'>;swaps?:never}
);
export function validAcquisition(cfg:AcquisitionConfig){
  if(!modes.includes(cfg.mode)||!Array.isArray(cfg.coins)||cfg.coins.length!==16)return false;
  for(const u of cfg.coins)validateFileActionDraw(u);
  return cfg.mode==='shuffle'?Array.isArray(cfg.swaps)&&cfg.swaps.length===96&&
    Array.from(cfg.swaps).every(x=>x===0||x===1):cfg.swaps===undefined;
}

const H=fileActionDistribution(['a','b'],'a').probabilities.a;
const L=fileActionDistribution(['a','b'],'b').probabilities.a;
const unit=VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal;
const bit=(z:number,j:number)=>(z>>(1-j))&1;
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);
type Node={role:number;next:Node[]};

// Each node conditions only on what that branch actually reveals.
// Its unnormalized measure includes the probability of reaching it.
function build(tail:Float64Array,ref:number,lock:number|null,later:number[],depth=0):Node {
  const width=tail.length/4;
  let diff=0,total=0;
  for(let i=0;i<width;i++)diff+=tail[width+i]-tail[2*width+i];
  for(const p of tail)total+=p;
  const role=lock??(Math.abs(diff)<=1e-12*total?ref:Number(diff>0));
  const next:Node[]=[];
  for(let j=0;j<2;j++){
    const prob=j===role?H:1-H;
    const yes=new Float64Array(width),no=new Float64Array(width);
    for(let z=0;z<4;z++){
      const dest=bit(z,j)?yes:no;
      for(let i=0;i<width;i++)dest[i]+=prob*tail[z*width+i];
    }
    for(const p of yes)later[depth]+=p;
    if(depth<2)for(const child of [no,yes])next.push(build(child,ref,lock,later,depth+1));
  }
  return {role,next};
}

// Both policies face the same external revisions and the same uniform
// action draws. Up to the first divergence, they observe the very same
// unpaid symbol. At divergence opposite orders always mean opposite actions.
function changes(a:Node,b:Node,word:number,width=16):number {
  if(a.role!==b.role)return 1;
  if(width===1)return 0;
  const z=Math.floor(word/width)%4;
  const child=(j:number)=>{
    const k=2*j+bit(z,j);
    return changes(a.next[k],b.next[k],word,width/4);
  };
  return H*child(a.role)+(1-H)*child(1-a.role);
}

// A free execution reveals only its selected label. A paid keep reveals
// only the inspected label. A paid redirection identifies both labels.
const symbol=(z:number,j:number,read:number|null)=>read!==null&&read!==j?4+z:2*j+bit(z,j);
function option(law:Float64Array,rank:number,ref:number,read:number|null,lock:number|null){
  const first=read??rank;
  const observed=new Map<number,Float64Array>();
  let immediate=0,pass=0;
  for(let z=0;z<4;z++){
    const keep=read!==null&&!bit(z,first)?L:H;
    for(let j=0;j<2;j++){
      const key=symbol(z,j,read),p=j===first?keep:1-keep;
      const tail=observed.get(key)??new Float64Array(64);
      observed.set(key,tail);
      for(let s=0;s<64;s++){
        const mass=p*law[z*64+s];
        immediate+=mass*bit(z,j);
        pass+=mass*bit(z,first);
        tail[s]+=mass;
      }
    }
  }
  const later=[0,0,0],trees=new Map<number,Node>();
  for(const [key,t] of observed)trees.set(key,build(t,ref,lock,later));
  return {trees,score:{immediate,later,pass,total:immediate+sum(later)}};
}

function planTrees(law:Float64Array,rank:number,ref:number,locked:boolean){
  if((rank!==0&&rank!==1)||(ref!==0&&ref!==1)||law.length!==256||
      law.some(x=>!Number.isFinite(x)||x<0)||Math.abs(law.reduce((a,b)=>a+b,0)-1)>1e-10)
    throw Error('invalid four-window law');
  const lock=locked?rank:null;
  const base=option(law,rank,ref,null,lock);
  const reads=[0,1].map(j=>option(law,rank,ref,j,lock));
  const options=reads.map((paid,j)=>{
    let change=0;
    for(let z=0;z<4;z++){
      const keep=bit(z,j)?H:L;
      // Partition the common draw at the exact native thresholds.
      for(const [u,p] of [[0,keep],[keep,H-keep],[H,1-H]]){
        if(!p)continue;
        const a=base.trees.get(symbol(z,u<H?rank:1-rank,null))!;
        const b=paid.trees.get(symbol(z,u<keep?j:1-j,j))!;
        for(let s=0;s<64;s++)change+=p*law[z*64+s]*changes(a,b,s);
      }
    }
    const direct=paid.score.immediate-base.score.immediate;
    const future=sum(paid.score.later)-sum(base.score.later);
    return {...paid.score,change:Math.min(1,change),direct,future,net:unit*(direct+future)-FILE_INFORMATION_COST};
  });
  return {forecast:{none:base.score,options},base,reads};
}

export function evaluateAcquisition(law:Float64Array,rank:number,ref:number,locked=false){
  return planTrees(law,rank,ref,locked).forecast;
}

// Evaluate ONE fixed contingent policy under multiple laws. Re-optimizing
// the decision tree for a hidden kernel would give the agent an oracle.
function contingentHits(node:Node,word:number,stride:number):number {
  const z=Math.floor(word/stride)%4;
  const score=(k:number)=>{
    const y=bit(z,k);
    return y+(stride===1?0:contingentHits(node.next[2*k+y],word,stride/4));
  };
  return H*score(node.role)+(1-H)*score(1-node.role);
}

export function stressAcquisition(law:Float64Array,rank:number,ref:number,locked=false){
  const {forecast,base,reads}=planTrees(law,rank,ref,locked);
  function pay(word:number,k:number|null){
    const z=word>>6,first=k??rank;
    const keep=k!==null&&!bit(z,first)?L:H;
    const trees=k===null?base.trees:reads[k].trees;
    const score=(j:number)=>bit(z,j)+contingentHits(trees.get(symbol(z,j,k))!,word,16);
    return keep*score(first)+(1-keep)*score(1-first);
  }
  const gains=Array.from(law,(_,word)=>{
    const skip=pay(word,null);
    return [0,1].map(k=>unit*(pay(word,k)-skip)-FILE_INFORMATION_COST);
  });
  function evaluate(weights:Float64Array){
    if(weights.length!==256||weights.some(x=>!Number.isFinite(x)||x<0)||
       Math.abs(weights.reduce((a,b)=>a+b,0)-1)>1e-10)throw Error('invalid stress law');
    return [0,1].map(k=>weights.reduce((s,v,w)=>s+v*gains[w][k],0));
  }
  return {forecast,evaluate};

}
type Forecast=ReturnType<typeof evaluateAcquisition>;
const eps=1e-10;
export function allocation(mode:Mode,f:Forecast) {
  if(!modes.includes(mode))throw Error('unknown acquisition rule');
  if(mode==='noRead')return [16,0,0];
  if(mode==='uniform')return [4,6,6];
  if(mode==='fair')return [0,8,8];
  const [a,b]=f.options.map(x=>{
    if(mode==='entropy')return -Math.abs(.5-x.pass);
    if(mode==='tree')return x.total;
    if(mode==='impact')return x.net>eps?x.change:-1;
    return mode==='myopic'||mode==='static'||mode==='reset'||mode==='frozen'?
      unit*x.direct-FILE_INFORMATION_COST:x.net;
  });
  if(mode==='tree'||mode==='entropy')return Math.abs(a-b)<=eps?[0,8,8]:a>b?[0,14,2]:[0,2,14];
  if(mode==='impact'?Math.max(a,b)<0:Math.max(a,b)<=eps)return [14,1,1];
  return Math.abs(a-b)<=eps?[1,7.5,7.5]:a>b?[1,14,1]:[1,1,14];
}
export function sampleChoice(parts:number[],draw:number){
  validateFileActionDraw(draw);
  if(parts.length!==3||!Array.from(parts).every(x=>Number.isInteger(x*2)&&x>=0)||sum(parts)!==16)
    throw Error('invalid allocation');
  return draw<parts[0]*grid/16?0:draw<(parts[0]+parts[1])*grid/16?1:2;
}

export function planAcquisition(cfg:AcquisitionConfig,i:number,filter:RetentionFilter,world:RetentionPlan){
  const {preferred,reference}=world;
  if(i<32||i>=96||i%4!==0)throw Error('not an acquisition window');
  const draw=cfg.coins[(i-32)/4];
  const locked=cfg.mode==='frozen'||cfg.mode==='static'||cfg.mode==='reset';
  const forecast=evaluateAcquisition(projectFourWindows(filter.snapshot()),preferred,reference,locked);
  const parts=allocation(cfg.mode,forecast);
  const choice=sampleChoice(parts,draw);
  return {version:'paired-acquisition.v1',horizon:4,draw,grid,forecast,parts,choice,preferred,
    first:choice===0?preferred:choice-1,read:choice!==0};
}
export type AcquisitionPlan=ReturnType<typeof planAcquisition>;
