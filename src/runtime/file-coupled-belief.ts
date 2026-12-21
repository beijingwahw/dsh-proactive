// Two validity bits in scope order, with a latent transition model.
// Labels are conditional on byte changes. Unseen bits remain latent.
export const initialCoupled = ():number[] => Array(12).fill(1/12);

export function projectCoupled(mass:readonly number[],keep:number):number[] {
  const next:number[]=Array(12).fill(0);
  const h=1-keep;
  for(let bits=0;bits<4;bits++){
    const redraw=(mass[bits]+mass[4+bits]+mass[8+bits])*h/3;
    // Persistent, independent local flips, or simultaneous reversals.
    next[bits]+=mass[bits]*keep+redraw;
    const local=mass[4+bits]*keep+redraw;
    next[4+bits]+=local*keep*keep;
    next[4+(bits^1)]+=local*keep*h;
    next[4+(bits^2)]+=local*keep*h;
    next[4+(bits^3)]+=local*h*h;
    const joint=mass[8+bits]*keep+redraw;
    next[8+bits]+=joint*keep;
    next[8+(bits^3)]+=joint*h;
  }
  return next;
}

export function coupledMarginal(mass:readonly number[],index:number){
  const bit=2>>index;
  return Math.min(1,mass.reduce((p,x,i)=>p+((i&bit)?x:0),0));
}

// Conditioning on a mask marginalizes every unmeasured bit, including
// the result of an inspection if the inspected revision didn't change.
export function coupledBranch(mass:readonly number[],mask:number,labels:number){
  const matching=mass.map((p,i)=>(i&mask)===labels?p:0);
  const probability=matching.reduce((a,b)=>a+b,0);
  if(!(probability>0))return undefined;
  return {probability,mass:matching.map(x=>x/probability)};
}
