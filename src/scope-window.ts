import {forecastLaggedPair,type FilePairModel,type PreviousFileWindow} from './scope-history-pair.js';
import {isDeepStrictEqual} from 'node:util';
import {cloneSnapshotJson,snapshotObject,snapshotArray,snapshotString,snapshotNumber,invalidSnapshot} from './runtime/persisted-state-validation.js';

export interface ScopeWindowEvidence {
  id:string;context:string;windowStart:number;windowEnd:number;observedAt:number;changes:Record<string,boolean>;
}
export interface ScopePairForecast {
  version:'joint-pair.v1'; scopes:readonly string[]; counts:number[]; windowIds:string[];
}
export interface ScopeWindowSnapshot {version:'scope-window.v1';records:ScopeWindowEvidence[]}
const capacity=256,recent=32;
function name(value:unknown,label:string){const s=snapshotString(value,label,256,{nonempty:true,singleLine:true});if(['__proto__','prototype','constructor'].includes(s))invalidSnapshot('reserved window key');return s;}
function time(value:unknown,label:string){return snapshotNumber(value,label,{min:0,max:Number.MAX_SAFE_INTEGER,integer:true});}
function validate(value:unknown):ScopeWindowEvidence{
  const r=snapshotObject(cloneSnapshotJson(value,'scopeWindow',{maxBytes:65536,maxDepth:4}),'scopeWindow',['id','context','windowStart','windowEnd','observedAt','changes']);
  const id=name(r.id,'id'),context=name(r.context,'context'),windowStart=time(r.windowStart,'windowStart'),windowEnd=time(r.windowEnd,'windowEnd'),observedAt=time(r.observedAt,'observedAt');
  if(windowEnd<=windowStart||observedAt<windowEnd)invalidSnapshot('window evidence precedes completion');
  if(!r.changes||typeof r.changes!=='object'||Array.isArray(r.changes))invalidSnapshot('missing observed scope labels');
  const entries=Object.entries(r.changes);if(entries.length<1||entries.length>32)invalidSnapshot('invalid observed scope count');
  const changes:Record<string,boolean>={};for(const [key,label] of entries){name(key,'scope');if(typeof label!=='boolean')invalidSnapshot('unknown scope exposure is not a negative label');changes[key]=label;}
  return {id,context,windowStart,windowEnd,observedAt,changes};
}
/** Conditional-on-task exposure model, distinct from calendar arrival intensity.
 * Beta(1,1) posterior predictive over the latest 32 matching known exposures.
 * Full identities are retained up to a declared capacity; recent-window pruning
 * never permits duplicate evidence to count again. No confidence guarantee. */
export class ScopeWindowModel {
  private records:ScopeWindowEvidence[]=[];
  observe(input:ScopeWindowEvidence){
    const r=validate(input),prior=this.records.find(x=>x.id===r.id);
    if(prior){if(!isDeepStrictEqual(prior,r))throw new Error('window evidence identity conflict');return;}
    if(this.records.length>=capacity)throw new Error('window evidence capacity reached; archive before creating a new model');
    this.records.push(r);
  }
  forecast(context:string,scopes:readonly string[],horizonMs:number,at:number,jointModel?:FilePairModel,previous?:PreviousFileWindow|null,shuffle=false){
    name(context,'context');time(at,'prediction time');if(!Number.isSafeInteger(horizonMs)||horizonMs<=0)throw new Error('invalid window duration');
    if(scopes.length<1||scopes.length>32||new Set(scopes).size!==scopes.length)throw new Error('invalid forecast scopes');scopes.forEach(s=>name(s,'scope'));
    const contexts=jointModel==='lagged-pair.v1'?new Set(['quiet','active','unavailable'].map(k=>context+'/'+k)):new Set([context]);
    const eligible=this.records.filter(r=>contexts.has(r.context)&&r.windowEnd-r.windowStart===horizonMs&&r.observedAt<=at)
      .sort((a,b)=>a.windowEnd-b.windowEnd||a.observedAt-b.observedAt||a.id.localeCompare(b.id));
    const predictions:Record<string,number>={},samples:Record<string,number>={};
    if(jointModel!==undefined){
      if(!['joint-pair.v1','lagged-pair.v1'].includes(jointModel)||scopes.length!==2)throw Error('joint forecast requires two distinct scopes');
      const [first,second]=scopes;
      const rows=eligible.filter(r=>Object.hasOwn(r.changes,first)&&Object.hasOwn(r.changes,second)).slice(-recent);
      if(jointModel==='lagged-pair.v1'){
        const joint=forecastLaggedPair(context,scopes,rows,at,previous,shuffle);
        const [,one,two,three]=joint.probabilities;
        predictions[first]=two+three;predictions[second]=one+three;samples[first]=samples[second]=rows.length;
        return {context,horizonMs,at,priorAlpha:1,priorBeta:1,maxRecent:recent,predictions,samples,joint};
      }
      const counts=[0,0,0,0];
      for(const row of rows)counts[2*Number(row.changes[first])+Number(row.changes[second])]++;
      predictions[first]=(counts[2]+counts[3]+1)/(rows.length+2);
      predictions[second]=(counts[1]+counts[3]+1)/(rows.length+2);
      samples[first]=samples[second]=rows.length;
      const joint:ScopePairForecast={version:jointModel,scopes:[...scopes],counts,windowIds:rows.map(r=>r.id)};
      return {context,horizonMs,at,priorAlpha:1,priorBeta:1,maxRecent:recent,predictions,samples,joint};
    }
    for(const scope of scopes){const rows=eligible.filter(r=>Object.hasOwn(r.changes,scope)).slice(-recent);samples[scope]=rows.length;predictions[scope]=(1+rows.filter(r=>r.changes[scope]).length)/(2+rows.length);}
    return {context,horizonMs,at,priorAlpha:1,priorBeta:1,maxRecent:recent,predictions,samples};
  }
  serialize():ScopeWindowSnapshot{return {version:'scope-window.v1',records:structuredClone(this.records)};}
  deserialize(input:ScopeWindowSnapshot){
    const root=snapshotObject(cloneSnapshotJson(input,'scopeWindows',{maxBytes:524288,maxNodes:16000,maxDepth:6}),'scopeWindows',['version','records']);
    if(root.version!=='scope-window.v1')invalidSnapshot('unknown window evidence version');
    const candidate=new ScopeWindowModel();for(const value of snapshotArray(root.records,'window records',capacity)){const r=validate(value);if(candidate.records.some(x=>x.id===r.id))invalidSnapshot('duplicate window evidence');candidate.observe(r);}
    this.records=candidate.records;
  }
}
