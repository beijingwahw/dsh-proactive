/** Conditional on a trusted fixed file archive, validated role mapping and
 * exogenous dispatch. A term is a possibility of a rescue, never a new hit.
 * Link only immutable revisions under the same tenant and objective. */
export interface InspectionTerm {
  event:string;
  revision:string;
  sign:1|-1;
}
export interface InspectionWitness {
  revision:string;
  operation:string;
  qualifies:boolean;
}
export interface InspectionContrast {
  terms:InspectionTerm[];
  direct:InspectionWitness[];
  available:{revision:string;operation:string}[];
  retainReads:number;
  maskReads:number;
}
const id=(s:string)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const op=(s:string)=>typeof s==='string'&&/^op1[.][a-f0-9]{64}$/.test(s);

export class InspectionReview {
  private readonly coefficients=new Map<string,number>();
  private readonly operations=new Map<string,string>();
  private readonly values=new Map<string,boolean>();
  private readonly cost:number;
  private readonly order:string[];
  private readonly accepted:InspectionWitness[]=[];
  constructor(input:InspectionContrast,private readonly budget:number,method:'width'|'arrival'='width'){
    if(!Number.isSafeInteger(budget)||budget<0||budget>192||!['width','arrival'].includes(method)||
       ![input.retainReads,input.maskReads].every(v=>Number.isSafeInteger(v)&&v>=0&&v<=192)||
       input.maskReads>input.retainReads||
       !Array.isArray(input.terms)||input.terms.length>384||!Array.isArray(input.direct)||!Array.isArray(input.available))
      throw Error('invalid inspection review contract');
    this.cost=4*(input.retainReads-input.maskReads);
    const events=new Set<string>(),seenOps=new Set<string>();
    let plus=0,minus=0;
    for(const {event,revision,sign} of input.terms){
      if(!id(event)||events.has(event)||!id(revision)||!(sign===1||sign===-1)) throw Error('invalid rescue term');
      events.add(event);
      if(sign===1) plus++; else minus++;
      this.coefficients.set(revision,(this.coefficients.get(revision)??0)+sign);
    }
    if(plus>input.retainReads||minus>input.maskReads) throw Error('too many rescue terms');
    const register=(r:string,o:string)=>{
      if(!id(r)||!op(o)||seenOps.has(o)) throw Error('invalid or duplicate operation');
      seenOps.add(o);
    };
    for(const {revision,operation,qualifies} of input.direct){
      register(revision,operation);
      if(typeof qualifies!=='boolean'||this.values.has(revision)&&this.values.get(revision)!==qualifies)
        throw Error('conflicting reference labels');
      this.values.set(revision,qualifies);
    }
    for(const {revision,operation} of input.available){
      register(revision,operation);
      if(!this.operations.has(revision)) this.operations.set(revision,operation);
    }
    this.order=[...this.operations.keys()].filter(r=>this.coefficients.get(r)&&!this.values.has(r));
    if(method==='width') this.order.sort((r,s)=>
      Math.abs(this.coefficients.get(s)!)-Math.abs(this.coefficients.get(r)!)||(r<s?-1:r>s?1:0));
  }
  status(){
    let lo=-this.cost,hi=lo;
    for(const [k,c] of this.coefficients){
      const v=this.values.get(k);
      lo+=105*(v===undefined?Math.min(0,c):Number(v)*c);
      hi+=105*(v===undefined?Math.max(0,c):Number(v)*c);
    }
    const revision=this.order[this.accepted.length];
    const reason=lo>0?'positive':hi<0?'negative':lo===hi?'equal':
      !revision?'missing':this.accepted.length>=this.budget?'budget':'review';
    const next=reason==='review'?{revision,operation:this.operations.get(revision)!}:null;
    return {reason,lower:lo/10,upper:hi/10,next,used:this.accepted.length};
  }
  accept(witness:InspectionWitness){
    const {revision:r,operation:o,qualifies:v}=witness;
    if(typeof v!=='boolean') throw Error('unknown inspection result');
    const prev=this.accepted.find(w=>w.operation===o);
    if(prev){
      if(prev.revision!==r||prev.qualifies!==v) throw Error('conflicting review receipt');
      return this.status();
    }
    const {next}=this.status();
    if(!next||next.revision!==r||next.operation!==o) throw Error('unbound review receipt');
    this.accepted.push({revision:r,operation:o,qualifies:v});
    this.values.set(r,v);
    return this.status();
  }
}
