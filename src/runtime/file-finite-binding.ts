import {createHash} from 'node:crypto';
import type {FileChangeSnapshot} from './file-change-domain.js';

/** Attribution, not an admission certificate. The host release controller owns
 * the program/source registry; each domain verifies the actual configuration. */
export interface FileFiniteRunBinding {
  version:'file-finite-run-binding.v1';policyId:string;programDigest:string;templateDigest:string;sourceDigest:string;
  sourceCutoff:number;createdAt:number;validUntil:number;runId:string;purpose:'live'|'trial';suiteId:string|null;
}
export function finiteDigest(x:unknown):string {
  const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):v!==null&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,w])=>[k,canonical(w)])):v;
  return createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
}
export function finiteTemplate(config:FileChangeSnapshot['config']) {
  const {finiteBinding:_binding,finiteEvidence,...rest}=config;
  if(!finiteEvidence)throw Error('finite binding requires a finite policy');
  const {pairs:_pairs,...program}=finiteEvidence;
  return {...rest,finiteEvidence:program};
}
export function validateFileFiniteBinding(binding:FileFiniteRunBinding,config:FileChangeSnapshot['config']):void {
  const fail=()=>{throw Error('invalid finite run binding');};
  if(!binding||Object.keys(binding).sort().join(',')!=='createdAt,policyId,programDigest,purpose,runId,sourceCutoff,sourceDigest,suiteId,templateDigest,validUntil,version'
    ||binding.version!=='file-finite-run-binding.v1'||![binding.policyId,binding.runId].every(s=>typeof s==='string'&&/^[a-zA-Z0-9._/-]{1,128}$/.test(s))
    ||![binding.programDigest,binding.templateDigest,binding.sourceDigest].every(s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s))
    ||![binding.sourceCutoff,binding.createdAt,binding.validUntil].every(n=>Number.isSafeInteger(n)&&n>=0)||binding.createdAt<binding.sourceCutoff||binding.validUntil<=binding.createdAt
    ||!['live','trial'].includes(binding.purpose)||(binding.purpose==='trial'?typeof binding.suiteId!=='string'||!/^[a-zA-Z0-9._/-]{1,128}$/.test(binding.suiteId):binding.suiteId!==null)
    ||!['file-finite-policy.v5','file-finite-policy.v6'].includes(config.finiteEvidence?.version??'')||finiteDigest(finiteTemplate(config))!==binding.templateDigest
    ||!config.finiteEvidence!.pairs.every(p=>p.query.phase==='eval'&&p.goal.phase==='eval'&&p.query.windowStart>binding.sourceCutoff&&p.query.windowStart>=binding.createdAt&&p.goal.deadlineAt<=binding.validUntil))fail();
}
