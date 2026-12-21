// Exploratory finite-horizon mixture. One sixteenth of the original
// stake per group. Dormant stakes earn exactly one until their start.
export class Starts {
  live=[0,0,0];
  n=0;
  capital(){
    const sleeping=16-Math.ceil(this.n/4);
    return (sleeping+this.live.reduce((s,v)=>s+v,0)/3)/16;
  }
  take(factors){
    if(this.n>=64||factors.length!==3||!Array.from(factors).every(x=>x>0&&Number.isFinite(x)))
      throw Error('invalid mixture increment');
    const wake=Number(this.n%4===0);
    for(let j=0;j<3;j++)this.live[j]=(this.live[j]+wake)*factors[j];
    this.n++;
  }
}
