"""Closed-loop verification against the actual no-read trajectory, at every prefix."""
from concurrent.futures import ProcessPoolExecutor
from math import fsum
import sys,json
from native181 import HERE,BASE,DESIGN,MODES,PRIOR,trace,check,read,prefix,score,materialize

FIELDS=('logical','integrated','net','late','hits','reads','rescued','brier','priceBrier')
SHARED=('reserve','capped','masked','support')
def paired(rows,ref,mode):
    path=[]
    gap=0
    for r,b in zip(rows,ref,strict=True):
        assert r['first']==b['first'] and not b['paid']
        assert r['reward']-b['reward']==105*r['lift']-4*int(r['paid'])
        assert 0<=r['lift']<=int(r['paid'])
        gap+=r['reward']-b['reward']
        if mode!='support':assert gap>=-16
        path.append(gap)
    return path

def evaluate(i):
    raw=read(HERE/'inputs.json')
    ids=set()
    panels=[]
    for k,case in enumerate(raw['cases'][4*i:4*i+4]):
        pre=prefix(i,k,raw,ids)
        metrics,actions={},{}
        for m in MODES:
            t=trace(f'native/{i}-{k}-{m}.json.gz')
            metrics[m],actions[m]=score(t,i,k,m,case,pre,ids)
            assert metrics[m]['work']+metrics[m]['cpuMs']*.001+metrics[m]['wallMs']*.0001<=320
            assert metrics[m]['reads']+pre[-1]['status']['spent']<=32
            assert len(actions[m])+len(pre)==96
        deficit={m:paired(actions[m],actions['never'],m) for m in SHARED}
        for m in SHARED:
            assert abs(deficit[m][-1]/10-(metrics[m]['logical']-metrics['never']['logical']))<1e-8
        assert metrics['capped']['reads']<=4
        assert actions['reset']==actions['static']
        diff={}
        for m in MODES[1:]:
            changes=[a['index'] for a,b in zip(actions['reserve'],actions[m],strict=True)
                     if (a['first'],a['paid'])!=(b['first'],b['paid'])]
            diff[m]=changes
            if changes and m=='capped':
                j=changes[0]-64
                assert actions['reserve'][j]['paid'] and not actions[m][j]['paid']
                assert sum(a['paid'] for a in actions[m][:j])==4
                assert any(a['lift'] for a in actions['reserve'][:j])
            if changes and m=='masked':
                assert any(a['visible'] for a in actions['reserve'][:changes[0]-64])
            if changes and m=='support':
                j=changes[0]-64
                assert actions[m][j]['paid'] and not actions['reserve'][j]['paid']
                assert deficit['reserve'][j-1]==-16
        panels.append(dict(panel=k,metrics=metrics,actions=actions,differences=diff,contrastTenths=deficit))
    return dict(source=raw['eligible'][i],panels=panels)

def summarize(rows):
    panels=[p for row in rows for p in row['panels']]
    n=len(rows)
    def total(m,parts):
        return {k:fsum(p['metrics'][m][k] for p in parts)/(32*len(parts) if 'brier' in k.lower() else 1)
                for k in FIELDS}
    totals={m:total(m,panels) for m in MODES}
    contrasts={}
    for m in MODES[1:]:
        by=[]
        for row in rows:
            a,b=(total(x,row['panels']) for x in ('reserve',m))
            by.append({k:round(a[k]-b[k],8) for k in ('logical','integrated','net','hits','reads')})
        wins=sum(x['net']>0 for x in by)
        losses=sum(x['net']<0 for x in by)
        delta={k:round(totals['reserve'][k]-totals[m][k],8) for k in FIELDS}
        passed=n>=3 and wins>losses and all(delta[k]>0 for k in ('logical','integrated','net'))
        contrasts[m]=dict(passed=passed,wins=wins,losses=losses,delta=delta,bySource=by,
                         differentActions=sum(len(p['differences'][m]) for p in panels))
    minimum={m:min(0,*(min(p['contrastTenths'][m]) for p in panels))/10 for m in SHARED}
    return dict(sources=n,units=32*len(panels),primaryPassed=all(contrasts[m]['passed'] for m in ('support','never','capped')),
           learningPassed=all(c['passed'] for c in contrasts.values()),deployment=False,
           ope=dict(identified=False,reason='deterministic test decisions lack alternative support',
                    effectiveSampleSize=None,importanceWeights=None),
           minimumLogicalContrast=minimum,totals=totals,contrasts=contrasts,rows=rows)

def main():
    assert read(HERE/'design.json')['deficitTenths']==16
    assert read(BASE/'phase3-batch172/prior.json')==PRIOR
    inputs=materialize()
    assert inputs==read(HERE/'inputs.json')
    n=len(inputs['eligible'])
    assert n>0 and len(set(MODES))==len(MODES)==9
    for name,modes in [('traces',['random']),('native',MODES)]:
        assert {p.name for p in (HERE/name).glob('*.gz')}=={
            f'{i}-{k}-{m}.json.gz' for i in range(n) for k in range(4) for m in modes}
    with ProcessPoolExecutor(3) as pool:
        report=summarize(list(pool.map(evaluate,range(n))))
    for m,s in report['totals'].items():
        print(m,*[round(s[k],4) for k in FIELDS])
    print(report['minimumLogicalContrast'],report['primaryPassed'],report['learningPassed'])
    out=HERE/'result.json'
    if sys.argv[1:]==['--record']:
        with out.open('x',newline='\n') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(out),report)

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
