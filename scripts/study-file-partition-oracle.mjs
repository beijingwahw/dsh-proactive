// Produce action tapes only. No scores or hidden outcomes go into the tape.
import assert from 'node:assert/strict';
import {collect,evaluate} from './simulate-file-joint-action.mjs';
import {jointPanels} from './file-joint-panel.mjs';
import {independentGroups} from './file-partition-iid-panel.mjs';
import {reservePanels} from './file-partition-reserve-panel.mjs';
import {partitionPanels} from './file-partition-panel.mjs';

const reserve=process.argv.includes('--reserve');
const diagnostic=process.argv.includes('--diagnostic');
const stress=process.argv.includes('--independent'),masked=process.argv.includes('--masked');
assert.ok(process.argv.slice(2).length<=1&&process.argv.slice(2).every(x=>['--diagnostic','--independent','--masked','--reserve'].includes(x)));
const {panels,sha256,protocol}=reserve?reservePanels():diagnostic?jointPanels():stress?independentGroups():partitionPanels();
assert.equal(sha256,reserve?'8e94b90dde9943b6c8a830f697d7dac988db8b7d48ba1f4cb7bf2cfe6c8619b5':stress?'692841815bc7c317eebdc6030a7a6f3267f5095e2abf0b2e19c1e05f56f200c6':diagnostic?'936660b6f9a650f346011c4da1035a0191e2c62f4dfff3155ebe1cab0b89c28d':
  '3d92c294dbd7c48054e05c449e004abc864bd89431f9650c1de38ede3b14288b');
const arms=reserve?{
  reserve:'partitionReserve',partition:'partition',free:'partition',frozen:'partitionSource',
  baseline:'contingent',prior:'contingentSource'
}:masked?{masked:'partition'}:stress?{
  partition:'partition',free:'partition',frozen:'partitionSource',baseline:'contingent',masked:'partition'
}:diagnostic?{free:'partition',baselineFree:'contingent',priorFree:'contingentSource'}:{
  partition:'partition',free:'partition',frozen:'partitionSource',stable:'partitionStable',
  fixed:'partitionFixed',baseline:'contingent',prior:'contingentSource',
  baselineFree:'contingent',priorFree:'contingentSource'
};
if(!diagnostic&&!masked)assert.deepEqual(Object.keys(arms),protocol.policies);

// Reconcile every label access. Even unused calls to the hidden role fail.
function record(row,phase,run){
  const log=[];
  const result=run((stage,i,role)=>{
    assert.equal(stage,phase);
    log.push([i,role]);
    return row[stage+role.toUpperCase()][i]==='1';
  });
  const expected=(result.tape??result).flatMap(([, ,action,read],i)=>
    ['a','b'].filter(s=>s===action||s===read).map(s=>[i,s]));
  assert.deepEqual(log,expected);
  return result;
}
function runRow(row){
  const {labels,tape:training}=record(row,'train',collect);
  for(const values of Object.values(labels))Object.freeze(values);
  Object.freeze(labels);
  const scores={};
  for(const [arm,mode] of Object.entries(arms)){
    const paid=!['free','baselineFree','priorFree'].includes(arm);
    const tape=record(row,'eval',read=>evaluate(read,labels,arm,mode,paid,arm==='masked'));
    scores[arm]={tape};
  }
  return {id:row.id,training,scores};
}
const batches=panels.map((rows,i)=>{
  const runs=rows.map(runRow);
  console.error('Simulated panel '+(i+1));
  return runs;
});
console.log(JSON.stringify({sha256,design:'synthetic-simulation',batches}));
