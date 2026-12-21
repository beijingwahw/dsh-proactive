import { fileActionDistribution } from './file-action-sampling.js';
import { FILE_INFORMATION_COST as price, VALID_CONFIG_CHANGE_CONTRACT as goal } from './file-change-contract.js';
import type { TransitionPrior } from './file-inspection-transition-trial.js';
import type { inspectionSample } from './file-inspection-design.js';

type Matrix=number[][];
type Sample=ReturnType<typeof inspectionSample>;
const scope=['s0','s1'];
const H=fileActionDistribution(scope,'s0').probabilities.s0;
const L=fileActionDistribution(scope,'s1').probabilities.s0;
const fee=goal.reasoning+goal.action+goal.verification+goal.waitPerMs*goal.maxWindowMs+goal.failedGoal;
const benefit=goal.benefit+goal.failedGoal;
const Z=[0,1,2,3];
const tol=1e-10;
const matrix=()=>Z.map(()=>[0,0,0,0]);
const sum=(v:number[])=>v.reduce((a,b)=>a+b,0);
const bit=(z:number,r:number)=>Boolean(z & (2>>r));
const isLaw=(row:number[])=>Array.isArray(row) && row.length===4 &&
  Array.from(row).every(x=>Number.isFinite(x)&&x>=0) && Math.abs(sum(row)-1)<=tol;
const outer=(row:number[],kernel:Matrix)=>row.map((p,z)=>kernel[z].map(x=>p*x));
const direct=(q:number[],f:number)=>q[3]+H*q[2-f]+(1-H)*q[1+f];

/** Two direct dispatches or one current probe followed by a direct dispatch.
 * A matrix may be unnormalized, so each branch carries its own mass. */
export function twoDateValues(table:Matrix) {
  if(!Array.isArray(table) || table.length!==4 || !Array.from(table).every(row=>
    Array.isArray(row) && row.length===4 && Array.from(row).every(v=>Number.isFinite(v)&&v>=0)))
    throw Error('invalid two-date matrix');
  const mass=sum(table.map(sum));
  if(!Number.isFinite(mass) || mass>1+tol)throw Error('invalid branch mass');
  return Z.map(a=>{
    const f=a%2,paid=a>=2;
    const groups=Array.from({length:8},()=>[0,0,0,0]);
    let now=0;
    for(const z of Z){
      const cut=paid && !bit(z,f)?L:H;
      for(const r of [f,1-f]){
        const p=r===f?cut:1-cut;
        const seen=paid && r!==f?z:4+2*r+Number(bit(z,r));
        for(const y of Z){
          const joint=p*table[z][y];
          if(bit(z,r))now+=joint;
          groups[seen][y]+=joint;
        }
      }
    }
    const later=sum(groups.map(q=>Math.max(direct(q,0),direct(q,1))));
    return benefit*(now+later)-mass*(2*fee+Number(paid)*price);
  });
}
const bestDirect=(t:Matrix)=>Math.max(...twoDateValues(t).slice(0,2));

// Index by 2 * observed role + hit. Impossible observations cannot settle.
function nextRole(t:Matrix) {
  return Z.map(symbol=>{
    const rows=Z.filter(z=>bit(z,symbol>>1)===Boolean(symbol&1));
    const q=Z.map(y=>sum(rows.map(z=>t[z][y])));
    const mass=sum(q);
    return mass===0?null:Number(q[1]>q[2]+1e-12*mass);
  });
}

function mask(s:Sample) {
  if(!s || (s.role!==0 && s.role!==1) || typeof s.hit!=='boolean' ||
    (s.disclosed!==null && typeof s.disclosed!=='boolean'))throw Error('invalid historical sample');
  return Z.filter(z=>bit(z,s.role)===s.hit && (s.disclosed===null || bit(z,1-s.role)===s.disclosed));
}

function kernels(prior:TransitionPrior) {
  const {cells,chains}=prior;
  if(!Array.isArray(cells) || !cells.length || cells.length>512 || !Array.from(cells).every(isLaw) ||
      !Array.isArray(chains) || chains.length!==cells.length || !Array.from(chains).every(m=>
        Array.isArray(m) && m.length===4 && Array.from(m).every(isLaw)))
    throw Error('invalid history model');
  return cells.map(q=>Z.map(()=>q)).concat(chains);
}

/** At a fixed factual prefix, knowing (component, last truth) dominates any
 * query about the past of this stream. This is a model-specific upper bound
 * on two-day value. Tomorrow must be direct. Neither signal changes files. */
export function historyValue(prior:TransitionPrior,history:Sample[]) {
  if(!Array.isArray(history) || !history.length || history.length>96)throw Error('invalid history length');
  const T=kernels(prior);
  const visible=Array.from(history,mask);
  const steps:{prior:Matrix;norm:number}[]=[];
  let state=T.map((_,i)=>prior.cells[i%prior.cells.length].map(x=>x/T.length));
  for(const observed of visible){
    let norm=0;
    const post=state.map((row,k)=>{
      const out=[0,0,0,0];
      for(const z of observed){
        norm+=row[z];
        for(const x of Z)out[x]+=row[z]*T[k][z][x];
      }
      return out;
    });
    if(!(norm>0))throw Error('unsupported history');
    steps.push({prior:state,norm});
    state=post.map(q=>q.map(x=>x/norm));
  }

  const law=matrix();
  let perfect=0;
  const last=steps.length-1;
  T.forEach((kernel,k)=>{
    for(const z of Z)for(const y of Z)law[z][y]+=state[k][z]*kernel[z][y];
    for(const z of visible[last]){
      const p=steps[last].prior[k][z]/steps[last].norm;
      if(p>0)perfect+=p*bestDirect(outer(kernel[z],kernel));
    }
  });
  const values=twoDateValues(law);
  const baseline=Math.max(values[0],values[1]);
  const live=Math.max(values[2],values[3]);
  const upper=perfect-price;
  const outside=Math.max(baseline,live);
  if(perfect<baseline-tol)throw Error('invalid perfect information bound');

  // Backward messages give P(today, later evidence | component, past state)
  // scaled by the forward normalizers. Each archived candidate costs O(K)
  // for fixed four-state dynamics. No rerunning the entire filter per bit.
  let bridge=T.map(()=>Z.map(z=>Z.map(x=>Number(z===x))));
  const offers:{index:number;role:number;probability:number;value:number;first:number[];
    continuation:(number|null)[][]}[]=[];
  for(let i=last;i>=0;i--){
    const s=history[i],step=steps[i];
    const parts=[matrix(),matrix()];
    const next=T.map((kernel,k)=>{
      const out=matrix();
      for(const z of visible[i]) {
        const mean=out[z];
        for(const u of Z)for(const x of Z)
          mean[x]+=kernel[z][u]*bridge[k][u][x];
        for(const x of Z)mean[x]/=step.norm;
        if(s.disclosed!==null)continue;
        const dest=parts[Number(bit(z,1-s.role))];
        for(const x of Z){
          const mass=step.prior[k][z]*mean[x];
          for(const y of Z)dest[x][y]+=mass*kernel[x][y];
        }
      }
      return out;
    });
    bridge=next;
    if(s.disclosed!==null)continue;
    for(const x of Z)for(const y of Z)
      if(Math.abs(parts[0][x][y]+parts[1][x][y]-law[x][y])>tol)throw Error('inconsistent smoothing');
    const alternatives=parts.map(m=>twoDateValues(m).slice(0,2));
    const archive=sum(alternatives.map(v=>Math.max(...v)))-price;
    const probability=sum(parts[1].map(sum));
    if(!Number.isFinite(archive) || archive>upper+tol || archive<baseline-price-tol)
      throw Error('invalid archive comparison');
    offers.push({index:i,role:1-s.role,probability,value:archive,
      first:alternatives.map(v=>Number(v[1]>v[0])),continuation:parts.map(nextRole)});
  }
  const best=offers.length?Math.max(...offers.map(q=>q.value)):null;
  return {version:'history-value.v1' as const,unit:'work-credit' as const,price,horizon:2,
    law,values,baseline,live,upper,best,offers,excluded:upper<outside-tol};
}

/** One shared read, no second-date reads. Unqueried streams retain their
 * best direct action. Compare incremental values in the same unit. */
export function allocateHistory(prior:TransitionPrior,streams:Sample[][]){
  if(!Array.isArray(streams) || !streams.length || streams.length>8 ||
    !Array.from(streams).every(s=>Array.isArray(s)&&s.length===streams[0].length))
    throw Error('invalid history allocation');
  const proposals=Array.from(streams,s=>historyValue(prior,s));
  const baseline=sum(proposals.map(p=>p.baseline));
  const live=Math.max(...proposals.map(p=>p.live-p.baseline));
  const ideal=Math.max(...proposals.map(p=>p.upper-p.baseline));
  const archives=proposals.flatMap((p,j)=>p.offers.map(q=>({stream:j,index:q.index,role:q.role,
    first:q.first,continuation:q.continuation,gain:q.value-p.baseline})));
  const archive=archives.length?Math.max(...archives.map(q=>q.gain)):null;
  const choice=archive!==null && archive>Math.max(0,live)+tol?'archive':live>tol?'live':'direct';
  const question=choice==='archive'?archives.find(q=>q.gain>=archive!-tol)!:null;
  const selected=choice==='live'?proposals.findIndex(p=>p.live-p.baseline>=live-tol):null;
  const actions=proposals.map((p,j)=>selected===j?2+Number(p.values[3]>p.values[2]+tol):
    Number(p.values[1]>p.values[0]+tol));
  return {baseline,live,ideal,archive,choice,question,selected,actions,proposals,
    excluded:ideal<Math.max(0,live)-tol};
}
