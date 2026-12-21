import {fileActionDistribution} from './file-action-sampling.js';
import {conditionalWeights} from './file-evidence-stream.js';
import {FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT as tariff} from './file-change-contract.js';

type Role<T>=Record<string,T>;
interface Model {weights:number[];supported:boolean[][];posterior?:number[];reliability?:number[]}
interface Input {
  scopes:readonly string[];profile:Role<Model>;masks:Role<string>;changes:Role<boolean[]>;tick:number;reads:number;
}
const worlds=Array.from({length:10},(_,i)=>i);
const net=(p:number)=>tariff.benefit*p-tariff.reasoning-1000*tariff.waitPerMs-tariff.action-tariff.verification-tariff.failedGoal*(1-p);
const tolerance=1e-10;

// At position 1, reading can also distinguish the 01 and 02 explanations.
// This requires an observed first bit, even when pair 12 has no direct support.
export function streamReadSupported(edges:boolean[][],prefix:string){
  if(!prefix.length)return edges[0][1]||edges[0][2];
  return prefix.length===1&&(edges[1][2]||prefix!=='?'&&edges[0][1]&&edges[0][2]);
}

/** One committed action law for all nine stress tests. The latent rate
 * changes the branch probabilities, never the decision maker's information.
 * A skipped opportunity leaves the policy free to buy later in the group. */
export function planGuard({scopes,profile,masks,changes,tick,reads}:Input,validity:(w:number[],mask:string)=>number){
  const laws=scopes.map(s=>fileActionDistribution(scopes,s).probabilities);
  const predict=scopes.map((s,i)=>{
    const m=profile[s];
    if(!m.posterior||m.reliability?.length!==3)throw Error('missing reliability scenarios');
    const strata=conditionalWeights(m.posterior),cache=new Map<string,number[]>();
    return (mask:string)=>{
      const stored=cache.get(mask);
      if(stored)return stored;
      const byRate=strata.map(w=>validity(w,mask));
      const ps=worlds.map(w=>w===0?validity(m.weights,mask):byRate[i===0?Math.floor((w-1)/3):(w-1)%3]);
      cache.set(mask,ps);
      return ps;
    };
  });
  const rates=scopes.map(s=>Array.from({length:3-tick},(_,depth)=>{
    const retained=changes[s].slice(depth-32);
    const changed=retained.filter(Boolean).length;
    return (extra:number)=>(1+changed+extra)/(2+retained.length+depth);
  }));
  const offers:Role<number[]>={};
  const cache=new Map<string,number[]>();
  function choose(values:Role<number[]>,check:boolean){
    const keys=Object.keys(values).filter(k=>!check||k==='none'||values[k].every((v,w)=>v-values.none[w]>tolerance));
    const best=Math.max(...keys.map(k=>values[k][0]));
    return keys.find(k=>best-values[k][0]<=tolerance)!;
  }
  function visit(prefix:string[],added:number[],remaining:number,results:Role<number[]>={}):number[]{
    const key=[...prefix,...added,remaining].join('/');
    const saved=cache.get(key);
    if(saved)return saved;
    const t=prefix[0].length;
    const c=added.map((n,i)=>rates[i][t-tick](n));
    const p=prefix.map((mask,i)=>predict[i](mask));
    const utility=p.map((ps,i)=>ps.map(v=>net(c[i]*v)));
    const law=laws[Number(utility[1][0]>utility[0][0])];
    const immediate=worlds.map(w=>law[scopes[0]]*utility[0][w]+law[scopes[1]]*utility[1][w]);
    if(t===2){
      results.none=immediate;
      cache.set(key,immediate);
      return immediate;
    }
    for(const read of [-1,0,1]){
      if(read!==-1&&(!remaining||!streamReadSupported(profile[scopes[read]].supported,prefix[read])))continue;
      const value=immediate.map(v=>read<0?v:v-FILE_INFORMATION_COST);
      for(const action of [0,1]){
        // Merge the read and action when they observe the same revision.
        const observations=c.map((change,i)=>{
          const rows=[{bit:'?',count:added[i],prob:worlds.map(()=>1-change)}];
          if(read===i||action===i){
            rows.push({bit:'0',count:added[i]+1,prob:p[i].map(x=>change*(1-x))},
              {bit:'1',count:added[i]+1,prob:p[i].map(x=>change*x)});
          }else rows.push({bit:'?',count:added[i]+1,prob:worlds.map(()=>change)});
          return rows;
        });
        for(const a of observations[0])for(const b of observations[1]){
          const next=visit([prefix[0]+a.bit,prefix[1]+b.bit],[a.count,b.count],read<0?remaining:0);
          for(const w of worlds)value[w]+=law[scopes[action]]*a.prob[w]*b.prob[w]*next[w];
        }
      }
      results[read<0?'none':'inspect:'+scopes[read]]=value;
    }
    const chosen=results[choose(results,true)];
    cache.set(key,chosen);
    return chosen;
  }
  const masksNow=scopes.map(s=>masks[s]);
  visit(masksNow,[0,0],reads,offers);
  const never=visit(masksNow,[0,0],0)[0];
  const returns:Role<number>={},deltas:Role<number[]>={};
  for(const [k,values] of Object.entries(offers)){
    returns[k]=values[0];
    deltas[k]=values.slice(1).map((v,j)=>v-offers.none[j+1]);
  }
  const guard={version:'fixed-law-nine-worlds.v1' as const,nominal:choose(offers,false),deltas};
  return {returns,selected:choose(offers,true),never,guard};
}
