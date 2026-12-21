// Filtering over a pair of persistent reliability strata and two changing
// signed edges. Keep the joint posterior in memory, and freeze only its
// observable predictive law in receipts. Replay rebuilds it from evidence.
import type {PartitionProfile} from './file-evidence-partition.js';
type Table<T>=Record<string,T>;
type Labels=Table<(boolean|null)[]>;
export type JointPrior='full'|'local'|'sparse';
export interface JointProfile {
  version:'joint-filter.v1';
  scopes:string[];
  groups:number;
  ratios:number[];
}
const size=39;
const scale=100_000_000_000_000n;
const rounded=(n:bigint,d:bigint)=>(2n*n+d)/(2n*d);
const sum=(v:bigint[])=>v.reduce((a,b)=>a+b,0n);
const signs=Array.from({length:64},(_,n)=>{
  let sign=1;
  for(let v=n;v;v&=v-1)sign=-sign;
  return sign;
});

// A occupies the high three bits. A signed edge contributes a likelihood
// ratio 1 + d/10 * (-1)^(first xor second) relative to two fair labels.
function features(role:number){
  const own=role?0:3,peer=3-own;
  const edges=[0,6<<own,5<<own,3<<own,(4<<peer)|(2<<own),(4<<peer)|(1<<own),(2<<peer)|(1<<own)];
  return Array.from({length:size},(_,k)=>{
    const link=k%13;
    return {mask:edges[Math.ceil(link/2)],d:link?(link%2?1:-1)*3*(1+Math.floor(k/13)):0};
  });
}
const left=features(0),right=features(1);
const products=left.flatMap(a=>right.map(b=>({
  a:a.mask,b:b.mask,pair:a.mask^b.mask,da:10*a.d,db:10*b.d,dab:a.d*b.d
})));
function priorFor(kind:JointPrior){
  const [base,local,cross]=kind==='local'?[6n,1n,0n]:kind==='sparse'?[48n,7n,1n]:[12n,1n,1n];
  return [base,...Array<bigint>(6).fill(local),...Array<bigint>(6).fill(cross)];
}
function reset(mass:bigint[],prior:bigint[],stride:number){
  const stay=19n*sum(prior);
  for(let j=0;j<size;j++)for(let r=0;r<3;r++){
    const start=(stride===1?j*size:j)+r*13*stride;
    let total=0n;
    for(let h=0;h<13;h++)total+=mass[start+h*stride];
    for(let h=0;h<13;h++){
      const k=start+h*stride;
      mass[k]=stay*mass[k]+total*prior[h];
    }
  }
}
function observe(mass:bigint[],prior:bigint[],word:string){
  let visible=0,bits=0;
  for(const c of word){
    visible=visible*2+Number(c!=='?');
    bits=bits*2+Number(c==='1');
  }
  // Averaging a parity over even one hidden bit cancels it. In the product
  // of two edge features the shared hidden bit can cancel first, leaving
  // a visible path. Separate per-role updates discard exactly that term.
  const basis=signs.map((_,m)=>(m&~visible)?0:signs[m&bits]);
  for(let k=0;k<mass.length;k++){
    const f=products[k];
    mass[k]*=BigInt(100+f.da*basis[f.a]+f.db*basis[f.b]+f.dab*basis[f.pair]);
  }
  reset(mass,prior,1);
  reset(mass,prior,size);
}
function project(mass:bigint[]){
  const z=sum(mass),coef=Array<bigint>(64).fill(0n);
  coef[0]=100n*z;
  for(let k=0;k<mass.length;k++){
    const f=products[k],v=mass[k];
    coef[f.a]+=v*BigInt(f.da);
    coef[f.b]+=v*BigInt(f.db);
    coef[f.pair]+=v*BigInt(f.dab);
  }
  // Walsh-Hadamard transform evaluates all 64 predictive likelihoods.
  for(let s=1;s<64;s*=2)for(let i=0;i<64;i++)if(!(i&s)){
    const x=coef[i],y=coef[i+s];
    coef[i]=x+y;
    coef[i+s]=x-y;
  }
  return coef.map(v=>Number(rounded(v*scale,100n*z)));
}
function checkRoles(scopes:readonly string[]){
  if(!Array.isArray(scopes)||scopes.length!==2||new Set(scopes).size!==2||
    Array.from(scopes).some(s=>typeof s!=='string'||!s.length))throw Error('invalid joint filter roles');
}
function history(scopes:readonly string[],labels:Labels,groups:Table<string[]>){
  checkRoles(scopes);
  const rows=scopes.map(s=>{
    const x=labels[s],y=groups[s];
    if(!Array.isArray(x)||x.length!==32||Array.from(x).some(v=>v!==null&&typeof v!=='boolean')||
      !Array.isArray(y)||y.length>42||Array.from(y).some(w=>typeof w!=='string'||!/^[01?]{3}$/.test(w)))
      throw Error('invalid joint filter history');
    return [...Array.from({length:8},(_,i)=>x.slice(i*4,i*4+3).map(v=>v===null?'?':String(+v)).join('')),...y];
  });
  if(rows[0].length!==rows[1].length)throw Error('unaligned joint filter groups');
  return rows[0].map((word,i)=>word+rows[1][i]);
}

/** One cache per domain. Bind reuse to the exact visible prefix, including
 * training, role order and prior. A rewind or edited history starts over. */
export function createJointProfiler(){
  let last='',seen:string[]=[],mass:bigint[]=[],ratios:number[]=[];
  return (scopes:readonly string[],labels:Labels,groups:Table<string[]>,kind:JointPrior='full'):JointProfile=>{
    if(!['full','sparse','local'].includes(kind))throw Error('unknown joint filter prior');
    const words=history(scopes,labels,groups);
    const key=JSON.stringify([scopes,kind]),prior=priorFor(kind);
    if(last!==key||seen.some((v,i)=>words[i]!==v)){
      last=key;
      seen=[];
      mass=Array.from({length:size*size},(_,i)=>prior[Math.floor(i/size)%13]*prior[i%13]);
    }
    if(words.length>seen.length){
      for(let i=seen.length;i<words.length;i++)observe(mass,prior,words[i]);
      ratios=project(mass);
      seen=words;
    }
    return {version:'joint-filter.v1',scopes:[...scopes],groups:seen.length,ratios:ratios.slice()};
  };
}
export function jointProfile(scopes:readonly string[],labels:Labels,groups:Table<string[]>,kind:JointPrior='full'){
  return createJointProfiler()(scopes,labels,groups,kind);
}
export function jointPredictor(scopes:readonly string[],profile:JointProfile|PartitionProfile){
  checkRoles(scopes);
  const {ratios,groups}=profile;
  const partition=profile.version==='signed-partition.v1';
  if(partition){
    const h=profile.hazards;
    if(Object.keys(profile).sort().join(',')!=='groups,hazards,ratios,scopes,version'||
        !Array.isArray(h)||h.length!==3||Array.from(h).some(p=>!Number.isFinite(p)||p<0||p>1||p!==Math.round(p*1e12)/1e12)||
        Math.abs(h.reduce((n,p)=>n+Math.round(p*1e12),0)-1e12)>1)throw Error('invalid partition hazard posterior');
  }else if(Object.hasOwn(profile,'hazards'))throw Error('unexpected partition hazard posterior');
  // For a signed block, integrate the two fair orientations. The most
  // concentrated word has one six-member block and six matching signs.
  const lower=partition?Number(rounded(64n*15n**3n*scale,16n**6n)):1e12;
  const upper=partition?Number(rounded(32n*(15n**6n+1n)*scale,16n**6n)):361e12;
  if((!partition&&profile.version!=='joint-filter.v1')||!Array.isArray(profile.scopes)||profile.scopes.length!==2||
    scopes.some((s,i)=>s!==profile.scopes[i])||!Number.isInteger(groups)||groups<8||groups>50||
    !Array.isArray(ratios)||ratios.length!==64||Array.from(ratios).some((x,i)=>
      !Number.isSafeInteger(x)||x<lower||x>upper||ratios[63-i]!==x)||
    Math.abs(ratios.reduce((a,b)=>a+b,0)-64e14)>32)throw Error('invalid joint filter distribution');
  return (masks:Table<string>)=>{
    const [a,b]=scopes,words=[masks[a],masks[b]];
    if(words.some(w=>typeof w!=='string'||!/^[01?]{0,2}$/.test(w)||w.length!==words[0].length))
      throw Error('invalid joint filter prefix');
    let visible=0,bits=0;
    for(const word of words)for(const c of word.padEnd(3,'?')){
      visible=visible*2+Number(c!=='?');
      bits=bits*2+Number(c==='1');
    }
    // Sums stay exact as integers (all 64 weights total at most 6.4e15+32).
    const cells=[0,0,0,0],shift=2-words[0].length;
    for(let n=0;n<64;n++)if((n&visible)===bits){
      cells[2*((n>>(shift+3))&1)+((n>>shift)&1)]+=ratios[n];
    }
    const total=BigInt(cells.reduce((a,b)=>a+b));
    const p=(x:number)=>Number(rounded(BigInt(x)*1_000_000_000_000n,total))/1e12;
    return {validity:{[a]:p(cells[2]+cells[3]),[b]:p(cells[1]+cells[3])},both:p(cells[3])};
  };
}
export function jointForecast(scopes:readonly string[],profile:JointProfile|PartitionProfile,masks:Table<string>){
  return jointPredictor(scopes,profile)(masks);
}
