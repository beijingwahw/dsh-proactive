import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import type {DatabaseSync} from 'node:sqlite';
import {CounterfactualDecisionLedger, type CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import {OperationLedger, OperationPersistenceError, operationBinding, operationId} from './operation-ledger.js';
import {declarationStatus} from './release-triage.js';
import {SKIP_REVIEW} from './selective-release-review.js';
import {selectTransportReview} from './transported-release-review.js';
import {allocateReview, reviewPeriod, validateReviewBudget, type PriorOffer, type ReviewBudget} from './release-review-allocation.js';
import {applyDeliveryForecast, type DeliveryObservation} from './release-review-delivery.js';
import {lagForecast, lagSlate} from './release-review-lag.js';
import {discoverRevision, pinForecast} from './release-review-pin.js';

export interface ReleaseReviewConfig {catalogRoot: string; calibrateThrough?: number; probeMajorChanges?: boolean; reviewBudget?: ReviewBudget | false}
interface Candidate {name: string; version: string; digest: string}
interface Window {tenant: string; provider: string; at: number; upstream: string; candidates: Candidate[]}
interface ReviewContext extends Window {price: number; evaluation: boolean; evidenceCursor: number; reason: string; delivery?: ReturnType<typeof applyDeliveryForecast>}
type Receipt = CounterfactualDecisionReceipt & {context: ReviewContext};
interface Grant {seq: number; operation: string; attempt: string; bytes: Uint8Array | null; failure: string | null; elapsed: number}
type History = Parameters<typeof selectTransportReview>[1][number][];

export const RELEASE_REVIEW_PRICE = .25;
const price = RELEASE_REVIEW_PRICE;
const limit = 65536;
const policy = 'transported-release-review.v2/range';
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function packageName(s: unknown): s is string {
  return typeof s === 'string' && s.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(s)
    && !['constructor','prototype','__proto__'].includes(s);
}
const version = (s: unknown): s is string => typeof s === 'string' && s.length <= 128 && stable.test(s);
const hashWindow = (tenant: string, provider: string, at: number) => sha(JSON.stringify([tenant, provider, at]));

/** Both directories are host-owned. No argument supplied by a tool caller is used as a file path. */
function asset(root: string, area: 'members' | 'offers', digest: string): Buffer {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('invalid asset digest');
  const canonicalRoot = fs.realpathSync(root);
  const directory = path.join(canonicalRoot, area);
  if (fs.realpathSync(directory) !== directory) throw Error('invalid catalog directory');
  const file = path.join(directory, digest + '.json');
  if (!fs.lstatSync(file).isFile()) throw Error('invalid catalog entry');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size < 1 || info.size > limit) throw Error('invalid catalog member size');
    const buf = Buffer.alloc(info.size + 1);
    let used = 0;
    while (used < buf.length) {
      const n = fs.readSync(fd, buf, used, buf.length - used, null);
      if (!n) break;
      used += n;
    }
    if (used !== info.size) throw Error('catalog member changed during read');
    return buf.subarray(0, used);
  } finally { fs.closeSync(fd); }
}

function offer(config: ReleaseReviewConfig, tenant: string, provider: string, at: number): Window {
  const raw = JSON.parse(asset(config.catalogRoot, 'offers', hashWindow(tenant, provider, at)).toString('utf8'));
  if (raw?.schema !== 'release-offer.v1' || raw.tenant !== tenant || raw.provider !== provider || raw.at !== at
      || !version(raw.upstream) || !Array.isArray(raw.candidates) || !raw.candidates.length)
    throw Error('invalid release offer');
  const candidates: Candidate[] = raw.candidates.map((r: Candidate) => {
    if (!r || !packageName(r.name) || !version(r.version) || typeof r.digest !== 'string' || !/^[a-f0-9]{64}$/.test(r.digest))
      throw Error('invalid release candidate');
    return {name: r.name, version: r.version, digest: r.digest};
  });
  if (new Set(candidates.map(r => r.name)).size !== candidates.length) throw Error('duplicate release candidate');
  return {tenant, provider, at, upstream: raw.upstream, candidates};
}

function classify(d: Receipt, bytes: Uint8Array) {
  const ref = d.context.candidates.find(r => r.name === d.chosenModel);
  if (!ref || bytes.length < 1 || bytes.length > limit || sha(bytes) !== ref.digest) return null;
  let manifest;
  try { manifest = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); } catch { return null; }
  if (manifest?.name !== ref.name || manifest.version !== ref.version) return null;
  const deps = manifest.dependencies;
  if (deps !== undefined && (deps === null || typeof deps !== 'object' || Array.isArray(deps))) return null;
  const range: unknown = deps && Object.hasOwn(deps,d.context.provider) ? deps[d.context.provider] : null;
  return {sourceDecision: d.id, consumer: ref.name, version: ref.version, digest: ref.digest, upstream: d.context.upstream,
    range, status: declarationStatus(range,d.context.upstream)};
}

function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

const tables = `
  CREATE TABLE IF NOT EXISTS decisions (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, provider TEXT NOT NULL, at INTEGER NOT NULL,
    receipt TEXT NOT NULL, elapsed REAL NOT NULL, UNIQUE(tenant,provider,at)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS grants (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, decision TEXT NOT NULL UNIQUE REFERENCES decisions(id),
    operation TEXT NOT NULL UNIQUE, attempt TEXT NOT NULL UNIQUE, bytes BLOB, failure TEXT, elapsed REAL NOT NULL,
    CHECK ((bytes IS NULL) = (failure IS NOT NULL))
  ) STRICT;
`;

function paidHistory(db: DatabaseSync, tenant: string, provider: string, trackDelivery: boolean) {
  const facts: History = [];
  const observations: DeliveryObservation[] = [];
  const purchased = new Map<string, number>();
  let cursor = 0;
  let priorPaidMajor: bigint | null = null;
  const rows = db.prepare('SELECT d.receipt,g.seq,g.bytes FROM grants g JOIN decisions d ON d.id=g.decision WHERE d.tenant=? AND d.provider=? ORDER BY g.seq');
  for (const r of rows.iterate(tenant,provider)) {
    const d: Receipt = JSON.parse(r.receipt as string);
    cursor = Number(r.seq);
    const major = BigInt(d.context.upstream.split('.')[0]);
    if (priorPaidMajor === null || major > priorPaidMajor) priorPaidMajor = major;
    purchased.set(d.chosenModel, (purchased.get(d.chosenModel) ?? 0) + 1);
    const goal = r.bytes instanceof Uint8Array ? classify(d,r.bytes) : null;
    if (trackDelivery) observations.push({receipt:d.id,consumer:d.chosenModel,retrieved:r.bytes instanceof Uint8Array,
      adjudicable:goal !== null && goal.status !== 'unsupported'});
    if (goal && goal.status !== 'unsupported') facts.push({receipt:d.id, consumer:goal.consumer, consumerVersion:goal.version, upstream:goal.upstream, range:goal.range,
      hit:goal.status === 'excluded' ? 1 : 0, evaluation:d.context.evaluation});
  }
  return {facts, purchased, cursor, priorPaidMajor, observations};
}

export class ReleaseReviewRuntime {
  private readonly pendingProjection = new Set<string>();
  constructor(private readonly config: ReleaseReviewConfig, private readonly database: string, private readonly operations: OperationLedger) {
    if ((config.probeMajorChanges !== undefined && typeof config.probeMajorChanges !== 'boolean') || typeof config.catalogRoot !== 'string' || !config.catalogRoot ||
        (config.calibrateThrough !== undefined && !Number.isSafeInteger(config.calibrateThrough))) throw Error('invalid release review configuration');
    if (config.reviewBudget !== undefined && config.reviewBudget !== false) validateReviewBudget(config.reviewBudget);
    this.config = {...config, catalogRoot: path.resolve(config.catalogRoot), reviewBudget: config.reviewBudget && {...config.reviewBudget}};
  }

  run(tenant: string, provider: string, at: number, signal?: AbortSignal) {
    if (!tenant || !packageName(provider) || !Number.isSafeInteger(at) || at < 0 || at > Date.now()
        || at % 86400000 !== 0 || new Date(at).getUTCDay() !== 0) throw Error('invalid release review window');
    signal?.throwIfAborted();
    const {DatabaseSync: Open} = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const db = new Open(this.database);
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
      db.exec(tables);
      const {decision, elapsed} = transaction(db, () => this.capture(db,tenant,provider,at));
      if (decision.chosenModel === SKIP_REVIEW) return {decision, operationId:null, attemptId:null, evidenceKind:'not-executed', projection:'not-required',
        goal:null, readCost:0, net:0, reasoningMs:elapsed, actionMs:0};
      return this.grant(db, decision, elapsed, signal);
    } finally { db.close(); }
  }

  private capture(db: DatabaseSync, tenant: string, provider: string, at: number) {
    const old = db.prepare('SELECT receipt, elapsed FROM decisions WHERE tenant=? AND provider=? AND at=?').get(tenant,provider,at);
    if (old) return {decision:JSON.parse(old.receipt as string) as Receipt, elapsed:Number(old.elapsed)};
    const start = performance.now();
    const last = db.prepare('SELECT MAX(at) AS at, MIN(at) AS firstAt FROM decisions WHERE tenant=? AND provider=?').get(tenant,provider);
    if (last?.at !== null && Number(last?.at) > at) throw Error('new release offer precedes admitted window');
    const window = offer(this.config,tenant,provider,at);
    const evaluation = this.config.calibrateThrough === undefined || at > this.config.calibrateThrough;
    const reviewBudget = this.config.reviewBudget;
    const mode = reviewBudget && reviewBudget.allocation;
    const scoped = mode === 'delivery-major';
    const usePin = mode === 'delivery-pin' || mode === 'delivery-pin-probe';
    const tryRevision = mode === 'delivery-lag-probe' || mode === 'delivery-pin-probe';
    const useLag = mode === 'delivery-lag' || mode === 'delivery-lag-info' || usePin || tryRevision;
    const learnDelivery = mode === 'delivery' || scoped || useLag;
    const withDelivery = learnDelivery || mode === 'delivery-prior';
    const {facts, purchased, cursor, priorPaidMajor, observations} = paidHistory(db,tenant,provider,learnDelivery);
    const lag = useLag ? lagForecast(window.upstream,window.candidates,facts) : undefined;
    const plan = selectTransportReview({version:window.upstream, candidates:window.candidates, evaluation},lag ? [] : facts,{arm:scoped ? 'range-major' : 'range',price});
    if (lag) for (const [name, item] of Object.entries(lag.candidates)) plan.predictions[name] = item.probability;
    const pin = usePin ? pinForecast(window.upstream,window.candidates,facts,plan.predictions) : undefined;
    if (pin) for (const [name,item] of Object.entries(pin.candidates)) plan.predictions[name] = item.conditionalHit;
    const names = window.candidates.map(c => c.name);
    const delivery = withDelivery ? applyDeliveryForecast(plan,names,observations,learnDelivery,evaluation,price) : undefined;
    // A charged failure counts towards calibration rotation but supplies no training label.
    if (!evaluation && purchased.size) plan.chosen = [...names].sort().reduce((a,b) =>
      (purchased.get(b) ?? 0) < (purchased.get(a) ?? 0) ? b : a);
    const probe = this.config.probeMajorChanges === true;
    if (probe && plan.chosen === SKIP_REVIEW && priorPaidMajor !== null &&
        BigInt(window.upstream.split('.')[0]) > priorPaidMajor) {
      plan.chosen = [...names].sort().reduce((best, name) =>
        plan.predictions[name]! > plan.predictions[best]! ? name : best);
      plan.reason = 'major-change-probe';
    }
    let allocation: ReturnType<typeof allocateReview>['allocation'] | undefined;
    let information: ReturnType<typeof allocateReview>['information'];
    let discovery: ReturnType<typeof discoverRevision> | undefined;
    if (reviewBudget) {
      const {start,sampleFrom} = reviewPeriod(at,reviewBudget.periodWeeks);
      const preceding: PriorOffer[] = [];
      const rows = db.prepare('SELECT receipt FROM decisions WHERE tenant=? AND provider=? AND at>=? AND at<? ORDER BY at');
      for (const row of rows.iterate(tenant,provider,Math.min(start,sampleFrom),at)) {
        const d = JSON.parse(row.receipt as string) as Receipt;
        preceding.push({at:d.context.at,id:d.id,version:d.context.upstream,chosen:d.chosenModel,predictions:{...d.predictions},
          compatibleBids: Boolean(d.context.delivery) === withDelivery,
          ...(mode === 'delivery-lag-info' ? {lagSlate:lagSlate(d.context.upstream,d.context.candidates)} : {})});
      }
      const result = allocateReview(reviewBudget,at,Number(last?.firstAt ?? at),window.upstream,price,plan,facts,preceding,lag);
      plan.chosen = result.chosen;
      plan.reason = result.reason;
      allocation = result.allocation;
      information = result.information;
      if (tryRevision && evaluation) {
        const committed = new Map<string,string>();
        const prior = db.prepare("SELECT id,json_extract(receipt,'$.chosenModel') AS name FROM decisions WHERE tenant=? AND provider=? ORDER BY at");
        for (const row of prior.iterate(tenant,provider)) {
          const name = String(row.name);
          if (name !== SKIP_REVIEW && !committed.has(name)) committed.set(name,String(row.id));
        }
        discovery = discoverRevision(window.upstream,window.candidates,committed,allocation.available,plan.chosen);
        if (discovery.probe) {
          plan.chosen = discovery.probe;
          plan.reason = 'revision-discovery';
        }
      }
    }
    names.push(SKIP_REVIEW);
    const ledger = new CounterfactualDecisionLedger({deliveryEnabled:false});
    const decision = ledger.capture({nodeId:'review1.'+hashWindow(tenant,provider,at), taskType:'weekly-release-review',
      policyVersion:policy+(probe ? '/major-probe.v1' : '')+(allocation ? '/credits.v1/'+allocation.allocation : ''), chosenModel:plan.chosen, candidates:names, predictions:plan.predictions,
      behaviorProbabilities:Object.fromEntries(names.map(n => [n,Number(n===plan.chosen)])),
      budget:{tokens:0,cost:price,wallClockMs:null}, context:{...window,price,evaluation,evidenceCursor:cursor,reason:plan.reason,
        ...(delivery ? {delivery} : {}),
        ...(plan.scope ? {scope:plan.scope} : {}),
        ...(lag ? {lag} : {}), ...(information ? {information} : {}),
        ...(pin ? {pin} : {}), ...(discovery ? {discovery} : {}),
        ...(probe ? {priorPaidMajor:priorPaidMajor?.toString() ?? null} : {}), ...(allocation ? {allocation} : {})}}) as Receipt;
    const elapsed = performance.now()-start;
    db.prepare('INSERT INTO decisions VALUES (?,?,?,?,?,?)').run(decision.id,tenant,provider,at,JSON.stringify(decision),elapsed);
    return {decision, elapsed};
  }

  private grant(db: DatabaseSync, d: Receipt, reasoningMs: number, signal?: AbortSignal) {
    const {tenant,provider,upstream} = d.context;
    const ref = d.context.candidates.find(c => c.name === d.chosenModel)!;
    const identity = {tenantId:tenant, instanceId:d.nodeId, occurrence:'read/'+ref.name+'@'+ref.version};
    const id = operationId(identity);
    const binding = operationBinding('release-review/local-manifest-grant.v1',{receipt:d.id,provider,upstream,ref});
    const query = db.prepare('SELECT seq,operation,attempt,bytes,failure,elapsed FROM grants WHERE decision=?');
    const g = transaction(db, (): Grant => {
      const stored = query.get(d.id) as unknown as Grant | undefined;
      if (stored) return stored;
      if (!Number.isFinite(d.context.price) || d.context.price < 0 || d.context.price > price || d.context.price !== d.budget.cost)
        throw Error('frozen purchase exceeds current allocation or conflicts with its reservation');
      signal?.throwIfAborted();
      const prior = this.operations.get(id);
      if (prior) {
        if (prior.binding !== binding || prior.cancelRequested || ['tool-completed','effect-confirmed','goal-verified'].includes(prior.state))
          throw Error('release grant conflicts with confirmed or cancelled operation');
        // This transaction holds the grant writer lock. Absence proves no local paid grant committed.
        // Immutable file bytes might previously have been read during an interrupted transaction.
        if (prior.state === 'in-flight') {
          const attempt = prior.attempts.find(a => a.state==='in-flight')!;
          this.operations.finish(id,attempt.id,'outcome-unknown','purchase-transaction-interrupted');
        }
        if (this.operations.get(id)?.state === 'outcome-unknown') this.operations.reconcile(id,{state:'not-executed',evidence:'exclusive-query-no-committed-local-grant'});
      }
      const lease = this.operations.begin(identity,binding);
      const start = performance.now();
      let bytes: Buffer | null = null, failure: string | null = null;
      try { bytes=asset(this.config.catalogRoot,'members',ref.digest); }
      catch { failure='local-member-unavailable'; }
      const elapsed = performance.now()-start;
      const result = db.prepare('INSERT INTO grants(decision,operation,attempt,bytes,failure,elapsed) VALUES (?,?,?,?,?,?)')
        .run(d.id,id,lease.attemptId,bytes,failure,elapsed);
      return {seq:Number(result.lastInsertRowid),operation:id,attempt:lease.attemptId,bytes,failure,elapsed};
    });
    if (g.operation !== id) throw Error('release grant operation mismatch');
    const goal = g.bytes ? classify(d,g.bytes) : null;
    const hit = goal?.status === 'excluded';
    const current = this.operations.get(id);
    const attempt = current?.attempts.find(a => a.id === g.attempt);
    if (current && current.binding !== binding) throw Error('release grant binding mismatch');
    const state = hit ? 'goal-verified' : 'effect-confirmed';
    const evidence = g.bytes ? sha(g.bytes) : g.failure!;
    let projection = 'pending';
    if (attempt) {
      // Re-persist on replay: a previous finish may have advanced memory only.
      try {
        if (this.pendingProjection.has(id) || attempt.state !== state || attempt.receiptId !== d.id || attempt.evidence !== evidence)
          this.operations.finish(id, g.attempt, state, evidence, d.id);
        this.pendingProjection.delete(id);
        projection = 'recorded';
      } catch (error) {
        if (!(error instanceof OperationPersistenceError)) throw error;
        this.pendingProjection.add(id);
      }
    }
    // Old receipts retain their original adjudication on replay. New decisions learn only from assessable declarations.
    const assessed = goal && (goal.status !== 'unsupported' || d.policyVersion.startsWith('transported-release-review.v1/'));
    return {projection,decision:d,operationId:id,attemptId:g.attempt,evidenceKind:g.failure?'infrastructure-failure':assessed?'tool-completed':'capability-failure',
      goal,readCost:d.context.price,net:assessed?Number(hit)-d.context.price:null,reasoningMs,actionMs:g.elapsed};
  }
}
