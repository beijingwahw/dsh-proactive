import {sampleFileAction} from './file-action-sampling.js';
import {inspectionSample} from './file-inspection-design.js';
import type {AllocationFact} from './file-inspection-allocation.js';
import {FILE_INFORMATION_COST as price, VALID_CONFIG_CHANGE_CONTRACT as goal} from './file-change-contract.js';

const fee=goal.reasoning+goal.waitPerMs*goal.maxWindowMs+goal.action+goal.verification+goal.failedGoal;
const benefit=goal.benefit+goal.failedGoal;
const valid=(a:number)=>Number.isInteger(a)&&a>=0&&a<=3;

/** Fixed exogenous revision and original draw. Reuse only observed bits.
 * Even a unique reward does not imply unique feedback for the next decision.
 * Input must be from the verified file task, in that task's role order. */
export function projectPurchase(logged:number,observed:AllocationFact,target:number){
  if(!valid(logged)||!valid(target))throw Error('invalid purchase intervention');
  inspectionSample(observed,logged%2,logged>=2);
  const {chosen,draw,hit,inspected}=observed;
  const bits:(boolean|null)[]=[null,null];
  bits[chosen]=hit;
  if(inspected!==null)bits[logged%2]=inspected;
  const first=target%2,paid=target>=2;
  const order=[String(first),String(1-first)];
  const answers=paid?(bits[first]===null?[true,false]:[bits[first]]):[null];
  const possibilities:AllocationFact[]=[];
  for(const result of answers){
    const selected=Number(sampleFileAction(order,order[Number(result===false)],draw).chosen);
    const value=selected===first&&result!==null?result:bits[selected];
    for(const outcome of value===null?[true,false]:[value]){
      possibilities.push({chosen:selected,draw,inspected:result,hit:outcome});
    }
  }
  const values=possibilities.map(f=>Math.round(10*(benefit*Number(f.hit)-fee-price*Number(paid))));
  return {fact:possibilities.length===1?possibilities[0]:null,lower:Math.min(...values),upper:Math.max(...values)};
}
