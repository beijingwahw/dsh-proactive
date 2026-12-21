import assert from 'node:assert/strict';
import { OptionInspection } from '../../../../src/runtime/file-inspection-option-controller.ts';
import { FILE_INFORMATION_COST } from '../../../../src/runtime/file-change-contract.ts';
import { MatchedInspection } from '../../../../src/runtime/file-inspection-factorial.ts';

// Equal marginals make direct evidence uninformative. Seeing 00 versus
// 01 after a direct miss separates the components. The rival is nearly
// deterministic in component 3. All numbers below come from the raw table.
const cells = [[49,1,1,49],[1,49,49,1],[30,20,20,30]].map(r=>r.map(x=>x/100));
const weights = [[.49,.49,.02],[.01,.01,.98]];
const args = ['f'.repeat(64),['a'.repeat(16),'b'.repeat(16)],cells,weights];
const m = new OptionInspection('both',...args);
const start=m.offer();
assert.equal(start.baseline,0);
assert.equal(m.admit(1).decision.choice,1);
const loss=[{draw:2**47,chosen:0,hit:false,inspected:null},
            {draw:2**47,chosen:0,hit:true,inspected:true}];
assert.equal(m.settle(loss).bound.floor,-105);
const r=m.offer(), a=r.alternatives;
const p=.49*.02+.49*.98+.02*.4;
const fail=(.49*.98*.01+.49*.02*.49+.02*.6*.2)/(1-p);
const rival=.01*.01+.01*.49+.98*.2;
const expected=(1-p)*10.5*.9*(rival-fail)-.4;
assert.equal(FILE_INFORMATION_COST,.4);
assert.ok(expected>0 && expected<3.6);
assert.equal(a.pass.floor,-109);
assert.equal(a.fail.floor,-4);
assert.ok(Math.abs(a.certificate.lowerValue-expected)<1e-10,
  'wrong unit: expected '+expected+' credits, got '+a.certificate.lowerValue);
assert.equal(a.certificate.decision,'query-now');
assert.deepEqual(r.probabilities,[0,1]);
assert.throws(()=>m.admit(1));
const answer={operation:r.next.operation,revision:r.next.revision,qualifies:false};
assert.throws(()=>m.accept({...answer,revision:'e'.repeat(64)}));
m.accept(answer);
m.accept(answer);
assert.throws(()=>m.accept({...answer,qualifies:true}));
const plan=m.admit(2);
assert.equal(plan.decision.choice,1);
assert.equal(plan.authorization.start,-4);
assert.equal(plan.authorization.reserve,105);
assert.equal(plan.authorization.allowed,true);
assert.equal(m.settle(loss).bound.floor,-109);
// A caller cannot force an unauthorized allocation once the floor binds.
const guarded=new MatchedInspection('unpaid',...args);
guarded.offer();
guarded.admit(1);
guarded.settle(loss);
guarded.offer();
assert.equal(guarded.admit(1,1).decision.choice,0);
console.log({expected, fee:FILE_INFORMATION_COST, permitted:true});
