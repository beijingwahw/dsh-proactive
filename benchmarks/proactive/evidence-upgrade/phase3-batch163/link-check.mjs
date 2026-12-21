// Deliberately project to paid and dispatched facts before linking.
// Run only after the native scorer has authenticated every receipt.
import { revisionBounds, auditDecision } from '../../../../src/runtime/file-inspection-revision-bounds.ts';
import { FILE_ACTION_GRID as G } from '../../../../src/runtime/file-action-sampling.ts';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
const raw=name=>readFileSync(new URL(name,import.meta.url));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const protocol=digest(raw('protocol.json'));
assert.equal(protocol,raw('protocol.sha256').toString().trim());
const cfg=JSON.parse(raw('protocol.json'));
const cases=new Map(cfg.cases.map(c=>[c.key,c]));
const meta=cfg.sources.map((source,i)=>{
  const bytes=raw('meta-'+i+'.json');
  assert.equal(digest(bytes),source.hash);
  return JSON.parse(bytes);
});
const rows=[],index=new Map();
for(let k=0;k<4;k++){
  const t=JSON.parse(gunzipSync(raw('traces/'+k+'-behavior.json.gz')));
  assert.equal(t.protocol,protocol);
  assert.equal(t.panel,k);
  assert.equal(t.cfg.mode,'behavior');
  assert.equal(t.days.length,96);
  for(const [i,day] of t.days.entries()){
    if(i<48)continue;
    const date=new Date(Date.UTC(2026,9,29+i-48)).toISOString().slice(0,10);
    const {key,plan:{menu,lottery},tasks}=JSON.parse(day.admission);
    for(const [j,{fact}] of day.windows.entries()){
      const c=cases.get(t.cfg.streams[j]);
      assert.equal(2*c.repeat+c.order,k);
      assert.equal(tasks[j].key,key);
      assert.equal(tasks[j].tenantId,t.cfg.tenantId);
      assert.equal(tasks[j].stream,c.key);
      assert.equal(tasks[j].index,i);
      const source=cfg.sources[c.source];
      const snapshots=source.sites.map(site=>meta[c.source].index[site]
        .filter(([at])=>at.slice(0,10)===date).sort().at(-1)[1]);
      // Protocol, source and deterministic materialization together fix
      // normalization across all four repeated panels. No file values read.
      const revision={tenant:t.cfg.tenantId,protocol,source:source.hash,snapshots,date,
        normalization:digest(JSON.stringify([protocol,source.hash,digest(raw('data.py'))])),
        metric:'valid-config-change.v1'};
      index.set(source.hash,c.source);
      const target=[0,0,0,0];
      for(const [a,row] of menu.table.entries())target[row.actions[j]]+=G*menu.envelope.probabilities[a];
      rows.push({receipt:digest(JSON.stringify([key,c.key])),revision,order:c.order,draw:fact.draw,
        hit:fact.hit,observed:fact.chosen,inspected:fact.inspected,
        selected:menu.table[lottery.choice].actions[j],direct:menu.table[menu.direct].actions[j],target});
    }
  }
}
const x=revisionBounds(rows);
const y=JSON.parse(raw('linked.json'));
assert.equal(x.groups,240);
assert.equal(x.paired,y.both);
assert.equal(x.unresolved.length,y.remaining.length);
assert.ok(x.interval.every((v,i)=>Math.abs(v-y.shared[i])<1e-9));
for(const item of x.unresolved){
  const match=y.remaining.find(r=>r.date===item.revision.date&&r.source===index.get(item.revision.source));
  assert.ok(Math.abs(item.low-match.lo)<1e-9&&Math.abs(item.high-match.hi)<1e-9);
  console.log(item.revision.date,index.get(item.revision.source),item.site,item.reduction);
}
// Split all repeated versions, and the wider original bounds must return.
const apart=revisionBounds(rows.map(r=>({...r,revision:{...r.revision,tenant:r.receipt}})));
assert.equal(apart.groups,rows.length);
assert.ok(apart.interval.every((v,i)=>Math.abs(v-y.individual[i])<1e-9));

const stop=auditDecision(x,.4);
assert.equal(stop.loss,0);
assert.equal(stop.read,null);
const pending=auditDecision(apart,.4);
console.log('Before sharing',pending.loss,pending.read?.netReduction,'after sharing',stop);
