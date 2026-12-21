import {fileActionDistribution} from './file-action-sampling.js';
import {FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT as goal} from './file-change-contract.js';
import type {inspectionSample} from './file-inspection-design.js';

const masks=[1,2,4,8,3,12,5,10];
const roles=['s0','s1'];
const H=fileActionDistribution(roles,'s0').probabilities.s0;
const L=fileActionDistribution(roles,'s1').probabilities.s0;
const benefit=goal.benefit+goal.failedGoal;
const span=96;
const countBySize=[0,4,6,4,1];
const choose=Array.from({length:span+1},(_,n)=>{
  const row=[1];
  for(let j=1;j<=n;j++)row.push(row[j-1]*(n+1-j)/j);
  return row;
});
// Twice the Dirichlet parameters are integers. Products through 96
// observations are within the normal finite range of doubles.
const rising=Array.from({length:2*span+5},(_,a)=>{
  const row=[1];
  for(let j=0;j<span;j++)row.push(row[j]*(a+2*j));
  return row;
});
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);
type Sample=ReturnType<typeof inspectionSample>;

/** Outcomes are 00, 01, 10, 11. A mask describes the entire visible event.
 * In particular, a missing second bit is never treated as a failed check. */
export function signalMask(s:Sample){
  if(!s||(s.role!==0&&s.role!==1)||typeof s.hit!=='boolean'||
     (s.disclosed!==null&&typeof s.disclosed!=='boolean'))throw Error('invalid observation');
  if(s.disclosed===null)return s.role===0?(s.hit?12:3):(s.hit?10:5);
  const z=(Number(s.hit)<<(1-s.role))|(Number(s.disclosed)<<s.role);
  return 1<<z;
}

export function rescueOffer(law:number[],first:number){
  if((first!==0&&first!==1)||!Array.isArray(law)||law.length!==4||
     !Array.from(law).every(p=>Number.isFinite(p)&&p>=0)||Math.abs(sum(law)-1)>1e-9)
    throw Error('invalid rescue forecast');
  const probability=law[1+first]*(H-L);
  return {probability,net:probability*benefit-FILE_INFORMATION_COST};
}

/** Integrate a mixture over all nonempty supports of the four outcomes.
 * Equal mass per support size, then uniform over subsets. Each occupied
 * cell gets Jeffreys' half count. Local exchangeability is an assumption.
 * Costs and draws are not observations of the latent file distribution. */
export function outcomeSupport(events:number[],smooth=false){
  if(!Array.isArray(events)||events.length>span||typeof smooth!=='boolean')throw Error('invalid support history');
  const c=new Array<number>(16).fill(0);
  for(const mask of events){
    if(!masks.includes(mask))throw Error('invalid event mask');
    c[mask]++;
  }
  const complete=[c[1],c[2],c[4],c[8]];
  const support=new Array<number>(16).fill(0);
  const totals=[0,0,0,0];
  const n=events.length;
  // Enumerate the missing column of row-only observations, then
  // analytically integrate the column-only events by Dirichlet grouping.
  const a=c[3],b=c[12],left=c[5],right=c[10];
  for(let k=smooth?15:1;k<=15;k++){
    if(masks.some(mask=>c[mask]&&!(mask&k)))continue;
    const occupied=[k&1,(k>>1)&1,(k>>2)&1,k>>3];
    const size=sum(occupied),end=size+2*n;
    const prior=smooth?1:1/(4*countBySize[size]);
    const alpha=complete.map((v,i)=>2*v+occupied[i]);
    const fixed=complete.reduce((p,v,i)=>p*rising[occupied[i]][v],prior);
    const divisor=rising[size][n];
    for(let i=0;i<=a;i++){
      const w=fixed*choose[a][i]*rising[alpha[0]][i]*rising[alpha[1]][a-i];
      if(!w)continue;
      const x=alpha[0]+2*i,y=alpha[1]+2*(a-i);
      for(let j=0;j<=b;j++){
        const u=alpha[2]+2*j,v=alpha[3]+2*(b-j);
        const mass=w*choose[b][j]*rising[alpha[2]][j]*rising[alpha[3]][b-j]*
          rising[x+u][left]*rising[y+v][right]/divisor;
        if(!mass)continue;
        support[k]+=mass;
        const l=x+u?mass*(1+2*left/(x+u))/end:0;
        const r=y+v?mass*(1+2*right/(y+v))/end:0;
        totals[0]+=x*l;
        totals[1]+=y*r;
        totals[2]+=u*l;
        totals[3]+=v*r;
      }
    }
  }
  const evidence=sum(support);
  if(!(evidence>0&&Number.isFinite(evidence)))throw Error('invalid evidence mass');
  const law=totals.map(x=>x/evidence);
  if(Math.abs(sum(law)-1)>1e-9)throw Error('invalid predictive mass');
  return {evidence,law,support:support.map(x=>x/evidence)};
}
