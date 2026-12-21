import assert from 'node:assert/strict';
import { choosePreviousQuietRead, chooseVerifiedAcquisition } from '../src/runtime/file-acquisition-return.ts';
import { chooseFileInformation } from '../src/runtime/file-information-policy.ts';

const scopes=['root','secondary'];
const law=Number(19n*(2n**48n)/20n)/2**48;
function settled(index,bits){
  const at=10*index, id='t'+index;
  const decision={id:'d'+index,at,behaviorProbabilities:{root:law,secondary:1-law}};
  return {task:{id,phase:'train',deadlineAt:at+4},operationId:'op'+index,
    decision,applied:true,information:{decision:{chosenModel:'none'},attempts:0},
    observation:{at:at+2,files:{root:'',secondary:''}},verdict:{reason:bits[0]?'verified-changed-content':'unchanged-file',
      goalAchieved:bits[0],changed:{root:bits[0],secondary:bits[1]}}};
}
const records=[[false,false],[false,true],[false,false],[false,true]].map((v,i)=>settled(i,v));
const choose=(history,mode='full',at=100)=>chooseVerifiedAcquisition(scopes,history,at,mode);
assert.equal(choose([]).selected,'none');
assert.notEqual(chooseFileInformation({root:.5,secondary:.5},'value',.4).selected,'none');
const first=choose(records);
assert.equal(first.winner,'after-quiet');assert.equal(first.selected,'none');
assert.ok(Math.abs(first.net['after-quiet']-18.1)<1e-10);
assert.ok(Math.abs(first.net.always-17.3)<1e-10);
const quiet=[...records,settled(4,[false,false])];
assert.equal(choose(quiet).selected,'inspect:root');
assert.equal(choose(quiet,'reset').selected,'none');
const incomplete=structuredClone(quiet);incomplete[2].verdict.goalAchieved=null;
assert.equal(choose(incomplete).status,'incomplete-window');assert.equal(choose(incomplete).selected,'none');
assert.equal(choose(quiet,'full',40).status,'incomplete-window');
const unknown=structuredClone(quiet);delete unknown[2].decision.behaviorProbabilities;
assert.equal(choose(unknown).status,'incomplete-window');
const newer=structuredClone(quiet);newer[4].task.phase='eval';
assert.deepEqual(choose(newer,'frozen').sources,first.sources);
assert.equal(choose(newer,'frozen').selected,'inspect:root');
const drift=structuredClone(quiet);drift[2].information={decision:{chosenModel:'inspect:root'},attempts:1,
  observation:{scope:'root',bytes:'YQ==',at:21}};
assert.equal(choose(drift).status,'incomplete-window');
assert.equal(choosePreviousQuietRead(scopes,quiet.at(-1),100).selected,'inspect:root');
assert.equal(choosePreviousQuietRead(scopes,quiet.at(-1),40).selected,'none');
assert.equal(choosePreviousQuietRead(scopes,incomplete[2],100).selected,'none');
const recovered=structuredClone(quiet);
recovered[2].originalResult={observation:recovered[2].observation,verdict:{...recovered[2].verdict,goalAchieved:null}};
assert.equal(choose(recovered).status,'incomplete-window');
const longtime=Array.from({length:34},(_,i)=>settled(i,[false,i%2===1]));
longtime[0].verdict.goalAchieved=null;
assert.equal(choose(longtime,'full',400).status,'scored');
assert.equal(choose(longtime,'full',400).sources[0].decisionId,'d2');
console.log('Verified signed incremental returns, rule timing, missing support, revision drift, freeze and reset.');
