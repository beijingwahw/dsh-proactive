import {isDeepStrictEqual as equal} from 'node:util';

/** Frozen host estimates, not measured charges, statistical bounds or a license
 * to exceed the external resource budget. Each row covers one complete pair. */
export interface FileFiniteProcessCostProfile {
  version:'file-finite-process-cost.v1';id:string;revision:number;tenantId:string;
  fittedAt:number;validUntil:number;
  source:{kind:'host-estimate';evidenceIds:string[]};
  scope:'pair-processing-excluding-domain-tariff';rates:{cpuMs:.001;wallMs:.0001};
  contexts:Record<string,Record<string,{cpuMs:number;wallMs:number}>>;
}
const insist=(x:unknown,m:string)=>{if(!x)throw Error('finite process cost profile: '+m);};
const keys=(x:object,names:string[])=>x&&typeof x==='object'&&!Array.isArray(x)&&equal(Object.keys(x).sort(),[...names].sort());
const id=(x:unknown)=>typeof x==='string'&&/^[a-zA-Z0-9._/-]{1,128}$/.test(x);
export function validateFileFiniteProcessCostProfile(p:FileFiniteProcessCostProfile,scopes:readonly string[]):void {
  insist(keys(p,['version','id','revision','tenantId','fittedAt','validUntil','source','scope','rates','contexts'])&&p.version==='file-finite-process-cost.v1','definition');
  insist(id(p.id)&&id(p.tenantId)&&Number.isSafeInteger(p.revision)&&p.revision>0,'identity');
  insist(Number.isSafeInteger(p.fittedAt)&&p.fittedAt>=0&&Number.isSafeInteger(p.validUntil)&&p.validUntil>p.fittedAt,'validity');
  insist(keys(p.source,['kind','evidenceIds'])&&p.source.kind==='host-estimate'&&Array.isArray(p.source.evidenceIds)&&p.source.evidenceIds.length>0&&p.source.evidenceIds.length<=64
    &&p.source.evidenceIds.every(id)&&new Set(p.source.evidenceIds).size===p.source.evidenceIds.length,'original evidence references');
  insist(p.scope==='pair-processing-excluding-domain-tariff'&&equal(p.rates,{cpuMs:.001,wallMs:.0001}),'scope or units');
  insist(p.contexts&&typeof p.contexts==='object'&&!Array.isArray(p.contexts)&&Object.keys(p.contexts).length>0&&Object.keys(p.contexts).length<=8,'contexts');
  for(const [context,row]of Object.entries(p.contexts)){
    insist(id(context)&&keys(row,['none',...scopes.map(s=>'inspect:'+s)]),'complete branch costs');
    for(const cost of Object.values(row))insist(keys(cost,['cpuMs','wallMs'])&&[cost.cpuMs,cost.wallMs].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1e9),'nonnegative finite resource forecast');
  }
}
export function fileFiniteProcessCosts(p:FileFiniteProcessCostProfile,contexts:readonly string[]):Record<string,number>[] {
  return contexts.map(context=>{
    insist(Object.hasOwn(p.contexts,context),'missing context');
    return Object.fromEntries(Object.entries(p.contexts[context]).map(([key,c])=>[key,c.cpuMs*p.rates.cpuMs+c.wallMs*p.rates.wallMs]));
  });
}
