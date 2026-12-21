// Trusted-host OS samples, independently scored; never accept the worker's fee.
import assert from 'node:assert/strict';import crypto from 'node:crypto';
export function scoreProcessTree(report,rawRequest){
  assert.equal(report.version,'process-tree-report.v1');assert.equal(typeof rawRequest,'string');
  assert.equal(report.requestSha256,crypto.createHash('sha256').update(rawRequest).digest('hex'));const q=JSON.parse(rawRequest);assert.deepEqual(report.request,q);
  assert.equal(q.version,'process-tree-request.v1');for(const n of [q.budget.cpuMs,q.budget.wallMs])assert.ok(Number.isFinite(n)&&n>0);
  if(report.status!=='observed')return {identifiable:false,cost:null,reason:'complete OS job lifetime unavailable',status:report.status};
  const m=report.measurement;assert.ok(m);assert.equal(m.clock,'QueryPerformanceCounter');assert.equal(m.scope,'windows-job-tree-through-zero-active');assert.equal(m.suspendedBeforeAssignment,true);assert.equal(m.breakawayAllowed,false);
  for(const n of [m.user100ns,m.kernel100ns,m.frequency,m.rootExitCode,m.totalProcesses,m.activeProcesses,m.rootPid,m.peakActiveProcesses])assert.ok(Number.isSafeInteger(n)&&n>=0);
  assert.equal(m.activeProcesses,0);assert.ok(m.totalProcesses>=1&&m.frequency>0&&m.rootPid>0);assert.equal(report.rootPid,m.rootPid);
  assert.ok(/^\d+$/.test(m.startTicks)&&/^\d+$/.test(m.endTicks));const delta=BigInt(m.endTicks)-BigInt(m.startTicks);assert.ok(delta>=0n&&delta<=BigInt(Number.MAX_SAFE_INTEGER));
  const cpuMs=(m.user100ns+m.kernel100ns)/10000,wallMs=Number(delta)*1000/m.frequency;
  for(const [actual,expected]of [[m.cpuMs,cpuMs],[m.wallMs,wallMs]])assert.ok(Number.isFinite(actual)&&Math.abs(actual-expected)<=1e-6,'reported process total contradicts raw clocks');
  assert.ok(['none','cpu-budget','wall-budget'].includes(m.termination));if(m.termination==='cpu-budget')assert.ok(cpuMs>q.budget.cpuMs);if(m.termination==='wall-budget')assert.ok(wallMs>q.budget.wallMs);
  return {identifiable:true,cpuMs,wallMs,cost:.001*cpuMs+.0001*wallMs,totalProcesses:m.totalProcesses,rootExitCode:m.rootExitCode,termination:m.termination,withinBudget:cpuMs<=q.budget.cpuMs&&wallMs<=q.budget.wallMs,success:m.rootExitCode===0&&m.termination==='none'};
}
