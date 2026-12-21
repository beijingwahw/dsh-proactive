import { FILE_INFORMATION_COST as price } from './file-change-contract.js';
import { TransitionMemory } from './file-inspection-transition.js';
import { twoDateValues } from './file-inspection-history-value.js';
import { planTiming, reserveValue } from './file-inspection-timing.js';
import type { TransitionPrior } from './file-inspection-transition-trial.js';
import type { inspectionSample } from './file-inspection-design.js';

type Sample=ReturnType<typeof inspectionSample>;
type Mode='flex'|'opening';
const sum=(x:number[])=>x.reduce((s,v)=>s+v,0);
const tol=1e-10;
const guard=1e-8;

/** Amortize the value of revealing the Markov boundary. Conditional on a
 * component and yesterday's joint truth, the best remaining direct policy
 * depends only on the transition kernel. No history lookup is needed. */
export class BoundedTiming {
  private readonly model:TransitionPrior;
  private readonly payoff:number[][];
  constructor(prior:TransitionPrior){
    if(!Array.isArray(prior?.cells)||!prior.cells.length||prior.cells.length>512)
      throw Error('invalid timing prior');
    this.model=structuredClone(prior);
    const {cells,chains}=this.model;
    new TransitionMemory(cells,chains);
    this.payoff=cells.map(q=>[q,q,q,q]).concat(chains).map(kernel=>
      kernel.map(row=>{
        const law=row.map((p,z)=>kernel[z].map(x=>p*x));
        const v=twoDateValues(law);
        return Math.max(v[0],v[1]);
      }));
  }

  private project(history:Sample[]){
    const m=new TransitionMemory(this.model.cells,this.model.chains);
    for(let i=0;i<history.length-1;i++)m.advance(history[i]);
    const last=history[history.length-1],before=m.snapshot();
    m.advance(last);
    let numerator=0,denom=0;
    for(const [k,row] of before.entries())for(const [z,p] of row.entries()){
      if(Boolean(z&(2>>last.role))!==last.hit||
         last.disclosed!==null&&Boolean(z&(2>>(1-last.role)))!==last.disclosed)continue;
      numerator+=p*this.payoff[k][z];
      denom+=p;
    }
    const law=m.project(),v=twoDateValues(law);
    const base=Math.max(v[0],v[1]);
    const bound=numerator/denom-price-base;
    if(!Number.isFinite(bound)||bound < -price-guard)throw Error('invalid information bound');
    return {law,base,v,bound,live:Math.max(v[2],v[3])-base,
      queries:history.filter(s=>s.disclosed===null).length};
  }

  plan(streams:Sample[][],mode:Mode){
    if(!['flex','opening'].includes(mode)||!Array.isArray(streams)||!streams.length||streams.length>8||
        !Array.from(streams).every(s=>Array.isArray(s)&&s.length>0&&s.length<96&&s.length===streams[0].length))
      throw Error('invalid bounded timing input');
    const prices=Array.from(streams,s=>this.project(s));
    const laws=prices.map(p=>p.law);
    const wait=reserveValue(laws);
    const baseline=sum(prices.map(p=>p.base));
    const live=Math.max(...prices.map(p=>p.live));
    const reserve=wait.value-baseline;
    const bound=Math.max(...prices.map(p=>p.bound));
    const outside=Math.max(0,live,mode==='flex'?reserve:0);
    const margin=outside-bound;
    const certificate={version:'boundary-value.v1' as const,queries:sum(prices.map(p=>p.queries)),
      bound,outside,margin,skipped:margin>guard};
    if(!certificate.skipped)return {certificate,plan:planTiming(this.model,streams,mode)};
    const choice=mode==='flex'&&reserve>Math.max(0,live)+tol?'wait':live>tol?'live':'direct';
    const actions=choice==='wait'?wait.actions:prices.map(({v})=>Number(v[1]>v[0]+tol));
    if(choice==='live'){
      const j=prices.findIndex(p=>p.live>=live-tol),v=prices[j].v;
      actions[j]=2+Number(v[3]>v[2]+tol);
    }
    const plan:ReturnType<typeof planTiming>={version:'inspection-timing.v1',mode,choice,request:null,
      actions,laws,alternatives:{baseline,live,reserve,ideal:bound,archive:null}};
    return {certificate,plan};
  }
}
