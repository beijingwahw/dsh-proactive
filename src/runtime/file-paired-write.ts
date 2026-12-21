import { createHash } from 'node:crypto';
import { DriftLearner, type DriftPrior } from './file-paired-drift.js';
import { fileActionDistribution, validateFileActionDraw } from './file-action-sampling.js';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT } from './file-change-contract.js';

const modes = ['adaptive','actual','selection','binary','full','equal','free','frozen','static','reset','shuffle'] as const;
export type WriteMode = typeof modes[number];
const policies = ['actual','selection','binary','full'] as const;
const scopes = ['s0','s1'];
const law = (k: number) => fileActionDistribution(scopes, scopes[k]);
const high = law(0).actionDistribution.thresholds.s0, low = law(1).actionDistribution.thresholds.s0;
const lift = law(0).probabilities.s0 - law(1).probabilities.s0;
const reward = VALID_CONFIG_CHANGE_CONTRACT.benefit + VALID_CONFIG_CHANGE_CONTRACT.failedGoal;
const role = (k: number) => k === 0 || k === 1;
const total = (x: number[]) => x.reduce((a,b) => a+b, 0);
const rank = (x: number[]) => Number(x[1] > x[0] + 1e-12);
const normalize = (x: number[]) => {
  const z = total(x);
  if (!(z > 0 && Number.isFinite(z))) throw Error('invalid conditional support');
  return x.map(a => a/z);
};

/** Only the original 48-bit draw and actual dispatch are inputs. A paid
 * result is inferable iff the two possible dispatches are distinct. */
export function decodeSelection(first: number, chosen: number, draw: number, paid: boolean) {
  validateFileActionDraw(draw);
  if (!role(first) || !role(chosen) || typeof paid !== 'boolean') throw Error('invalid dispatch');
  const ordinary = first ^ Number(draw >= high);
  const failed = first ^ Number(draw >= low);
  if (paid && ordinary !== failed) return chosen === first;
  if (chosen !== ordinary) throw Error('impossible dispatch');
  return null;
}

const buckets = ['far-pass','near-pass','near-fail','far-fail'] as const;
type Evidence = typeof buckets[number] | 'pass' | 'fail' | 'none';
function bucket(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error('invalid revision');
  return buckets[Number(value>800)+Number(value>1000)+Number(value>1250)];
}
type Pair = number[][];
type Prediction = { p: number[]; joint: number[] };
type Pending = { first: number; paid: boolean; branches: Prediction[] };

function prediction(p: number[]) {
  const [a,b] = p;
  return { p, joint: [(1-a)*(1-b),(1-a)*b,a*(1-b),a*b] };
}
function combine(rows: Pair, weights: number[]) {
  return rows[0].map((_,i) => total(rows.map((row,j) => row[i]*weights[j])));
}

/** Three unprobed tasks test four possible writes, on identical feedback.
 * Only one role can differ. A posterior mixture over its latent state is
 * therefore exact within the block. At the next boundary start a new local
 * comparison, retaining the committed state, not the competing copies. */
export class WriteMemory {
  private readonly prior: DriftPrior;
  private readonly initial: number[];
  private readonly model: string;
  private readonly seed: number[];
  private bank: Pair[];
  private weights: number[];
  private pending?: Pending;
  private cursor = 0;
  private spent = 0;
  private locked = 0;
  private testRole: number | null = null;
  private support = 0;

  constructor(prior: DriftPrior, private readonly mode: WriteMode) {
    new DriftLearner(prior,'free'); // validate the trained four-symbol HMM
    if (!modes.includes(mode)) throw Error('invalid write policy');
    this.prior = structuredClone(prior);
    this.model = createHash('sha256').update(JSON.stringify(prior)).digest('hex');
    this.initial = prior.prior.flatMap(p => Array(5).fill(p/5));
    const fixed = policies.findIndex(x => x === mode);
    this.seed = policies.map((_,i) => fixed < 0 ? .25 : Number(i === fixed));
    this.weights = this.seed.slice();
    this.bank = policies.map(() => [this.initial,this.initial]);
  }

  private advance(w: number[], evidence: Evidence) {
    const {levels,hazards,emissions} = this.prior;
    const v = evidence === 'none' ? w : normalize(w.map((p,i) => {
      const j = i%5;
      const chance = evidence === 'pass' ? levels[j] : evidence === 'fail' ? 1-levels[j] :
        emissions[j][buckets.indexOf(evidence)];
      return p*chance;
    }));
    const out: number[] = [];
    for (let h=0;h<4;h++) {
      const q = v.slice(5*h,5*h+5);
      const mean = total(q)/5;
      for (const x of q) out.push(x+hazards[h]*(mean-x));
    }
    return out;
  }

  private predict(w: number[], horizon=1) {
    return total(w.map((p,i) => {
      const a = this.prior.levels[i%5];
      const g = 1-this.prior.hazards[Math.floor(i/5)];
      return p*(horizon===1 ? a : 1.5+(a-.5)*(1+g+g*g));
    }));
  }

  plan(order: number) {
    if (this.pending || this.cursor>=96 || !role(order) || (this.cursor>=32 && order!==0))
      throw Error('invalid write admission');
    const i = this.cursor, train = i<32, offer = !train && i%4===0;
    const branches = this.bank.map(pair => prediction(pair.map(w => this.predict(w))));
    const p = combine(branches.map(b => b.p),this.weights);
    const joint = combine(branches.map(b => b.joint),this.weights);
    const first = train ? order : offer ? rank(p) : this.locked;
    const gross = offer ? reward*lift*joint[1+first] : null;
    const paid = gross!==null && gross>FILE_INFORMATION_COST && this.mode!=='free' && this.spent<16;
    const choice = paid ? first+1 : 0;
    const candidates = offer ? ['stop','s0','s1'] : ['stop'];
    this.pending = { first, paid, branches };
    return {version:'paired-write.v1',model:this.model,mode:this.mode,index:i,
      order:train ? order : null, ordering:train ? [.5,.5] : [1-first,first],
      first,p,joint,branches:structuredClone(branches),weights:this.weights.slice(),
      policies:policies.slice(),testRole:this.testRole,support:this.support,
      candidates,choice,probabilities:candidates.map((_,j) => Number(j===choice)),
      gross,price:FILE_INFORMATION_COST,remaining:16-this.spent};
  }

  settle(chosen: number, value: number, inspected: number | null, draw: number, flip=0) {
    const a = this.pending;
    if (!a || !role(flip) || (flip && this.mode!=='shuffle') || a.paid !== (inspected!==null))
      throw Error('missing write evidence');
    const inferred = decodeSelection(a.first,chosen,draw,a.paid);
    const actual = bucket(value);
    const extra = inspected===null ? 'none' : bucket(inspected);
    if (inspected!==null && ((inferred!==null && inferred!==(inspected<=1000)) ||
        (chosen===a.first && inspected!==value))) throw Error('conflicting write evidence');
    const distinct = a.paid && chosen!==a.first;
    const bit = (x: boolean): Evidence => x ? 'pass' : 'fail';
    const routes: Evidence[] = distinct ? ['none',inferred===null?'none':bit(inferred),bit(inspected!<=1000),extra]
      : ['none','none','none','none'];
    const i=this.cursor, offer=i>=32 && i%4===0, committed=i>=32 && i%4===3;
    const disabled=this.mode==='static'||this.mode==='reset'||(this.mode==='frozen'&&i>=32);
    const learnRole=chosen^flip;
    const testRole=offer ? (distinct&&!disabled ? a.first^flip : null) : this.testRole;
    const test=!offer && testRole===learnRole;
    const support=this.support+Number(test);
    const likelihood=test ? a.branches.map(b => value<=1000 ? b.p[learnRole] : 1-b.p[learnRole]) : null;
    const posterior=likelihood && this.mode!=='equal'
      ? normalize(this.weights.map((p,j) => p*likelihood[j])) : this.weights.slice();
    let bank=this.bank.map((pair,j) => pair.map((w,k) => disabled ? w :
      this.advance(w,k===learnRole ? actual : routes[j])));
    const scores=offer ? combine(bank.map(pair => pair.map(w => this.predict(w,3))),posterior) : null;
    const locked=scores ? rank(scores) : this.locked;
    if (committed) {
      const consensus=[0,1].map(k => combine(bank.map(pair => pair[k]),posterior));
      bank=policies.map(() => consensus);
    }
    this.locked=locked;
    this.bank=bank;
    this.testRole=committed ? null : testRole;
    this.support=committed ? 0 : support;
    this.weights=committed ? this.seed.slice() : posterior;
    this.spent+=Number(a.paid);
    this.cursor++;
    this.pending=undefined;
    return {cursor:this.cursor,spent:this.spent,inferred,routes,actual,learnRole,flip,disabled,
      locked,scores,likelihood,posterior:posterior.slice(),testRole,support,committed,
      mass:committed ? structuredClone(bank[0]) : null};
  }
}
