// Synthetic known-MDP fixtures only: enumerate the entire finite support BEFORE
// sampling. These are population contribution bounds, never empirical min/max.
const cache=new WeakMap();
export function finiteEpisodes(env){
 if(cache.has(env))return cache.get(env);
 const episodes=[];
 function visit(states,actions,rewards){
  if(actions.length===env.horizon){episodes.push({states,actions,rewards});if(episodes.length>100000)throw Error('finite fixture support too large');return;}
  const s=states.at(-1);
  for(let a=0;a<env.numActions;a++)for(const next of env.transitions(s,a))if(next.prob>0)visit([...states,next.state],[...actions,a],[...rewards,env.reward(s,a,next.state)]);
 }
 visit([env.startState],[],[]);cache.set(env,episodes);return episodes;
}
export function finiteBounds(env,contribution){
 let lower=Infinity,upper=-Infinity;
 for(const e of finiteEpisodes(env)){const x=contribution(e);if(!Number.isFinite(x))throw Error('nonfinite fixture contribution');lower=Math.min(lower,x);upper=Math.max(upper,x);}
 // Numerical padding is fixed, independent of evaluation samples.
 return {lower:lower-1e-10,upper:upper+1e-10};
}
