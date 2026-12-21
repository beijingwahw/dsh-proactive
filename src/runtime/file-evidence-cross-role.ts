// Each target selects at most one directed edge from an earlier window.
// The original crossValidity approximation treats missing parents as fair.
// marginalPredictor integrates them jointly. Neither reads hidden bytes.
type Role<T>=Record<string,T>;
type Label=boolean|null;
const edges=[[0,1],[0,2],[1,2],[0,1],[0,2],[1,2]] as const;
const rates=[13n,16n,19n];
const unit=1_000_000_000_000n;
const sum=(xs:bigint[])=>xs.reduce((a,b)=>a+b,0n);
const near=(p:bigint,z:bigint)=>(2n*p*unit+z)/(2n*z);
const prob=(v:bigint)=>Number(v)/1e12;
interface CrossModel {counts:number[][];posterior:number[];reliability:number[]}
export type CrossProfile=Role<CrossModel>;

function fit(own:string[],peer:string[],local:boolean):CrossModel{
  const prior=[local?6n:12n,...Array<bigint>(6).fill(1n),...Array<bigint>(6).fill(local?0n:1n)];
  const stay=19n*sum(prior);
  const mass=rates.map(()=>prior.slice());
  const counts=edges.map(()=>[0,0,0,0]);
  for(let g=0;g<own.length;g++){
    const next=mass.map(m=>m.map(p=>p*10n));
    for(const [e,[i,j]] of edges.entries()){
      if(local&&e>=3)break;
      const from=(e<3?own:peer)[g][i],to=own[g][j];
      if(from==='?'||to==='?')continue;
      counts[e][Number(from)*2+Number(to)]++;
      const match=2*e+1+Number(from!==to),miss=2*e+1+Number(from===to);
      rates.forEach((r,k)=>{
        next[k][match]=mass[k][match]*r;
        next[k][miss]=mass[k][miss]*(20n-r);
      });
    }
    next.forEach((v,k)=>{
      const z=sum(v);
      mass[k]=v.map((x,i)=>stay*x+prior[i]*z);
    });
  }
  const cells=mass.flat(),z=sum(cells);
  const peak=cells.reduce((i,p,j)=>p>cells[i]?j:i,0);
  const units=cells.map(x=>near(x,z));
  units[peak]+=unit-sum(units);
  return {counts,posterior:units.map(prob),reliability:rates.map((_,k)=>prob(sum(units.slice(k*13,k*13+13))))};
}

export function crossProfile(scopes:readonly string[],labels:Role<Label[]>,groups:Role<string[]>,local=false):CrossProfile{
  if(scopes.length!==2||new Set(scopes).size!==2||scopes.some(s=>
    labels[s]?.length!==32||Array.from(labels[s]).some(x=>x!==null&&typeof x!=='boolean')||
    !Array.isArray(groups[s])||groups[s].length!==groups[scopes[0]].length||groups[s].length>42||
    Array.from(groups[s]).some(x=>typeof x!=='string'||!/^[01?]{3}$/.test(x))))throw Error('invalid cross-role history');
  const rows=scopes.map(s=>[
    ...Array.from({length:8},(_,i)=>labels[s].slice(i*4,i*4+3).map(x=>x===null?'?':Number(x)).join('')),
    ...groups[s]
  ]);
  return Object.fromEntries(scopes.map((s,j)=>[s,fit(rows[j],rows[1-j],local)]));
}

function forecast(model:CrossModel,own:string,peer:string){
  const tick=own.length;
  const mass=model.posterior.map(p=>BigInt(Math.round(p*1e12)));
  if(mass.length!==39||sum(mass)!==unit||mass.some(p=>p<0n))throw Error('invalid cross-role posterior');
  // In tenths of likelihood and twentieths of success probability. The
  // intercept is fair. At most one edge in each hypothesis can fire.
  let z=10n*unit,delta=0n;
  for(const [e,[i,j]] of edges.entries()){
    const x=(e<3?own:peer)[i];
    if(j>tick||x==='?'||j<tick&&own[j]==='?')continue;
    for(const [r,rate] of rates.entries()){
      const h=r*13+2*e+1;
      const d=(mass[h]-mass[h+1])*(rate-10n);
      if(j===tick)delta+=x==='1'?d:-d;
      else z+=x===own[j]?d:-d;
    }
  }
  return prob(near(z+delta,2n*z));
}

export function crossValidity(scopes:readonly string[],profile:CrossProfile,masks:Role<string>){
  if(scopes.length!==2||scopes.some(s=>typeof masks[s]!=='string'||!/^[01?]{0,2}$/.test(masks[s])||
    masks[s].length!==masks[scopes[0]].length))throw Error('invalid cross-role prefix');
  return Object.fromEntries(scopes.map((s,i)=>[s,forecast(profile[s],masks[s],masks[scopes[1-i]])]));
}

/** For one target, the only non-fair coin in a component is its edge.
 * Collapse the 39 weights to signed deviations for the six possible edges.
 * Each complete label prefix has mass proportional to its product of the
 * two roles' likelihood ratios. Missing labels stay latent even on windows
 * where there was no revision. Changes are modeled separately. */
export function marginalPredictor(scopes:readonly string[],profile:CrossProfile){
  if(scopes.length!==2||scopes[0]===scopes[1])throw Error('invalid marginal roles');
  const base=10n*unit;
  const shifts=scopes.map(s=>{
    const weights=profile[s]?.posterior;
    if(!Array.isArray(weights)||weights.length!==39||Array.from(weights).some(x=>
      !Number.isFinite(x)||x<0||x>1||prob(BigInt(Math.round(x*1e12)))!==x))throw Error('invalid marginal posterior');
    const mass=weights.map(x=>BigInt(Math.round(x*1e12)));
    if(sum(mass)!==unit)throw Error('unnormalized marginal posterior');
    return edges.map((_,e)=>sum(rates.map((rate,r)=>{
      const start=13*r+2*e+1;
      return (rate-10n)*(mass[start]-mass[start+1]);
    })));
  });
  return (masks:Role<string>)=>{
    const words=scopes.map(s=>masks[s]);
    if(words.some(w=>typeof w!=='string'||!/^[01?]{0,2}$/.test(w)||w.length!==words[0].length))
      throw Error('invalid marginal prefix');
    const tick=words[0].length;
    const bits=words.map(word=>[...word].map(ch=>ch==='?'?-1:Number(ch)));
    let total=0n,left=0n,right=0n,both=0n;
    function accumulate(pos:number){
      for(let n=pos;n<2*tick;n++){
        const row=bits[n%2],i=n>>1;
        if(row[i]!==-1)continue;
        row[i]=0;accumulate(n+1);
        row[i]=1;accumulate(n+1);
        row[i]=-1;
        return;
      }
      // Sum the next bit analytically given each possible complete past.
      const z=[base,base],yes=[0n,0n];
      for(let s=0;s<2;s++){
        for(const [e,[i,j]] of edges.entries()){
          if(j>tick)continue;
          const bit=bits[e<3?s:1-s][i];
          const d=bit?shifts[s][e]:-shifts[s][e];
          if(j===tick)yes[s]+=d;
          else z[s]+=bits[s][j]?d:-d;
        }
        yes[s]+=z[s];
      }
      total+=z[0]*z[1];
      left+=yes[0]*z[1];
      right+=yes[1]*z[0];
      both+=yes[0]*yes[1];
    }
    accumulate(0);
    const validity={[scopes[0]]:prob(near(left,2n*total)),[scopes[1]]:prob(near(right,2n*total))};
    return {validity,both:prob(near(both,4n*total))};
  };
}
export function marginalForecast(scopes:readonly string[],profile:CrossProfile,masks:Role<string>){
  return marginalPredictor(scopes,profile)(masks);
}
