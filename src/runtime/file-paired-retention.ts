import { FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';
import type { PairMass } from './file-paired-switch.js';

const modes=['adapt','rates','track','masked','frozen','reset','shuffle','static','noRead'] as const;
type Mode=typeof modes[number];
export type RetentionConfig={rule:'paired-retention.v1'; coins:number[]} & (
  {mode:'shuffle'; swaps:number[]} | {mode:Exclude<Mode,'shuffle'>; swaps?:never}
);

export function validRetention(cfg:RetentionConfig) {
  if (!modes.includes(cfg.mode)||!Array.isArray(cfg.coins)||cfg.coins.length!==16) return false;
  for (const v of cfg.coins) validateFileActionDraw(v);
  return cfg.mode==='shuffle' ? Array.isArray(cfg.swaps)&&cfg.swaps.length===96&&
    Array.from(cfg.swaps).every(v=>v===0||v===1) : cfg.swaps===undefined;
}

const kernels=['stay','standard','fast','level','left','right','swap'] as const;
type Kernel=typeof kernels[number];
const sum=(v:number[])=>v.reduce((a,b)=>a+b,0);
const uniform=(n:number)=>Array<number>(n).fill(1/n);

// The native grid is ordered by left marginal, right marginal and
// Frechet dependence index. Pool posterior mass only within each group.
function partition(key:(x:number,y:number,r:number)=>number) {
  const groups=new Map<number,number[]>();
  for (let i=0;i<75;i++) {
    const k=key(Math.floor(i/15),Math.floor(i/3)%5,i%3);
    if (!groups.has(k)) groups.set(k,[]);
    groups.get(k)!.push(i);
  }
  return [...groups.values()];
}
const groups={
  level:partition((x,y)=>x-y),
  left:partition((_,y,r)=>3*y+r),
  right:partition((x,_,r)=>3*x+r)
};
const transpose=Array.from({length:75},(_,k)=>15*(Math.floor(k/3)%5)+3*Math.floor(k/15)+k%3);

function propagate(kind:Kernel,w:number[]) {
  switch(kind) {
    case 'stay':return w;
    case 'standard':return w.map(v=>(23*v+1/75)/24);
    case 'fast':return w.map(v=>(3*v+1/75)/4);
    case 'swap':return w.map((v,k)=>(7*v+w[transpose[k]])/8);
    default:{
      const out=w.slice();
      for(const g of groups[kind]){
        const avg=g.reduce((a,i)=>a+w[i],0)/g.length;
        for(const i of g)out[i]=(3*w[i]+avg)/4;
      }
      return out;
    }
  }
}

function predict(worlds:PairMass[],mass:number[]):PairMass {
  const q:PairMass=[0,0,0,0];
  for(let i=0;i<75;i++)for(let z=0;z<4;z++)q[z]+=worlds[i][z]*mass[i];
  return q;
}

/** Exact mixture of transition models on a common observed history.
 * Evidence scores are one-step predictive likelihoods. They are not
 * estimates of the counterfactual policy values of individual filters.
 */
export class RetentionFilter {
  private readonly kinds:readonly Kernel[];
  private states:number[][];
  private probabilities:number[];
  private readonly cells:PairMass[];
  constructor(private readonly mode:Mode,worlds:PairMass[],initial:number[]) {
    if(!modes.includes(mode)||worlds.length!==75||initial.length!==75||
       !Array.from(initial).every(x=>Number.isFinite(x)&&x>=0)||Math.abs(sum(initial)-1)>1e-10)
      throw Error('invalid retention prior');
    this.cells=worlds.map((q,i)=>{
      const x=(Math.floor(i/15)*2+1)/10,y=(Math.floor(i/3)%5*2+1)/10;
      const edge=i%3===0?Math.max(0,x+y-1):i%3===1?x*y:Math.min(x,y);
      if(q.length!==4||!Array.from(q).every(x=>x>0&&Number.isFinite(x))||Math.abs(sum(q)-1)>1e-12||
         Math.abs(q[2]+q[3]-x)>1e-12||Math.abs(q[1]+q[3]-y)>1e-12||
         Math.abs(q[3]-(.25*x*y+.75*edge))>1e-12)throw Error('wrong retention grid');
      return [...q] as PairMass;
    });
    this.kinds=mode==='track'?['standard']:mode==='rates'?kernels.slice(0,3):
      ['frozen','static','reset'].includes(mode)?['stay']:kernels;
    this.states=this.kinds.map(()=>initial.slice());
    this.probabilities=uniform(this.kinds.length);
  }
  weights() {
    return this.states[0].map((_,i)=>this.states.reduce((a,w,k)=>a+w[i]*this.probabilities[k],0));
  }
  // P(current cell, next cell) before either role draw. Propagate each
  // conditional posterior separately. The reset kernels are affine on
  // normalized beliefs, so restore the symbol mass after propagation.
  project():PairMass[] {
    return [0,1,2,3].map(z=>{
      const row:PairMass=[0,0,0,0];
      this.states.forEach((state,k)=>{
        const w=state.map((p,i)=>p*this.cells[i][z]);
        const mass=sum(w);
        const q=predict(this.cells,propagate(this.kinds[k],w.map(p=>p/mass)));
        for(let j=0;j<4;j++)row[j]+=q[j]*mass*this.probabilities[k];
      });
      return row;
    });
  }
  // Unnormalized E[1{current pair=z} * (Yright-Yleft) at lag h].
  // Only centered first moments are needed. The level kernel preserves
  // the gap, while an eighth-probability swap multiplies it by 3/4.
  futureGaps(horizon:number){
    if(!Number.isInteger(horizon)||horizon<1||horizon>15)throw Error('invalid memory horizon');
    const out=Array.from({length:4},()=>Array<number>(horizon).fill(0));
    this.kinds.forEach((kind,k)=>{
      for(let z=0;z<4;z++){
        let x=0,y=0;
        for(let i=0;i<this.cells.length;i++){
          const q=this.cells[i],p=this.probabilities[k]*this.states[k][i]*q[z];
          x+=p*(q[2]+q[3]-.5);
          y+=p*(q[1]+q[3]-.5);
        }
        const rate=kind==='standard'?23/24:kind==='fast'||kind==='swap' ? .75:1;
        for(let j=0;j<horizon;j++){
          x*=kind==='left' ? .75:rate;
          y*=kind==='right' ? .75:rate;
          out[z][j]+=y-x;
        }
      }
    });
    return out;
  }
  plan(reference:number,draw:number|null) {
    if(draw!==null)validateFileActionDraw(draw);
    const forecasts=this.states.map(w=>predict(this.cells,w));
    const joint=predict(this.cells,this.weights());
    const tie=['track','static','reset'].includes(this.mode)?0:reference;
    const preferred=Math.abs(joint[1]-joint[2])<=1e-12?tie:Number(joint[1]>joint[2]);
    return {version:'conditional-transitions.v1',reference,preferred,draw,grid,
      first:draw===null?preferred:Number(draw>=grid/2),kernels:[...this.kinds],
      probabilities:this.probabilities.slice(),forecasts,joint};
  }
  observe(labels:(boolean|null)[],redirect?:{first:number;fail:number;pass:number}) {
    if(labels.length!==2||!Array.from(labels).every(x=>x===null||typeof x==='boolean'))
      throw Error('invalid retention symbol');
    const [x,y]=labels;
    const like=this.cells.map(q=>x===null?(y===null?1:y?q[1]+q[3]:q[0]+q[2]):
      y===null?(x?q[2]+q[3]:q[0]+q[1]):q[Number(x)*2+Number(y)]);
    if(redirect){
      const {first,fail,pass}=redirect;
      if((first!==0&&first!==1)||labels[first]!==null||typeof labels[first^1]!=='boolean'||
          !(0<pass&&pass<fail&&fail<=1))throw Error('invalid redirect likelihood');
      const z=Number(labels[first^1])*(first?2:1);
      const t=z+(first?1:2);
      this.cells.forEach((q,i)=>{like[i]=fail*q[z]+pass*q[t]});
    }
    const missing=x===null&&y===null;
    const likelihoods:number[]=[];
    const states=this.states.map((prior,k)=>{
      const raw=prior.map((p,i)=>p*like[i]);
      const likelihood=missing?1:sum(raw);
      if(!(likelihood>0))throw Error('unsupported retention outcome');
      likelihoods.push(likelihood);
      return propagate(this.kinds[k],raw.map(x=>x/likelihood));
    });
    const scores=this.probabilities.map((p,k)=>p*likelihoods[k]);
    const predictive=missing?1:sum(scores);
    this.states=states;
    this.probabilities=scores.map(p=>p/predictive);
    return {likelihoods,predictive,probabilities:this.probabilities.slice()};
  }
  snapshot() {
    return {kernels:[...this.kinds],states:this.states.map(s=>s.slice()),probabilities:this.probabilities.slice()};
  }
}
export type RetentionPlan=ReturnType<RetentionFilter['plan']>;
