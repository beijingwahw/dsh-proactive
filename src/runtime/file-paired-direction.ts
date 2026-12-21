import { FILE_ACTION_GRID as grid, fileActionDistribution, validateFileActionDraw } from './file-action-sampling.js';
import { FILE_INFORMATION_COST as price, VALID_CONFIG_CHANGE_CONTRACT as tariff } from './file-change-contract.js';
import { createHash } from 'node:crypto';

export interface DirectionPrior {corpus:string;cells:number[][];hazard:number}
const names=['s0','s1'];
const H=fileActionDistribution(names,'s0').probabilities.s0;
const L=fileActionDistribution(names,'s1').probabilities.s0;
const unit=tariff.benefit+tariff.failedGoal;
const bit=(z:number,k:number)=>(z>>(1-k))&1;
const total=(x:number[])=>x.reduce((a,b)=>a+b,0);
const prefer=(q:number[])=>Number(q[1]>q[2]+1e-12);
const isRole=(x:number)=>x===0||x===1;
const dist=(x:number[],n:number)=>Array.isArray(x)&&x.length===n&&
  Array.from(x).every(p=>Number.isFinite(p)&&p>=0)&&Math.abs(total(x)-1)<1e-10;
function check(cells:number[][],mass:number[],hazard:number){
  if(!Array.isArray(cells)||!cells.length||!Array.from(cells).every(x=>dist(x,4)&&x.every(p=>p>0))||
      !dist(mass,cells.length)||!(hazard>=0&&hazard<=1&&Number.isFinite(hazard)))throw Error('invalid empirical prior');
}
function project(cells:number[][],mass:number[]){
  const out=[0,0,0,0];
  for(let j=0;j<cells.length;j++)for(let z=0;z<4;z++)out[z]+=mass[j]*cells[j][z];
  return out;
}
function learn(cells:number[][],mass:number[],mask:number,hazard:number){
  const weights=cells.map((w,k)=>{
    let p=0;
    for(let z=0;z<4;z++)if(mask&(1<<z))p+=w[z];
    return p*mass[k];
  });
  const normal=total(weights);
  if(!(normal>0))throw Error('unsupported observation');
  return weights.map(p=>(1-hazard)*p/normal+hazard/mass.length);
}
function observe(role:number,hit:number){
  return role===0?(hit?12:3):(hit?10:5);
}
function hit(q:number[],role:number){
  return q[3]+H*q[role?1:2]+(1-H)*q[role?2:1];
}

/** Exact pre-posterior utility of a four-window *commitment*.
 * Reorder once after the probe action, then lock priority for three
 * windows. Rank uses the sum of three forecasts, integrating future
 * transitions, not the true hidden state. The filters still learn. */
export function valueOfProbe(cells:number[][],mass:number[],preferred:number,hazard:number){
  check(cells,mass,hazard);
  if(!isRole(preferred))throw Error('invalid priority');
  const current=project(cells,mass);
  const initial=project(cells,cells.map(()=>1/cells.length));
  const options=[-1,0,1].map(query=>{
    const first=query<0?preferred:query;
    const groups=new Map<string,{chosen:number;mask:number;p:number;hit:number}>();
    for(let z=0;z<4;z++){
      const cut=query>=0&&!bit(z,first)?L:H;
      for(const chosen of [0,1]){
        const mask=observe(chosen,bit(z,chosen))&(query<0?15:observe(query,bit(z,query)));
        const key=chosen+'-'+mask;
        const row=groups.get(key)??{chosen,mask,p:0,hit:bit(z,chosen)};
        row.p+=current[z]*(chosen===first?cut:1-cut);
        groups.set(key,row);
      }
    }
    const branches=[...groups.values()].sort((x,y)=>x.chosen-y.chosen||x.mask-y.mask).map(x=>{
      const next=project(cells,learn(cells,mass,x.mask,hazard));
      const scores=[0,1].map(k=>{
        const p=hit(next,k),base=hit(initial,k);
        return 3*base+(p-base)*(1+(1-hazard)+(1-hazard)**2);
      });
      const rank=Number(scores[1]>scores[0]+1e-12);
      return {...x,rank,scores};
    });
    const now=total(branches.map(b=>b.p*b.hit));
    const later=total(branches.map(b=>b.p*b.scores[b.rank]));
    const cost=query<0?0:price;
    return {query,branches,now,later,cost,net:unit*(now+later)-8.8-cost};
  });
  const best=Number(options[2].net>options[1].net+1e-10);
  const tie=Math.abs(options[2].net-options[1].net)<=1e-10;
  const gain=options[best+1].net-options[0].net;
  return {options,best,tie,gain};
}

const modes=['active','free','fair','frozen','masked','shuffle','static','reset','reverse'] as const;
export type DirectionMode=typeof modes[number];
type Tape={coin:number;order:number};
type Plan=ReturnType<typeof valueOfProbe>;
function choose(plan:Plan|null,mode:DirectionMode,coin:number){
  if(!plan||mode==='free')return {parts:[16,0,0],choice:0};
  const primary=plan.best^(mode==='reverse'?1:0);
  const parts=plan.gain<=1e-10?[12,2,2]:plan.tie||mode==='fair'||mode==='reset'||mode==='static'?
    [2,7,7]:primary?[2,2,12]:[2,12,2];
  const choice=coin<parts[0]*(grid/16)?0:coin<(parts[0]+parts[1])*(grid/16)?1:2;
  return {parts,choice};
}

export class DirectionMemory {
  private readonly cells:number[][];
  private readonly hazard:number;
  private readonly model:string;
  private mass:number[];
  private cursor=0;
  private spent=0;
  private rank=0;
  private pending?:{first:number;choice:number;plan:Plan|null};
  constructor(prior:DirectionPrior,private readonly mode:DirectionMode){
    if(!modes.includes(mode)||!prior||!Array.isArray(prior.cells)||!prior.cells.length||
       !/^[a-f0-9]{64}$/.test(prior.corpus))throw Error('invalid direction model');
    this.cells=structuredClone(prior.cells);
    this.hazard=prior.hazard;
    this.mass=this.cells.map(()=>1/this.cells.length);
    check(this.cells,this.mass,this.hazard);
    this.model=createHash('sha256').update(JSON.stringify(prior)).digest('hex');
  }
  plan(tape:Tape){
    if(this.pending||this.cursor>=96||!isRole(tape.order))throw Error('invalid direction window');
    const i=this.cursor,train=i<32,offer=!train&&i%4===0;
    validateFileActionDraw(tape.coin);
    if((!offer&&tape.coin!==0)||(!train&&tape.order!==0))throw Error('unexpected draw');
    const joint=project(this.cells,this.mass);
    const preferred=prefer(joint);
    const plan=offer?valueOfProbe(this.cells,this.mass,preferred,this.hazard):null;
    // Controls use their own forecasts for the three locked actions. For
    // masking or scrambling, choose by the altered observation but evaluate
    // its expected utility under the true conditional branch.
    if(plan&&['static','reset','frozen','masked','shuffle'].includes(this.mode)){
      for(const option of plan.options){
        for(const branch of option.branches){
          if(this.mode==='masked'){
            const m=observe(branch.chosen,branch.hit);
            branch.rank=prefer(project(this.cells,learn(this.cells,this.mass,m,this.hazard)));
          }else if(this.mode!=='shuffle')branch.rank=preferred;
        }
        option.later=total(option.branches.map(b=>{
          if(this.mode!=='shuffle')return b.p*b.scores[b.rank];
          const m=(b.mask&9)|((b.mask&2)<<1)|((b.mask&4)>>1);
          const swapped=prefer(project(this.cells,learn(this.cells,this.mass,m,this.hazard)));
          return b.p*(b.scores[b.rank]+b.scores[swapped])/2;
        }));
        option.net=unit*(option.now+option.later)-8.8-option.cost;
      }
      plan.best=Number(plan.options[2].net>plan.options[1].net+1e-10);
      plan.tie=Math.abs(plan.options[2].net-plan.options[1].net)<=1e-10;
      plan.gain=plan.options[plan.best+1].net-plan.options[0].net;
    }
    const {choice,parts}=choose(plan,this.mode,tape.coin);
    const first=train?tape.order:offer?(choice?choice-1:preferred):this.rank;
    this.pending={first,choice,plan};
    return {version:'paired-direction.v1',model:this.model,index:i,mode:this.mode,joint,preferred,first,
      candidates:offer?['stop','s0','s1']:['stop'],choice,parts:offer?parts:[16],
      probabilities:offer?parts.map(p=>p/16):[1],
      order:train?tape.order:null,ordering:train?[.5,.5]:offer?[(parts[1]+parts[0]*(1-preferred))/16,
        (parts[2]+parts[0]*preferred)/16]:[1-first,first],coin:offer?tape.coin:null,
      remaining:16-this.spent,plan:structuredClone(plan)};
  }
  settle(chosen:number,verified:boolean,inspected:boolean|null,flip=0){
    const a=this.pending;
    if(!a||!isRole(chosen)||!isRole(flip)||typeof verified!=='boolean'||
       (a.choice===0?inspected!==null:typeof inspected!=='boolean')||
       (chosen===a.first&&inspected!==null&&verified!==inspected))throw Error('missing or inconsistent direction evidence');
    const selected=observe(chosen,Number(verified));
    const mask=selected&(inspected===null?15:observe(a.first,Number(inspected)));
    const branch=a.plan?.options[a.choice].branches.find(b=>b.chosen===chosen&&b.mask===mask);
    if(a.plan&&!branch)throw Error('missing observation branch');
    const locked=this.mode==='static'||this.mode==='reset'||(this.mode==='frozen'&&this.cursor>=32);
    let used=this.mode==='masked'?selected:mask;
    if(this.mode==='shuffle'&&flip)used=(used&9)|((used&2)<<1)|((used&4)>>1);
    if(!locked)this.mass=learn(this.cells,this.mass,used,this.hazard);
    if(branch){
      this.rank=locked?prefer(project(this.cells,this.mass)):
        this.mode==='masked'||this.mode==='shuffle'?prefer(project(this.cells,this.mass)):branch.rank;
    }
    this.spent+=Number(inspected!==null);
    this.pending=undefined;
    this.cursor++;
    return {mask,used:locked?null:used,cursor:this.cursor,rank:this.rank,spent:this.spent,mass:this.mass.slice()};
  }
}
