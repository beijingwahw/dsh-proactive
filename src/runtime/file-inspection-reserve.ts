import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT as goal } from './file-change-contract.js';
import { inspectionSample } from './file-inspection-design.js';
import { outcomeSupport, rescueOffer, signalMask } from './file-inspection-support.js';
import { TransitionMemory } from './file-inspection-transition.js';
import type { TransitionPrior } from './file-inspection-transition-trial.js';
import type { AllocationFact } from './file-inspection-allocation.js';

const version = 'inspection-reserve.v1';
const modes = ['reserve','capped','support','never','masked','frozen','shuffle','reset','static'] as const;
type Config = { scope: string; mode: typeof modes[number]; flips: number[] };
type Sample = ReturnType<typeof inspectionSample>;
type Receipt = { key: string; binding: string; fact: AllocationFact };
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const valid = (x: string) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const fee = 10 * FILE_INFORMATION_COST;
const gain = 10 * (goal.benefit + goal.failedGoal);
const allowance = 4 * fee;

/**
 * One authenticated, exogenous, two-column trial. Test observations affect
 * pricing, while only the reconstructed direct feedback updates rank.
 * The host must verify the native receipt, its decision and completed goal.
 * Costs here are logical. CPU and latency are checked separately by the host.
 */
export class InspectionReserve {
  private readonly cfg: Config;
  private readonly direct: TransitionMemory;
  private readonly signals: number[] = [];
  private readonly journal: Receipt[] = [];
  private head: string;
  private reads = 0;
  private rescues = 0;
  private pending?: ReturnType<InspectionReserve['prepare']>;

  constructor(prior: TransitionPrior, history: Sample[], cfg: Config) {
    if (!cfg || !valid(cfg.scope) || !modes.includes(cfg.mode) ||
        !Array.isArray(cfg.flips) || cfg.flips.length !== 32 ||
        !Array.from(cfg.flips).every(x => x === 0 || x === 1) ||
        !Array.isArray(history) || history.length !== 64 || fee !== 4 || gain !== 105)
      throw Error('invalid inspection reserve configuration');
    this.cfg = structuredClone(cfg);
    this.direct = new TransitionMemory(prior.cells, prior.chains);
    for (const sample of history) {
      const mask = signalMask(sample);
      if (cfg.mode === 'static' || cfg.mode === 'reset') continue;
      this.direct.advance(sample);
      this.signals.push(mask);
    }
    this.head = hash([version, prior, history, this.cfg]);
  }

  private rank() {
    return this.direct.project().map(row => row.reduce((a,b) => a+b,0));
  }

  private prepare() {
    const index = 64 + this.journal.length;
    if (index >= 96) throw Error('trial closed');
    const {mode, scope} = this.cfg;
    const ranking = this.rank();
    const first = Number(ranking[1] > ranking[2] + 1e-12);
    const {law, support} = outcomeSupport(this.signals);
    const quote = rescueOffer(law, first);
    const balance = this.status().balance;
    const available = index % 2 === 1 && mode !== 'never' && this.reads < 16;
    const affordable = mode === 'support' || balance >= fee;
    const paid = available && affordable && quote.net > 1e-10;
    const plan = {
      version, mode, scope, index, previous: this.head, first, ranking, law, support,
      quote, available, affordable, balance, remaining: 16 - this.reads,
      candidates: available ? [first,first+2] : [first],
      probabilities: available ? [Number(!paid),Number(paid)] : [1],
      action: first + 2*Number(paid), cost: paid ? FILE_INFORMATION_COST : 0,
    };
    return {plan, key: hash(plan)};
  }

  plan() {
    this.pending ??= this.prepare();
    return structuredClone(this.pending);
  }

  settle(e: Receipt) {
    if (!e || !valid(e.key) || !valid(e.binding) || !equal(Object.keys(e).sort(), ['binding','fact','key']))
      throw Error('invalid receipt');
    const old = this.journal.find(x => x.key === e.key || x.binding === e.binding);
    if (old) {
      if (!equal(e, old)) throw Error('conflicting receipt');
      return this.status();
    }
    if (this.pending?.key !== e.key || !e.fact ||
        !equal(Object.keys(e.fact).sort(), ['chosen','draw','hit','inspected']))
      throw Error('unbound inspection');
    const p = this.pending.plan;
    const paid = p.action >= 2;
    const sample = inspectionSample(e.fact, p.first, paid);
    // Only a failed first file and a draw in the switching interval
    // can make the chosen file differ from the direct counterfactual.
    const lift = Number(e.fact.hit) - Number(sample.hit);
    if (lift < 0 || lift > Number(paid)) throw Error('invalid rescue');
    const event = structuredClone(e);
    const next = hash([this.head, event, sample]);
    if (p.mode !== 'static' && p.mode !== 'frozen' && p.mode !== 'reset') {
      const role = p.mode === 'shuffle' ? sample.role ^ this.cfg.flips[p.index-64] : sample.role;
      const direct = {role, hit: sample.hit, disclosed: null};
      this.direct.advance(direct);
      this.signals.push(signalMask(p.mode === 'masked' ? direct : {...sample, role}));
    }
    this.reads += Number(paid);
    this.rescues += lift;
    this.head = next;
    this.journal.push(event);
    this.pending = undefined;
    return this.status();
  }

  status() {
    const gainTenths = gain*this.rescues - fee*this.reads;
    const balance = allowance + (this.cfg.mode === 'capped' ? -fee*this.reads : gainTenths);
    return {version, head: this.head, cursor: 64+this.journal.length, reads: this.reads,
      rescues: this.rescues, gainTenths, balance};
  }

  snapshot() {
    return {...this.status(), pending: structuredClone(this.pending ?? null),
      events: structuredClone(this.journal), masks: this.signals.slice(), ranking: this.rank()};
  }

  static reopen(prior: TransitionPrior, history: Sample[], cfg: Config,
                saved: ReturnType<InspectionReserve['snapshot']>) {
    if (!saved || !Array.isArray(saved.events) || saved.events.length > 32)
      throw Error('invalid inspection snapshot');
    const trial = new InspectionReserve(prior, history, cfg);
    for (const e of saved.events) {
      if (trial.plan().key !== e.key) throw Error('wrong decision in journal');
      trial.settle(e);
    }
    if (saved.pending !== null) trial.plan();
    if (!equal(saved, trial.snapshot())) throw Error('inconsistent inspection snapshot');
    return trial;
  }
}
