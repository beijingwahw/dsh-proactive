"""Local counterfactual diagnostics on fixed archives. No policy fitting.
Replay both possible choices now with a shared free outcome and a terminal
myopic offer. The terminal step here deliberately has no further bonus.
Do not sum overlapping contrasts as policy earnings.
"""
from score177 import trace,read,HERE,check,outcome,UTILITY,signal,counts
from oracle177 import moments
from math import fsum
from collections import Counter
import json,sys

def truth(case,d):
    a,b=case['values'][d]
    return 2*int(a<=1000)+int(b<=1000)

def paired(g,left,right):
    rows=[]
    for x,y in zip(g['paths'][left],g['paths'][right],strict=True):
        assert x['first']==y['first'] and x['index']==y['index']
        if x['paid']==y['paid']:
            assert x['reward']==y['reward'] and x['selected']==y['selected']
            continue
        delta=105*(x['lift']-y['lift'])-4*(int(x['paid'])-int(y['paid']))
        assert delta==x['reward']-y['reward']
        rows.append(dict(source=g['source'],panel=g['panel'],index=x['index'],
                         added=x['paid'],rescue=x['lift']-y['lift'],delta=delta/10))
    assert abs(fsum(x['delta'] for x in rows)-
        (g['metrics'][left]['logical']-g['metrics'][right]['logical']))<1e-9
    return rows

def contrast(g,case,mode):
    i,k=g['source'],g['panel']
    history=[signal(d['state']['samples'][0]) for d in trace(f'traces/{i}-{k}-random.json.gz')['days']]
    path=g['paths'][mode]
    risk=int(mode=='prudent')
    def observe(d,read):
        return outcome(truth(case,d),path[d-64]['first']+2*int(read),case['draws'][d][1])
    for j,x in enumerate(path):
        d=x['index']
        assert d==64+j
        _,sample,reward=observe(d,x['paid'])
        assert reward==x['reward']
        if d%2 and d<95:
            quote=x['rollout']
            assert quote['future'] and quote['risk']==risk
            mid=signal(observe(d+1,False)[1])
            assert not path[j+1]['paid']
            final=path[j+2]['first']
            def terminal(paid):
                today=observe(d,paid)
                seq=history+[signal(today[1]),mid]
                _,mu,sd=moments(counts(seq),final)
                return dict(buy=mu-risk*sd>1e-10,mean=mu,score=mu-risk*sd,
                            today=today[2],extra=today[1]['disclosed'] is not None)
            blind,detail=terminal(False),terminal(True)
            active=detail if x['paid'] else blind
            assert abs(active['score']-path[j+2]['rollout']['current'])<1e-9
            if not detail['extra']:assert detail['score']==blind['score']
            changed=int(detail['buy'])-int(blind['buy'])
            later=(observe(d+2,detail['buy'])[2]-observe(d+2,blind['buy'])[2])/10
            z=truth(case,d+2)
            integrated=changed*(UTILITY[final+2][z]-UTILITY[final][z])
            immediate=(detail['today']-blind['today'])/10
            yield dict(source=i,panel=k,index=d,paid=x['paid'],driven=x['paid'] and quote['current']<=1e-10,
                       forecast=quote['meanContrast'],probability=quote['switchProbability'],
                       bonus=quote['bonus'],change=changed,immediate=immediate,later=later,
                       integrated=integrated,blind=blind,detail=detail)
        history.append(signal(sample))

def summarize(rows):
    n=len(rows)
    def total(k):return fsum(x[k] for x in rows)
    switches=sum(abs(x['change']) for x in rows)
    return dict(n=n,switches=switches,predictedSwitches=total('probability'),
        forecast=total('forecast'),bonus=total('bonus'),immediate=total('immediate'),
        observed=total('later'),integrated=total('integrated'),
        negativeMean=sum(x['forecast']< -1e-10 for x in rows),
        brier=fsum((x['probability']-abs(x['change']))**2 for x in rows)/n if n else None,
        brierZero=switches/n if n else None)

def main():
    result=read(HERE/'result.json')
    inputs=read(HERE/'inputs.json')
    groups=result['groups']
    comparisons={}
    for mode in ['support','myopic','lookahead','masked','never']:
        rows=[x for g in groups for x in paired(g,'prudent',mode)]
        tally=Counter(dict(added=0,removed=0,gained=0,missed=0))
        for x in rows:
            tally['added' if x['added'] else 'removed']+=1
            if x['rescue']:tally['gained' if x['rescue']>0 else 'missed']+=1
        total=fsum(x['delta'] for x in rows)
        assert abs(total-result['diffs'][mode]['delta']['logical'])<1e-8
        comparisons[mode]=dict(**tally,value=total,events=rows)
        print(mode,dict(tally),round(total,3))
    diagnostics={}
    for mode in ['prudent','lookahead']:
        rows=[x for g in groups for x in contrast(g,inputs['cases'][4*g['source']+g['panel']],mode)]
        assert len(rows)==15*len(groups)
        categories=dict(all=rows,purchased=[r for r in rows if r['paid']],driven=[r for r in rows if r['driven']])
        summary={k:summarize(v) for k,v in categories.items()}
        assert summary['driven']['n']==result['total'][mode]['continuationBuys']
        diagnostics[mode]=dict(summary=summary,events=rows)
        print(mode,summary['all'])
    report=dict(comparisons=comparisons,diagnostics=diagnostics)
    path=HERE/'contrast.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(report,f,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(path),report)

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
