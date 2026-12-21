/** Explicit research controls. Acquisition is exogenous, not a learned VOI rule. */
export interface FileEvidenceIntervention {
  version:'factorial-evidence.v1';
  acquisition:'half-uniform-two-scope.v1';
  directUse:boolean;
  labelUpdates:boolean;
  transitionUpdates:boolean;
  /** Joint-target research control only; omitted means enabled. */
  goalMarginalUpdates?:false;
  experimentalPreference:'alternating'|'none';
}
export function validateFileEvidenceIntervention(c:FileEvidenceIntervention):Readonly<FileEvidenceIntervention>{
  if(!c||typeof c!=='object'||Array.isArray(c)||Object.keys(c).sort().join(',')!==(c.goalMarginalUpdates===false?'acquisition,directUse,experimentalPreference,goalMarginalUpdates,labelUpdates,transitionUpdates,version':'acquisition,directUse,experimentalPreference,labelUpdates,transitionUpdates,version')
    ||c.version!=='factorial-evidence.v1'||c.acquisition!=='half-uniform-two-scope.v1'||[c.directUse,c.labelUpdates,c.transitionUpdates].some(x=>typeof x!=='boolean')
    ||!['alternating','none'].includes(c.experimentalPreference))throw Error('invalid factorial evidence contract');
  return Object.freeze({version:c.version,acquisition:c.acquisition,directUse:c.directUse,labelUpdates:c.labelUpdates,transitionUpdates:c.transitionUpdates,experimentalPreference:c.experimentalPreference,...(c.goalMarginalUpdates===false?{goalMarginalUpdates:false as const}:{})});
}
export function factorialEvidenceDecision(c:FileEvidenceIntervention,scopes:readonly string[],numerator:number,ordinal:number,available:boolean,staticAction:boolean){
  const config=validateFileEvidenceIntervention(c);
  if(scopes.length!==2||scopes[0]===scopes[1]||!Number.isSafeInteger(numerator)||numerator<0||numerator>=2**48||!Number.isSafeInteger(ordinal)||ordinal<0)throw Error('invalid factorial evidence sampling');
  const chosenModel=!available||numerator>=2**47?'none':'inspect:'+scopes[numerator<2**46?0:1];
  return {chosenModel,behaviorProbabilities:{none:available?.5:1,...Object.fromEntries(scopes.map(s=>['inspect:'+s,available?.25:0]))},intervention:{...config,ordinal,
    experimentalPreferenceScheduled:!staticAction&&config.experimentalPreference==='alternating'&&ordinal%2===0,
    evidenceValueTarget:'reference-myopic-policy' as const,longTermGainClaimed:false as const}};
}
