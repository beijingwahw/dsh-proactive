// Host-only generator. The learner receives opaque context ids and ordinary
// file tasks, never this schedule or a semantic name for the mechanism.
import crypto from 'node:crypto';
export function makeFileResearchTasks(){
 const contexts=Array.from({length:4},()=> 'r'+crypto.randomBytes(12).toString('hex')),cell=()=>crypto.randomBytes(6).readUIntBE(0,6),shuffle=xs=>{for(let i=xs.length-1;i>0;i--){const j=crypto.randomInt(i+1);[xs[i],xs[j]]=[xs[j],xs[i]];}return xs;};
 function make(phase){const rows=[];for(let k=0;k<4;k++)for(let q=0;q<2;q++){const n=phase==='train'?2:6;for(let i=0;i<n;i++){const y=k<2?(phase==='train'?i===1:k===0?i>0:i===0):k===2?!!q:!q;rows.push({id:'e'+crypto.randomBytes(12).toString('hex'),context:contexts[k],phase,q:!!q,y,review:cell(),draws:Array.from({length:2},()=>({prior:cell(),action:cell()}))});}}return shuffle(rows);}
 return {contexts,training:make('train'),evaluation:make('eval')};
}
