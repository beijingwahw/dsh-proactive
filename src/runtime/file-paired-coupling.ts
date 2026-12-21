import { FILE_ACTION_GRID as grid, fileActionDistribution, validateFileActionDraw } from './file-action-sampling.js';
import type { VerifiedActionView } from './file-paired-memory-codec.js';

type Encoding='identity'|'reflected';
export interface VerifiedPairView extends VerifiedActionView {
  inspected:boolean|null;
}

const high=fileActionDistribution(['left','right'],'left').probabilities.left*grid;
const low=fileActionDistribution(['left','right'],'right').probabilities.left*grid;
const count=64, base=1+count*7;
const tags={identity:0x51,reflected:0x52};

// Each row is a bijective permutation of the original 48-bit draw.
// Evaluated only after the inspection was verified, never during sampling.
function transform(mode:Encoding,bit:boolean|null,u:number){
  return mode==='reflected'&&bit===false?grid-1-u:u;
}
function compatible(u:number,bit:boolean|null,same:boolean,hit:boolean){
  return (u<(bit===false?low:high))===same&&(!same||bit===null||bit===hit);
}
function options(mode:Encoding,z:number,same:boolean,hit:boolean,paid:boolean){
  return (paid?[false,true]:[null]).filter(bit=>compatible(transform(mode,bit,z),bit,same,hit));
}
function putDraw(bytes:Uint8Array,offset:number,u:number){
  for(let i=5;i>=0;i--){
    bytes[offset+i]=u%256;
    u=Math.floor(u/256);
  }
}

/** Offline codec for 64 complete, verified actions with an inspection every
 * fourth day. Both views include evidence and require identical access.
 * Use only in the original trusted tenant/series context. The caller binds
 * identity, authorization and integrity. These bytes are neither a public
 * random seed nor an authenticated replacement for the native journal.
 */
export function packVerifiedSeries(mode:Encoding,actions:readonly VerifiedPairView[]){
  if((mode!=='identity'&&mode!=='reflected')||!Array.isArray(actions)||actions.length!==count)
    throw Error('invalid paired archive');
  const bytes=new Uint8Array(base+2);
  bytes[0]=tags[mode];
  let extra=0;
  for(let i=0;i<count;i++){
    const a=actions[i];
    if(!a||(a.first!==0&&a.first!==1)||(a.picked!==0&&a.picked!==1)||typeof a.hit!=='boolean'||
        a.paid!==(i%4===0)||(a.paid?typeof a.inspected!=='boolean':a.inspected!==null))
      throw Error('invalid paired evidence');
    const {numerator:u,inspected:bit}=a;
    validateFileActionDraw(u);
    const same=a.picked===a.first;
    if(!compatible(u,bit,same,a.hit))throw Error('inconsistent paired evidence');
    const offset=1+i*7;
    bytes[offset]=a.first+2*a.picked+4*Number(a.hit);
    const z=transform(mode,bit,u);
    putDraw(bytes,offset+1,z);
    if(options(mode,z,same,a.hit,a.paid).length===2){
      bytes[base+(extra>>3)]|=Number(bit)<<(extra%8);
      extra++;
    }
  }
  return bytes.slice(0,base+Math.ceil(extra/8));
}

export function unpackVerifiedSeries(bytes:Uint8Array){
  if(!(bytes instanceof Uint8Array)||bytes.length<base||bytes.length>base+2)
    throw Error('invalid paired archive length');
  const mode:Encoding|undefined=bytes[0]===tags.identity?'identity':bytes[0]===tags.reflected?'reflected':undefined;
  if(!mode)throw Error('unknown paired archive version');
  const actions:VerifiedPairView[]=[];
  let extra=0;
  for(let i=0;i<count;i++){
    const offset=1+i*7;
    const tag=bytes[offset];
    if(tag>7)throw Error('invalid action view');
    const first=(tag&1) as 0|1,picked=((tag>>1)&1) as 0|1;
    const paid=i%4===0,hit=!!(tag&4);
    let z=0;
    for(let j=1;j<=6;j++)z=256*z+bytes[offset+j];
    const bits=options(mode,z,picked===first,hit,paid);
    if(!bits.length)throw Error('impossible paired archive action');
    let inspected=bits[0];
    if(bits.length===2){
      const index=base+(extra>>3);
      if(index>=bytes.length)throw Error('missing supplementary evidence');
      inspected=!!(bytes[index]&(1<<(extra%8)));
      extra++;
    }
    actions.push({first,picked,paid,hit,inspected,numerator:transform(mode,inspected,z)});
  }
  if(bytes.length!==base+Math.ceil(extra/8)||(extra%8&&bytes[bytes.length-1]>>(extra%8)))
    throw Error('noncanonical paired archive');
  return {mode,actions,extra};
}
