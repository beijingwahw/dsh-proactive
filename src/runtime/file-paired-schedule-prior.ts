import type { DirectionPrior } from './file-paired-direction.js';

// A finite mixture cannot assign more probability to an event than any of
// its components. Add two rare, reversible near-consensus hypotheses to
// the original 51 mirrored tables, without changing the base archive.
export function withConsensusRegimes(prior:DirectionPrior):DirectionPrior {
  if(!prior||prior.hazard!==0||!Array.isArray(prior.cells)||prior.cells.length!==102||
     !/^[a-f0-9]{64}$/.test(prior.corpus)||!Array.from(prior.cells).every((row,i)=>
       Array.isArray(row)&&row.length===4&&Array.from(row).every((x,z)=>
         Number.isSafeInteger(x*32)&&x>0&&x===prior.cells[i^1]?.[[0,2,1,3][z]])&&
         row.reduce((a,b)=>a+b,0)===1))throw Error('expected the mirrored stationary 28-day prior');
  const rare=1/128;
  const cells=structuredClone(prior.cells);
  cells.push([1-3*rare,rare,rare,rare],[rare,rare,rare,1-3*rare]);
  return {corpus:prior.corpus,hazard:0,cells};
}
