import type {Policy} from '../policy/policy-types.js';
import {goalPolicyFingerprint} from '../policy/goal-evidence.js';
import type {FileChangeDomain} from './file-change-domain.js';
import type {FileInformationPolicy} from './file-information-policy.js';

/** Explicit host binding between an evolver version and the executable file
 * program. It is copied once, rejects reused identities, and queries the real
 * domain after activation. It never treats a callback return as effect evidence. */
export function bindFilePolicyDeployment(domain:FileChangeDomain,programs:ReadonlyArray<{policy:Policy;information:FileInformationPolicy}>){
  if(!Array.isArray(programs)||!programs.length||programs.length>256)throw new Error('invalid file policy programs');
  const bindings=new Map<string,{fingerprint:string;information:FileInformationPolicy;definitionHash:string}>();
  for(const program of programs){
    const policy=structuredClone(program.policy),description=domain.describeInformationPolicy(program.information);
    if(!policy.id||bindings.has(policy.id))throw new Error('duplicate file program version');
    bindings.set(policy.id,{fingerprint:goalPolicyFingerprint(policy),...description});
  }
  const initial=domain.currentInformationPolicy(),bound=bindings.get(initial.id);
  if(!bound||bound.definitionHash!==initial.definitionHash)throw new Error('active domain is not a registered policy program');
  return {
    deploymentSetIdempotent: true,
    onDeploy(policy:Policy){
      const binding=bindings.get(policy.id);
      if(!binding||binding.fingerprint!==goalPolicyFingerprint(policy))throw new Error('policy differs from its registered executable file program');
      const previous=domain.currentInformationPolicy();
      const actual=domain.activateInformationPolicy({id:policy.id,information:binding.information,expectedPreviousId:previous.id});
      if(actual.id!==policy.id||actual.definitionHash!==binding.definitionHash||actual.status!=='active')throw new Error('file policy activation not confirmed');
    },
    deploymentState(){const actual=domain.currentInformationPolicy(),binding=bindings.get(actual.id);return {id:actual.id,confirmed:actual.status==='active'&&binding?.definitionHash===actual.definitionHash};},
  };
}
