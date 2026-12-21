// Mechanism tests. Enumerate the native observation kernel instead of
// sampling it. No archived outcome is used to set parameters.
import assert from 'node:assert/strict';
import { combine, contrastSample, priorCoefficients, bound } from '../../../../src/runtime/file-paired-contrast.ts';
import { PairedFileStream } from '../../../../src/runtime/file-paired-stream.ts';
import { sample } from '../phase3-batch125/counter.mjs';
import { fileActionDistribution } from '../../../../src/runtime/file-action-sampling.ts';

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-11,JSON.stringify({a,b}));
const grid=2**48;
const H=Math.floor(.95*grid)/grid;
const cells=[[false,false],[false,true],[true,false],[true,true]];
function errors(coeff,radius){
  return cells.map(y=>{
    const d=Number(y[1])-Number(y[0]);
    let mean=0,risk=0,lossDiff=0;
    const diff=z=>(.67-z)**2-(-.33-z)**2;
    for(const first of [0,1]){
      const {probabilities:p}=fileActionDistribution([String(first),String(1-first)],String(y[first]?first:1-first));
      for(const last of [0,1]){
        const obs=y.map((v,i)=>i===first||i===last?v:null);
        const z=contrastSample(first,obs,coeff);
        assert.ok(Math.abs(z)<=radius);
        mean+=p[last]*z/2;
        risk+=p[last]*(z-d)**2/2;
        lossDiff+=p[last]*diff(z)/2;
      }
    }
    near(mean,d);
    near(lossDiff,diff(d));
    return risk;
  });
}

// With a hard output cap r, the mixed cell requires a singleton-pass
// mean a >= (2-(2-H)*r)/H. Intersect this with the variance lower bound.
const minimax=errors(undefined,bound);
const worst=Math.max(...minimax);
for(let j=0;j<=1024;j++){
  const r=1+j/1024;
  const a=(2-(2-H)*r)/H;
  const lower=Math.max(worst,H*Math.max(0,a)**2);
  const coeff=r<bound?{pass:a,fail:r,pair:r}:undefined;
  near(Math.max(...errors(coeff,r)),lower);
}
assert.ok(minimax[0]>.1);
assert.throws(()=>priorCoefficients([.5,0,0,.5]));
assert.throws(()=>priorCoefficients([1,0,.1,0]));
assert.throws(()=>priorCoefficients([.5,-.1,.4,.2]));
// Weighted optimality via perturbations preserving cellwise unbiasedness.
const L=Math.floor(.05*grid)/grid;
for(const q of [[.94,.03,.02,.01],[.002,.001,.001,.996],[.25,.25,.25,.25],[0,.9,.1,0]]){
  const optimal=priorCoefficients(q);
  const weight=v=>v.reduce((s,x,i)=>s+q[i]*x,0);
  const err=errors(optimal,2);
  assert.ok(weight(err)<=weight(minimax)+1e-12);
  if(q[3]>.99)assert.ok(Math.max(...err)>.85);
  for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++){
    const alt={pass:optimal.pass+i/10,fail:optimal.fail+j/10,pair:optimal.pair-(H*i+L*j)/(10*(2-H-L))};
    assert.ok(weight(errors(alt,3))>=weight(err)-1e-12);
  }
}

// Test strong aggregation against the direct exponential potential,
// including interior observations and adaptive adversarial experts.
for(const r of [1,bound,1.5,2]){
  const rate=1/(2*r*r);
  for(let n=0;n<256;n++){
    const t={count:0,combined:0,frozen:0,adaptive:0};
    for(let j=0;j<16;j++){
      const f=Math.sin(n+j),a=Math.cos(t.combined-j);
      const m=combine(f,a,t,r);
      const w=Math.exp(-rate*t.frozen),v=Math.exp(-rate*t.adaptive);
      near(m.weight,v/(w+v));
      for(const z of [-r,-.78,0,.43,r]){
        const direct=(w*Math.exp(-rate*(z-f)**2)+v*Math.exp(-rate*(z-a)**2))/(w+v);
        assert.ok(Math.exp(-rate*(z-m.estimate)**2)>=direct-1e-12);
      }
      const obs=(n>>j%8)&1?r:-r;
      t.combined+=(m.estimate-obs)**2;
      t.frozen+=(f-obs)**2;
      t.adaptive+=(a-obs)**2;
      t.count++;
      assert.ok(t.combined<=Math.min(t.frozen,t.adaptive)+Math.LN2/rate+1e-12);
    }
  }
}

const cfg={rule:'paired-contrast.v1',mode:'minimax',tenantId:'paired',scopes:['s0','s1'],series:'contrast',
  firstAt:10000,coins:Array(16).fill(0)};
for(const patch of [{coins:Array(16)},{coins:Array(17).fill(0)},{coins:Array(16).fill(grid)},
  {swaps:[]},{mode:'shuffle'},{mode:'other'}])assert.throws(()=>new PairedFileStream({...cfg,...patch}));
const stream=new PairedFileStream(cfg);
let changes=[],events=0;
for(let i=0;i<96;i++){
  const p=stream.plan(10000+i*3000);
  const d=await sample(i,i<32?[300,1500]:[1500,300],p.ordered,p.enable,
    i===32?0:p.enable?grid-1:grid/2,cfg.tenantId,cfg.series);
  if(i>=32){
    assert.equal(p.contrast.totals.count,events);
    if(!p.enable&&p.contrast.first===1)changes.push(i);
    const changed=structuredClone(p);
    changed.contrast.totals.adaptive+=.1;
    assert.throws(()=>stream.settle(changed,d));
  }
  const out=stream.settle(p,d);
  if(i>=32&&p.enable){
    if(i===32)assert.deepEqual(out.labels,[false,null]);
    else assert.deepEqual(out.labels,[false,true]);
    near(out.observation.sample,bound);
    events++;
    out.observation.totals.count=99;
  }
  assert.equal(stream.snapshot().contrasts.count,events);
}
assert.ok(changes.length>0&&changes.at(-1)===95);
assert.equal(events,16);
console.log({worst,bound,firstChange:changes[0],events});
