import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {RevisionHistory, planTransfer} from '../../../../src/runtime/revision-transfer.ts';
import {startDeclaredReview} from '../../../../scripts/lib/declared-release-worker.mjs';

const training = JSON.parse(readFileSync(new URL('./source.json',import.meta.url)));
const keyOf = ({name,version,integrity,digest}) => JSON.stringify([name,version,integrity,digest]);

// Grant bytes and durable verdict files are the worker's only evidence of completion.
class ReviewObserver {
  history = new RevisionHistory();
  seen = new Set();
  grants = new Map();
  uses = 0;
  current;
  constructor(settings) { this.settings = settings; }

  accept(m) {
    if (m.stage === 'start') {
      this.settleWeek();
      this.current = {ref:m.ref, offers:[]};
      this.history.begin(keyOf(m.ref),m.index);
    } else if (m.stage === 'bytes') {
      const bytes = Buffer.from(m.base64,'base64'), ref = this.current.ref;
      assert.equal(createHash('sha256').update(bytes).digest('hex'),ref.digest);
      const doc = JSON.parse(bytes);
      assert.deepEqual([doc.name,doc.version],[ref.name,ref.version]);
      assert.ok(!this.grants.has(m.decisionId));
      this.grants.set(m.decisionId,{key:keyOf(ref),range:doc.dependencies?.[this.settings.provider]});
    } else if (m.stage === 'offer') {
      this.current.offers.push(m.version);
    } else if (m.stage === 'close') {
      this.settleWeek();
    }
  }

  settleWeek() {
    if (!this.current) return;
    const {ref, offers} = this.current, verified = new Map();
    if (offers.length) {
      for (const name of readdirSync('goals')) {
        if (this.seen.has(name)) continue;
        const goal = JSON.parse(readFileSync('goals/'+name));
        const grant = this.grants.get(goal.source);
        assert.equal(name,goal.decision+'.json');
        assert.equal(goal.schema,'revision-verdict.v1');
        assert.deepEqual([goal.tenant,goal.provider,goal.ref],[this.settings.tenant,this.settings.provider,ref]);
        assert.equal(grant?.key,keyOf(ref));
        assert.ok(offers.includes(goal.version) && !verified.has(goal.version));
        assert.equal(goal.allowed,declaredVerdict(grant.range,goal.version));
        verified.set(goal.version,goal.decision);
        this.seen.add(name);
      }
    }
    this.history.finishWeek(offers.map(version=>({goal:verified.get(version) ?? null})));
  }

  forecast(decision) {
    if (!this.history.atRisk) return null;
    const p = planTransfer(training.paths,this.history.completed,{...decision,context:this.history.context,
      age:this.history.age},this.settings.arm);
    this.uses += p.evidence.length;
    return p;
  }
}

// Compare the first unequal version component exactly, including 0.x caret ranges.
function declaredVerdict(range, version) {
  assert.equal(typeof range,'string');
  assert.match(range,/^[~^]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  const prefix = /^[~^]/.test(range) ? range[0] : '';
  const base = range.slice(prefix.length).split('.').map(BigInt), v = version.split('.').map(BigInt);
  const k = base.findIndex((part,i)=>part !== v[i]);
  if (k < 0) return true;
  if (!prefix || v[k] < base[k]) return false;
  const fixed = prefix === '~' ? 1 : base[0] > 0n ? 0 : base[1] > 0n ? 1 : 2;
  return k > fixed;
}

let observer;
process.on('message', m=>{
  if (m.stage === 'open') {
    if (!['prefetch','reactive'].includes(m.arm)) observer = new ReviewObserver(m);
  } else {
    observer?.accept(m);
  }
});
startDeclaredReview({policyVersion:'revision-transfer.v1', worldPolicyForArm:()=>observer && ({
  observe() {},
  forecast:d=>observer.forecast(d),
  get modelUpdates() { return observer.uses; },
})});
