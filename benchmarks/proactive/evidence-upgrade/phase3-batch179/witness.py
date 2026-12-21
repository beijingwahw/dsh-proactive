"""Post-outcome exact certificate envelopes, independently checked for all subsets.
Invoke in a fresh interpreter for each archive. No measured test uses the output.
"""
import json, gzip, sys, subprocess
from math import comb
import oracle179 as o
from native179 import HERE, BASE, read, sha, check
from decision179 import build, score_audit

def run(batch):
    assert batch in (175,179,180)
    folder=BASE/f'phase3-batch{batch}'
    def trace(path):
        with gzip.open(folder/path) as f:return json.load(f)
    cfg=read(folder/'protocol.json')
    inputs=read(folder/'inputs.json')
    baseline=read(folder/'result.json')
    if batch==175:
        inputs['dates']=[x['dates'] for x in cfg['sources']]
        cfg['sources']=[dict(hash=sha(x)) for x in cfg['sources']]
    o.trace=trace
    o.DESIGN['sources']=cfg['sources']
    output=subprocess.check_output(['node','--import','tsx',HERE/'witness.mjs',str(batch)],cwd=HERE.parents[3])
    results=[]
    for i,raw in enumerate(output.splitlines()):
        x=json.loads(raw)
        assert i==x['i']
        paths=x['paths']
        assert set(paths)==set(['tree','width','one','flat'] if batch==175 else read(folder/'design.json')['policies'])
        pre=[trace(f'traces/{i}-{j}-random.json.gz')['days'] for j in range(4)]
        logs=[trace(f'native/{i}-{j}-never.json.gz') for j in range(4)]
        ctx=build(i,inputs,pre,logs,paths['tree']['root'])
        v,pairs=ctx[:2]
        n=len(pairs)
        assert len(v)==len(x['lo'])==len(x['hi'])==1<<n
        policies={}
        for mode,r in paths.items():
            assert r['root']==paths['tree']['root']
            result=score_audit(ctx,mode,r,logs[0])
            days=[e['result']['day'] for e in r['log']]
            policies[mode]=dict(days=days,choice=r['choice'],lo=result['lo'],hi=result['hi'],
                covered=max(result['lo'],-result['hi'])*10>4*len(days))
        # Only now open historical truth. TS reads authenticated file bytes,
        # Python reads the independently normalised columns.
        truth=sum(1<<j for j,(q,_) in enumerate(pairs)
                  if inputs['cases'][4*i]['values'][q['day']][q['site']]<=1000)
        assert truth==x['truth']
        all_rows=(1<<len(v))-1
        masks=[mask if truth>>j&1 else all_rows^mask for j,(_,mask) in enumerate(pairs)]
        counts=[dict(total=0,strict=0,covered=0) for k in range(n+1)]
        def visit(j,s,rows):
            if j<n:
                visit(j+1,s,rows)
                visit(j+1,s|(1<<j),rows&masks[j])
                return
            assert rows.bit_count()==1<<(n-s.bit_count())
            lo,hi=o.interval(v,rows)
            assert (lo,hi)==(x['lo'][s],x['hi'][s])
            group=counts[s.bit_count()]
            group['total']+=1
            group['strict']+=int(max(lo,-hi)>0)
            group['covered']+=int(max(lo,-hi)>4*s.bit_count())
        visit(0,0,all_rows)
        for k,c in enumerate(counts):assert c['total']==comb(n,k)
        actual=baseline['diffs']['never']['bySource'][i] if batch==175 else baseline['rows'][i]['difference']
        assert x['lo'][-1]/10==actual==x['hi'][-1]/10
        def minimum(key):return next((j for j,c in enumerate(counts) if c[key]),None)
        k=minimum('covered')
        witness=None
        if k is not None:
            s=next(s for s in range(1<<n) if s.bit_count()==k and max(x['lo'][s],-x['hi'][s])>4*k)
            witness=dict(lo=x['lo'][s]/10,hi=x['hi'][s]/10,
                answers=[dict(**q,hit=bool(truth>>j&1)) for j,(q,_) in enumerate(pairs) if s>>j&1])
            for j in range(n):
                if s>>j&1:
                    sub=s^(1<<j)
                    assert max(x['lo'][sub],-x['hi'][sub])<=4*(k-1)
        feasible=k is not None and k<=4
        assert feasible or not any(p['covered'] for p in policies.values())
        results.append(dict(source=inputs['eligible'][i],bits=n,actual=actual,bySize=counts,
             strict=minimum('strict'),covered=k,withinFour=feasible,witness=witness,policies=policies))
        print(batch,i,n,actual,minimum('strict'),k,*[(m,p['days'],p['covered']) for m,p in policies.items()
                                                    if m in ['width','tree','one','flat']],flush=True)
    assert len(results)==len(inputs['eligible'])
    return dict(postHoc=True,logicalTariffOnly=True,batch=batch,rows=results)

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    batch=int(sys.argv[1])
    value=run(batch)
    path=(BASE/'phase3-batch180' if batch==180 else HERE)/f'witness-{batch}.json'
    if sys.argv[2:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(value,f,allow_nan=False,indent=2)
    else:
        assert not sys.argv[2:]
        check(read(path),value)
