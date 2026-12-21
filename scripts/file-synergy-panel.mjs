import {createHash} from 'node:crypto';

// Lock task generator and contrasts before looking at policy outputs.
// No generator seed, case identity, timing or polarity is passed to a learner.
export const protocol={
  version:'delayed-parity.1', synthetic:true, repetitions:8, streams:8,
  groups:12, windowsPerGroup:3, sourceWindows:32, maxReadsPerGroup:1, readCost:.4,
  conditions:['stable','noisy','reversal','null','single'],
  arms:['full','oneGroup','disabled','frozen','reset','shuffled','static','partition','masked'],
  primary:'paired total net over stable and noisy, full minus oneGroup and disabled',
  diagnostics:'report every remaining cell including negative controls, no promotion',
  split:'independent 32-window ordinary source, then chronological 36-window deployment',
  outcome:'10.5 * verified goals - 2.2 * windows - 0.4 * attempted reads'
};
export function panel(condition,replica,stream){
  const id='holdout-0'+(stream+1);
  function byte(i,j){
    return createHash('sha256').update(JSON.stringify([protocol.version,condition,replica,stream,i,j])).digest()[0];
  }
  const bit=(i,j)=>byte(i,j)&1;
  const train=j=>Array.from({length:32},(_,i)=>bit(i-32,j)).join('');
  let evalA='',evalB='';
  for(let g=0;g<12;g++){
    const a=[bit(g,0),bit(g,1)], b=[bit(g,2),bit(g,3)], k=stream%2;
    const sign=(stream>>1&1)^Number(condition==='reversal'&&g>=4&&g<8);
    let y=a[k]^b[k]^sign;
    if(condition==='noisy')y^=Number(byte(g,4)<16);
    if(condition==='null')y=bit(g,5);
    if(condition==='single')y=a[k]^sign;
    evalA+=a.join('')+y;
    evalB+=b.join('')+(1-y);
  }
  return {id,trainA:train(0),trainB:train(1),evalA,evalB};
}
