import {isDeepStrictEqual as equal} from 'node:util';
export type FileActionSampling='epsilon-uniform-48.v1';
export interface FileActionEntropyIdentity {method:'host-uniform-48.v1';sourceId:string}
export interface FileActionRandomization {method:'crypto-uniform-48'|'host-uniform-48.v1';sourceId?:string;stage:'prior'|'action';numerator:number}
export const FILE_ACTION_GRID=2**48;
export function validateFileActionDraw(n:number){if(!Number.isSafeInteger(n)||n<0||n>=FILE_ACTION_GRID)throw new Error('invalid original action draw');}
export function readFileActionDraw(value:unknown,identity:FileActionEntropyIdentity|undefined,stage:'prior'|'action'):FileActionRandomization{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('missing original action randomization');
  const v=value as FileActionRandomization;
  if(!equal(Object.keys(v).sort(),identity?['method','numerator','sourceId','stage']:['method','numerator','stage'])
    ||v.method!==(identity?.method??'crypto-uniform-48')||v.stage!==stage||identity&&v.sourceId!==identity.sourceId)throw new Error('action randomization identity or stage mismatch');
  validateFileActionDraw(v.numerator);return {...v};
}
/** Integer interval law. Exploration is 1/10; the preferred arm gets 9/10.
 * Floors apply to rational cumulative weights, not approximate floating sums.
 * Probabilities are exact binary fractions of the grid's uniform cells. */
export function fileActionDistribution(scopes:readonly string[],preferred:string){
  if(scopes.length<2||scopes.length>16||new Set(scopes).size!==scopes.length||!scopes.includes(preferred))throw new Error('invalid action candidates');
  const grid=BigInt(FILE_ACTION_GRID),denominator=10n*BigInt(scopes.length),thresholds:Record<string,number>={},probabilities:Record<string,number>={};let cumulative=0n,previous=0;
  for(const scope of scopes){cumulative+=scope===preferred?9n*BigInt(scopes.length)+1n:1n;const upper=Number(cumulative*grid/denominator);thresholds[scope]=upper;probabilities[scope]=(upper-previous)/FILE_ACTION_GRID;previous=upper;}
  return {probabilities,actionDistribution:{version:'epsilon-uniform-48.v1' as const,grid:FILE_ACTION_GRID,preferred,thresholds}};
}
export function sampleFileAction(scopes:readonly string[],preferred:string,numerator:number,unchangedPolicy?:Record<string,number>){
  validateFileActionDraw(numerator);
  if(unchangedPolicy){if(!equal(Object.keys(unchangedPolicy),scopes))throw new Error('invalid unchanged action candidates');preferred=scopes.reduce((a,b)=>unchangedPolicy[b]>unchangedPolicy[a]?b:a);}
  const distribution=fileActionDistribution(scopes,preferred);
  if(unchangedPolicy&&!equal(unchangedPolicy,distribution.probabilities))throw new Error('unchanged action law is not the exact registered distribution');
  const chosen=scopes.find(s=>numerator<distribution.actionDistribution.thresholds[s])!;
  return {...distribution,chosen};
}
