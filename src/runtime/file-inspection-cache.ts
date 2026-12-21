import {isDeepStrictEqual as equal} from 'node:util';
import {fileDigest,acceptsFileConfiguration} from './file-change-contract.js';

export interface FileInspectionCacheConfig {
  version:'file-inspection-cache.v1';mode:'reuse'|'bypass';maxEntries:number;maxAgeMs:number;
}
interface Source {taskId:string;decisionId:string;operationId:string;acquiredAt:number;expiresAt:number}
export interface FileInspectionCacheReceipt {
  version:'file-inspection-cache-receipt.v1';mode:'reuse'|'bypass';validator:'bounded-config.v1';
  tenantId:string;scope:string;digest:string;accepted:boolean;disposition:'hit'|'miss';source:Source;
  guard:{method:'bounded-full-byte-read.v1';at:number;bytesRead:number};
}
interface Entry {key:string;scope:string;digest:string;accepted:boolean;source:Source}
export interface FileInspectionCacheSnapshot {
  version:'file-inspection-cache-state.v1';entries:Entry[];appliedOperationIds:string[];hits:number;misses:number;guardBytes:number;
}
export interface FileInspectionCacheInput {taskId:string;decisionId:string;operationId:string;scope:string;at:number;bytes:string}
const insist=(x:unknown,m:string)=>{if(!x)throw Error('file inspection cache: '+m);};

/** Memoizes only the deterministic schema predicate. Every use still needs a
 * fresh bounded byte read. No mtime trust, query discount, goal reuse, or TTL
 * renewal on hits. State is rebuilt from original inspection receipts. */
export class FileInspectionCache {
  private readonly config:FileInspectionCacheConfig;
  private entries:Entry[]=[];
  private applied=new Map<string,{taskId:string; decisionId:string; receipt:FileInspectionCacheReceipt}>();
  private hits=0;private misses=0;private guardBytes=0;
  constructor(private readonly tenantId:string,private readonly scopes:readonly string[],config:FileInspectionCacheConfig){
    insist(config&&equal(Object.keys(config).sort(),['maxAgeMs','maxEntries','mode','version'])&&config.version==='file-inspection-cache.v1'
      &&['reuse','bypass'].includes(config.mode)&&Number.isSafeInteger(config.maxEntries)&&config.maxEntries>=1&&config.maxEntries<=128
      &&Number.isSafeInteger(config.maxAgeMs)&&config.maxAgeMs>=1&&config.maxAgeMs<=86400000,'invalid configuration');
    this.config=structuredClone(config);
  }
  prepare(input:FileInspectionCacheInput):FileInspectionCacheReceipt {
    insist(this.scopes.includes(input.scope)&&Number.isSafeInteger(input.at)&&input.at>=0&&Number.isSafeInteger(input.at+this.config.maxAgeMs)
      &&[input.taskId,input.decisionId,input.operationId].every(x=>typeof x==='string'&&x.length>0&&x.length<=256),'invalid observation identity or time');
    const digest=fileDigest(input.bytes),key=JSON.stringify([this.tenantId,input.scope,'bounded-config.v1',digest]);
    const entry=this.config.mode==='reuse'?this.entries.find(e=>e.key===key&&input.at>=e.source.acquiredAt&&input.at<=e.source.expiresAt):undefined;
    return {version:'file-inspection-cache-receipt.v1',mode:this.config.mode,validator:'bounded-config.v1',tenantId:this.tenantId,scope:input.scope,digest,
      accepted:entry?.accepted??acceptsFileConfiguration(input.bytes),disposition:entry?'hit':'miss',source:entry?structuredClone(entry.source):{
        taskId:input.taskId,decisionId:input.decisionId,operationId:input.operationId,acquiredAt:input.at,expiresAt:input.at+this.config.maxAgeMs},
      guard:{method:'bounded-full-byte-read.v1',at:input.at,bytesRead:Buffer.from(input.bytes,'base64').length}};
  }
  validate(input:FileInspectionCacheInput,receipt:FileInspectionCacheReceipt):void {
    const previous=this.applied.get(input.operationId);
    if(previous){
      insist(previous.taskId===input.taskId && previous.decisionId===input.decisionId
        && previous.receipt.scope===input.scope && previous.receipt.guard.at===input.at
        && previous.receipt.digest===fileDigest(input.bytes) && equal(previous.receipt,receipt),
        'conflicting duplicate observation');
      return;
    }
    insist(equal(receipt,this.prepare(input)),'receipt contradicts acquired bytes, original source, or cache history');
  }
  commit(input:FileInspectionCacheInput,receipt:FileInspectionCacheReceipt):void {
    this.validate(input,receipt);
    if(this.applied.has(input.operationId))return;
    insist(this.applied.size<128,'bounded observation history exhausted');
    const stored=structuredClone(receipt);
    this.entries=this.entries.filter(e=>e.source.expiresAt>=input.at);
    if(receipt.disposition==='miss'&&this.config.mode==='reuse'){
      const key=JSON.stringify([this.tenantId,input.scope,'bounded-config.v1',receipt.digest]);
      this.entries=this.entries.filter(e=>e.key!==key);
      this.entries.push({key,scope:input.scope,digest:receipt.digest,accepted:receipt.accepted,source:stored.source});
      this.entries=this.entries.slice(-this.config.maxEntries);
    }
    this.applied.set(input.operationId,{taskId:input.taskId,decisionId:input.decisionId,receipt:stored});
    this[receipt.disposition==='hit'?'hits':'misses']++;this.guardBytes+=receipt.guard.bytesRead;
  }
  snapshot():FileInspectionCacheSnapshot {return structuredClone({version:'file-inspection-cache-state.v1',entries:this.entries,appliedOperationIds:[...this.applied.keys()],hits:this.hits,misses:this.misses,guardBytes:this.guardBytes});}
}
