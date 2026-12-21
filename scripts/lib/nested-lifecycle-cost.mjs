// Independent raw-OS accounting. Child roots must represent disjoint sibling
// job trees; callers prove command/attempt ownership, not just arithmetic.
import assert from 'node:assert/strict';import {scoreProcessTree} from './process-tree-cost.mjs';
export function allocateNestedLifecycleCost({outer,children,shares}){
 assert.ok(outer&&Array.isArray(children)&&children.length>0);const ids=children.map(c=>c.id);
 assert.equal(new Set(ids).size,ids.length);assert.deepEqual(Object.keys(shares).sort(),[...ids].sort());
 assert.ok(Object.values(shares).every(v=>Number.isFinite(v)&&v>=0));assert.ok(Math.abs(Object.values(shares).reduce((a,b)=>a+b,0)-1)<1e-12);
 const parent=scoreProcessTree(outer.report,outer.rawRequest);assert.ok(parent.identifiable&&parent.success&&parent.withinBudget);
 const pm=outer.report.measurement,start=BigInt(pm.startTicks),end=BigInt(pm.endTicks),frequency=pm.frequency;
 const runs=new Set([outer.report.runId]),lifetimes=new Set([JSON.stringify([pm.rootPid,pm.startTicks,pm.endTicks])]);
 const scored=children.map(c=>{
  const cost=scoreProcessTree(c.report,c.rawRequest);assert.ok(cost.identifiable&&cost.success&&cost.withinBudget);
  const m=c.report.measurement,begin=BigInt(m.startTicks),finish=BigInt(m.endTicks),life=JSON.stringify([m.rootPid,m.startTicks,m.endTicks]);
  assert.equal(m.frequency,frequency);assert.ok(begin>=start&&finish<=end,'child outside original parent lifetime');
  assert.ok(!runs.has(c.report.runId)&&!lifetimes.has(life),'duplicate native cost claim');runs.add(c.report.runId);lifetimes.add(life);
  return {id:c.id,cost,begin,finish};
 });
 const sumCPU=scored.reduce((n,c)=>n+c.cost.cpuMs,0),sumWall=scored.reduce((n,c)=>n+c.cost.wallMs,0);
 assert.ok(parent.cpuMs>=sumCPU,'child CPU exceeds parent');
 assert.ok(parent.totalProcesses>=1+scored.reduce((n,c)=>n+c.cost.totalProcesses,0),'overlapping or incomplete sibling job counts');
 const intervals=scored.map(c=>[c.begin,c.finish]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 let currentStart=intervals[0][0],currentEnd=intervals[0][1],covered=0n;
 for(const [a,b]of intervals.slice(1)){if(a>currentEnd){covered+=currentEnd-currentStart;currentStart=a;currentEnd=b;}else if(b>currentEnd)currentEnd=b;}
 covered+=currentEnd-currentStart;const outside=end-start-covered;assert.ok(outside>=0n);
 const coveredWallMs=Number(covered)*1000/frequency,wallMs=Number(outside)*1000/frequency,cpuMs=parent.cpuMs-sumCPU;
 const overhead={cpuMs,wallMs,cost:.001*cpuMs+.0001*wallMs};
 const allocations=Object.fromEntries(scored.map(c=>{const cpu=c.cost.cpuMs+shares[c.id]*cpuMs,wall=c.cost.wallMs+shares[c.id]*wallMs;return [c.id,{cpuMs:cpu,wallMs:wall,cost:.001*cpu+.0001*wall,share:shares[c.id],own:c.cost,sharedCPU:shares[c.id]*cpuMs,sharedWall:shares[c.id]*wallMs}];}));
 const totalAttributedCost=Object.values(allocations).reduce((n,a)=>n+a.cost,0),parallelOccupancyPremium=.0001*(sumWall-coveredWallMs);
 assert.ok(parallelOccupancyPremium>=-1e-9);assert.ok(Math.abs(totalAttributedCost-parent.cost-parallelOccupancyPremium)<=1e-8);
 return {version:'nested-lifecycle-cost.v1',outer:parent,overhead,coveredWallMs,sumChildWallMs:sumWall,allocations,totalAttributedCost,parallelOccupancyPremium,
  wallSemantics:'sum of arm response-time occupancy plus shared time outside the union of arm lifetimes; not single study makespan',fullSystemCostsMeasured:false};
}
