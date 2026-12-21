/** Exact finite replay of write permissions. The caller binds each
 * optional probe to an exogenous file revision, identical direct policy
 * and original draw. One bit per possible extra observation, in order.
 * The purchase function may use only the prefix and retained bits.
 * Never supply a future or unpurchased observation to it. */
export function creditTable(slots:{bit:number;gain:number}[],
                            buy:(index:number,retained:number)=>boolean){
  if(!Array.isArray(slots)||slots.length>16||typeof buy!=='function')throw Error('invalid credit experiment');
  let size=1;
  for(const s of slots){
    if(!s||![0,size].includes(s.bit)||![-4,101].includes(s.gain)||(!s.bit&&s.gain!==-4))
      throw Error('invalid purchase event');
    if(s.bit)size*=2;
  }
  const choices=new Uint16Array(size),credits=new Int16Array(size),memory=new Uint16Array(size);
  const priceCache=slots.map(()=>new Map<number,boolean>());
  let evaluations=0;
  for(let mask=0;mask<size;mask++){
    let written=0;
    for(let i=0;i<slots.length;i++){
      const {bit,gain}=slots[i];
      let paid=priceCache[i].get(written);
      if(paid===undefined){
        paid=buy(i,written);
        if(typeof paid!=='boolean')throw Error('missing purchase decision');
        priceCache[i].set(written,paid);
        evaluations++;
      }
      if(paid){
        choices[mask]|=1<<i;
        credits[mask]+=gain;
        written|=mask&bit;
      }
    }
    memory[mask]=written;
  }
  return {choices,credits,memory,evaluations};
}
