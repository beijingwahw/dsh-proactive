// A role either has independent bits or a single noisy dependency within
// a three-task group. Each of the three position pairs can copy or invert.
// Missing endpoints integrate out, including for unexecuted actions.
type Label=boolean|null;
const pairs=[[0,1],[0,2],[1,2]] as const;
const prior=[6n,1n,1n,1n,1n,1n,1n];
const rates=[13n,16n,19n]; // match likelihood ratios in tenths
const sum=(v:bigint[])=>v.reduce((a,b)=>a+b,0n);
const unit=1_000_000_000_000n;
const rounded=(x:bigint,z:bigint)=>(2n*x*unit+z)/(2n*z);
const probability=(x:bigint)=>Number(x)/1e12;

function wordWeights(units:bigint[],grid:bigint[]){
  // Preserve symmetric forecasts at half-grid ties. The fourth bit only
  // exists to retain the old planner's four-bit profile interface.
  const denominator=160n*sum(units);
  if(!denominator)throw Error('unresolved reliability stratum');
  return Array.from({length:16},(_,word)=>{
    let p=0n;
    for(const [r,match] of grid.entries()){
      const offset=r*7;
      p+=10n*units[offset];
      for(const [k,[i,j]] of pairs.entries()){
        const different=((word>>(3-i))^(word>>(3-j)))&1;
        p+=match*units[offset+1+2*k+different]+(20n-match)*units[offset+2+2*k-different];
      }
    }
    return probability(rounded(p,denominator));
  });
}

export function conditionalWeights(posterior:number[]){
  if(posterior.length!==21||posterior.some(x=>!Number.isFinite(x)||x<0||x>1))
    throw Error('missing joint reliability posterior');
  const units=posterior.map(p=>BigInt(Math.round(p*1e12)));
  if(sum(units)!==unit)throw Error('invalid reliability mass');
  return rates.map((match,i)=>wordWeights(units.slice(7*i,7*i+7),[match]));
}

export function streamProfile(training:Label[],completed:Label[],model:'stream'|'reliability'='stream'){
  if(training.length!==32||completed.length%3!==0||completed.length>3*42||
     [...training,...completed].some(x=>x!==null&&typeof x!=='boolean'))throw Error('invalid evidence stream');
  const counts=Array.from({length:4},()=>Array.from({length:4},()=>[0,0,0,0]));
  const grid=model==='stream'?[19n]:rates;
  const mass=grid.map(()=>prior.slice());
  function observe(bits:Label[],offset:number){
    const next=mass.map(row=>row.map(n=>n*10n));
    for(const [k,[i,j]] of pairs.entries()){
      const x=bits[offset+i],y=bits[offset+j];
      if(x===null||y===null)continue;
      counts[i][j][2*Number(x)+Number(y)]++;
      const match=1+2*k+Number(x!==y),miss=1+2*k+Number(x===y);
      for(const [r,ratio] of grid.entries()){
        next[r][match]=mass[r][match]*ratio;
        next[r][miss]=mass[r][miss]*(20n-ratio);
      }
    }
    // Only the dependency can reset. Keeping unnormalized stratum masses
    // preserves the evidence for each persistent reliability hypothesis.
    next.forEach((row,r)=>{
      const z=sum(row);
      mass[r]=row.map((p,i)=>228n*p+prior[i]*z);
    });
  }
  for(let i=0;i<training.length;i+=4)observe(training,i);
  for(let i=0;i<completed.length;i+=3)observe(completed,i);
  const joint=mass.flat(),total=sum(joint);
  const units=joint.map(p=>rounded(p,total));
  units[0]=unit-sum(units.slice(1));
  const posterior=units.map(probability);
  const weights=wordWeights(units,grid);
  const supported=counts.map(row=>row.map(c=>c.some(n=>n>0)));
  return {counts,supported,weights,posterior,...(model==='reliability'?{
    reliability:grid.map((_,i)=>probability(sum(units.slice(7*i,7*i+7))))
  }:{})};
}
