import { SKIP_REVIEW } from './selective-release-review.js';
import {lagInformation, type lagForecast} from './release-review-lag.js';

const week = 604_800_000;
const sunday = Date.UTC(1970, 0, 4);
const historyWeeks = 24;
const epsilon = 1e-12;

export const reviewAllocationModes = ['arrival','opportunity','evidence','delivery','delivery-prior','delivery-major',
  'delivery-lag','delivery-lag-info','delivery-lag-probe','delivery-pin','delivery-pin-probe'] as const;

export interface ReviewBudget {
  periodWeeks: number;
  maxReads: number;
  allocation: typeof reviewAllocationModes[number];
}
export interface PriorOffer {
  at: number;
  id: string;
  version: string;
  chosen: string;
  predictions: Record<string, number | null>;
  compatibleBids?: boolean;
  lagSlate?: Record<string, boolean>;
}
interface PaidOutcome { consumer: string; upstream: string; hit: 0 | 1 }
interface Plan { chosen: string; reason: string; predictions: Record<string, number | null> }

export function validateReviewBudget(b: ReviewBudget): void {
  if (!b || !Number.isSafeInteger(b.periodWeeks) || b.periodWeeks < 1 || b.periodWeeks > 52 ||
      !Number.isSafeInteger(b.maxReads) || b.maxReads < 0 || b.maxReads > b.periodWeeks ||
      !reviewAllocationModes.includes(b.allocation)) throw Error('invalid release review budget');
}

export function reviewPeriod(at: number, periodWeeks: number) {
  const width = periodWeeks * week;
  const start = sunday + Math.floor((at - sunday) / width) * width;
  return {start, weeksLeft: (start + width - at) / week - 1, sampleFrom: at - historyWeeks * week};
}

// With i.i.d. future offer values, V(h,k) is the expected net from h remaining weeks and k reads.
function marginalPrices(bids: number[], horizon: number, credits: number) {
  let previous = Array<number>(credits+1).fill(0);
  let afterRead = 0;
  if (!bids.length || !credits) return {now:0, afterRead};
  for (let h=1; h<=horizon; h++) {
    if (h === horizon && credits >= 2) afterRead = previous[credits-1] - previous[credits-2];
    const next = [...previous];
    for (let k=1; k<=credits; k++) {
      next[k] = bids.reduce((sum,bid) => sum + Math.max(previous[k], bid + previous[k-1]), 0) / bids.length;
    }
    previous = next;
  }
  return {now:previous[credits]-previous[credits-1], afterRead};
}

function informationBonuses(names: string[], version: string, plan: Plan, facts: readonly PaidOutcome[],
  past: PriorOffer[], weeks: number, outsidePrice: number, bonuses: Record<string, number>): void {
  const major = version.split('.')[0];
  const last = new Map<string, PaidOutcome>();
  const counts = new Map<string, {hits:number[]; total:number[]}>();
  for (const fact of facts) {
    const prev = last.get(fact.consumer);
    last.set(fact.consumer, fact);
    if (prev && prev.upstream.split('.')[0] === major && fact.upstream.split('.')[0] === major) {
      const pair = counts.get(fact.consumer) ?? {hits:[0,0], total:[0,0]};
      pair.hits[prev.hit] += fact.hit;
      pair.total[prev.hit]++;
      counts.set(fact.consumer,pair);
    }
  }
  for (const name of names) {
    const pair = counts.get(name);
    if (!pair || pair.total.some(n=>n===0)) continue;
    const [q0,q1] = pair.hits.map((hits,i)=>(hits+1)/(pair.total[i]+2));
    const p = plan.predictions[name]!;
    const prior = (1-p)*q0 + p*q1;
    for (const offer of past) {
      if (offer.version.split('.')[0] !== major || !Object.hasOwn(offer.predictions,name)) continue;
      let outside = outsidePrice;
      for (const [other,forecast] of Object.entries(offer.predictions)) {
        if (other !== name && other !== SKIP_REVIEW && forecast !== null) outside = Math.max(outside,forecast);
      }
      bonuses[name] += Math.max(0, (1-p)*Math.max(q0,outside) + p*Math.max(q1,outside) - Math.max(prior,outside)) / weeks;
    }
  }
}

export function allocateReview(budget: ReviewBudget, at: number, firstAt: number, version: string, price: number,
  plan: Plan, facts: readonly PaidOutcome[], preceding: PriorOffer[], lag?: ReturnType<typeof lagForecast>) {
  const {start,weeksLeft,sampleFrom} = reviewPeriod(at,budget.periodWeeks);
  const reserved = preceding.filter(r=>r.at>=start && r.chosen!==SKIP_REVIEW).length;
  const available = Math.max(0,budget.maxReads-reserved);
  const recent = preceding.filter(r=>r.at>=sampleFrom);
  const past = recent.filter(r=>r.compatibleBids!==false);
  const excludedBids = recent.filter(r=>r.compatibleBids===false).map(r=>r.id);
  const sampleWeeks = (at-Math.max(firstAt,sampleFrom))/week - excludedBids.length;
  const bids = past.map(r=>Math.max(0,...Object.values(r.predictions).map(p=>(p??0)-price)));
  while (bids.length<sampleWeeks) bids.push(0);
  const shadow = marginalPrices(bids,weeksLeft,available);
  const names = Object.keys(plan.predictions).filter(n=>n!==SKIP_REVIEW).sort();
  const bonuses: Record<string, number> = Object.fromEntries(names.map(name=>[name,0]));
  if (budget.allocation==='evidence' && available>=2 && weeksLeft>0 && sampleWeeks>0)
    informationBonuses(names,version,plan,facts,past,sampleWeeks,price+shadow.afterRead,bonuses);
  let information;
  if (budget.allocation === 'delivery-lag-info') {
    if (!lag) throw Error('missing paid lag forecast');
    const slates = recent.map(r => {
      if (!r.lagSlate) throw Error('missing public release slate');
      return r.lagSlate;
    });
    information = lagInformation(lag, plan.predictions, price + shadow.afterRead, available, weeksLeft,
      (at - Math.max(firstAt, sampleFrom)) / week, slates);
    Object.assign(bonuses, information.bonuses);
  }
  let {chosen,reason} = plan;
  if (!available) { chosen=SKIP_REVIEW; reason='period-budget-exhausted'; }
  else if (budget.allocation!=='arrival' && (reason==='price' || reason==='positive-margin')) {
    const value = (n:string) => plan.predictions[n]! - price + bonuses[n];
    const best = names.reduce((a,b)=>value(b)>value(a)+epsilon ? b : a);
    const bid = value(best);
    chosen = bid>epsilon && bid+epsilon>=shadow.now ? best : SKIP_REVIEW;
    if (chosen!==plan.chosen) reason=chosen===SKIP_REVIEW ? 'reserve-for-later' : 'decision-information-value';
  }
  return {chosen,reason,...(information ? {information} : {}),allocation:{...budget,periodStart:start,weeksLeft,reserved,available,sampleWeeks,
    ...(excludedBids.length ? {excludedBids} : {}),
    sources:past.map(r=>r.id), marginalCost:shadow.now, nextMarginalCost:shadow.afterRead, bonuses,
    baseChoice:plan.chosen,baseReason:plan.reason}};
}
