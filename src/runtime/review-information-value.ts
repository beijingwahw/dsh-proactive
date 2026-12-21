import {SKIP_REVIEW} from './selective-release-review.js';

export type InformationReviewArm = 'acquire' | 'myopic' | 'frozen' | 'reset' | 'shuffled' | 'erased' | 'always' | 'never' | 'frequency';
type Bit = 0 | 1;
interface Window {
  index: number;
  version: string;
  remaining: number;
  evaluation: boolean;
  candidates: {name: string; version: string}[];
}
interface PaidLabel {
  consumer: string;
  context: string;
  receipt: string;
  label: Bit | null;
  evaluation: boolean;
}
export interface ReviewHistory {
  weeks: {index: number; contexts: Record<string,string>}[];
  paid: PaidLabel[];
}
interface ReadResult { receipt: string | null; chosen: string | null; label: Bit | null }

function contextOf(upstream: string, consumer: string): string {
  return upstream.split('.')[0]+'/'+consumer.split('.').slice(0,2).join('.');
}

export function appendReviewWeek(history: ReviewHistory, w: Window, result: ReadResult): ReviewHistory {
  if (w.index !== history.weeks.length) throw new Error('review calendar out of order');
  const contexts=Object.fromEntries(w.candidates.map(c => [c.name,contextOf(w.version,c.version)]));
  const {chosen,receipt,label}=result;
  let paid=history.paid;
  if (chosen !== null && chosen !== SKIP_REVIEW) {
    if (!Object.hasOwn(contexts,chosen) || !receipt || (label!==0 && label!==1) || paid.some(row => row.receipt===receipt))
      throw new Error('invalid paid verdict');
    paid=[...paid,{consumer:chosen,context:contexts[chosen],receipt,label,evaluation:w.evaluation}];
  } else if (label!==null || (chosen===null ? w.candidates.length!==0 || receipt!==null : !receipt || w.candidates.length===0)) {
    throw new Error('invalid unexecuted review');
  }
  return {weeks:[...history.weeks,{index:w.index,contexts}],paid};
}

/** Keep public exposure and its original identity while removing only the selected outcome. */
export function withholdPaidLabel(history: ReviewHistory, receipt: string): ReviewHistory {
  if (!history.paid.some(r => r.receipt===receipt)) throw new Error('unknown paid observation');
  return {weeks:history.weeks,paid:history.paid.map(r => r.receipt===receipt ? {...r,label:null} : r)};
}

export function planInformationReview(w: Window, history: ReviewHistory, arm: InformationReviewArm, price: number) {
  if (w.index!==history.weeks.length || !Number.isSafeInteger(w.remaining) || w.remaining<1 || !Number.isFinite(price) || price<0)
    throw new Error('invalid review calendar or cost');
  const names=w.candidates.map(c=>c.name);
  if (!names.length || names.includes(SKIP_REVIEW) || new Set(names).size!==names.length) throw new Error('invalid review choices');
  const samples=arm==='erased' || arm==='reset' ? [] : history.paid.filter(r =>
    r.label!==null && ((arm!=='frozen' && arm!=='frequency') || !r.evaluation));
  const begin=samples.findIndex(r=>r.evaluation);
  const evidence=samples.map((slot,i)=>{
    const offset=i-begin,block=i-offset%4;
    const shuffle=arm==='shuffled' && begin>=0 && offset>=0 && block+4<=samples.length;
    return {slot,source:samples[shuffle ? block+3-offset%4 : i]};
  });
  const statistics: Record<string,{context:string;changed:boolean;p:number;futureVisits:number;futureGain:number;
    score:number;origins:string[];slots:string[]}>={};
  const recent=history.weeks.slice(-24);
  const previous=Object.assign({} as Record<string,string>,...history.weeks.map(week=>week.contexts));
  const predictions: Record<string,number|null>={[SKIP_REVIEW]:0};
  const margin=(p:number)=>Math.max(0,p-price);
  let top='',least='',lowest=Infinity;
  for (const c of [...w.candidates].sort((a,b)=>a.name<b.name?-1:1)) {
    const name=c.name,context=contextOf(w.version,c.version);
    const changed=Object.hasOwn(previous,name) && previous[name]!==context;
    const rows=evidence.filter(e=>e.slot.consumer===name);
    let priorHits=1,priorMass=2,localHits=0,localMass=0;
    for (const {slot,source} of rows) {
      if (slot.context===context) { localMass++; localHits+=source.label!; }
      else { priorMass++; priorHits+=source.label!; }
    }
    const mass=localMass+(arm==='frequency'?priorMass:2);
    const hits=localHits+(arm==='frequency'?priorHits:2*priorHits/priorMass);
    const p=hits/mass;
    const visits=recent.reduce((n,week)=>n+Number(Object.hasOwn(week.contexts,name)),0);
    const futureVisits=Math.min(12,w.remaining-1)*(1+visits)/(2+recent.length);
    const futureGain=futureVisits*Math.max(0,p*margin((hits+1)/(mass+1))+(1-p)*margin(hits/(mass+1))-margin(p));
    const lookahead=changed && ['acquire','frozen','reset','erased','shuffled'].includes(arm);
    const score=p-price+(lookahead?futureGain:0);
    statistics[name]={context,changed,p,futureVisits,futureGain,score,
      origins:rows.map(e=>e.source.receipt),slots:rows.map(e=>e.slot.receipt)};
    predictions[name]=arm==='always'||arm==='never'?null:p;
    const purchases=history.paid.filter(row=>row.consumer===name).length;
    if (purchases<lowest) { least=name;lowest=purchases; }
    if (!top || score>statistics[top].score+1e-12) top=name;
  }
  let chosen=statistics[top].score>1e-12?top:SKIP_REVIEW;
  if (!w.evaluation) chosen=least;
  else if (arm==='never') chosen=SKIP_REVIEW;
  else if (arm==='always') chosen=Object.keys(statistics)[0];
  return {chosen,statistics,predictions};
}
