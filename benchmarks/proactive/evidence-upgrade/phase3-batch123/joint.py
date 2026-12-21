"""Out-of-time model criticism only. The file policy never sees this table."""
from collections import Counter
import gzip
import json
import sys
from verify import HERE, SCOPES, load_cases, check
from margin import action_law


def compare(items):
    n=len(items)
    cells=Counter(''.join(str(v) for v in y) for _,y,_ in items)
    predicted=[sum(p[j] for p,_,_ in items)/n for j in range(2)]
    observed=[sum(y[j] for _,y,_ in items)/n for j in range(2)]
    cov=sum((y[0]-p[0])*(y[1]-p[1]) for p,y,_ in items)
    marginal=sum((y[0]-p[0])*(1-2*p[1])+(y[1]-p[1])*(1-2*p[0]) for p,y,_ in items)
    expected=sum(p[0]*(1-p[1])+p[1]*(1-p[0]) for p,_,_ in items)
    seen=cells['10']+cells['01']
    check(expected+marginal-2*cov,float(seen))
    free=sum((1-p[best])*p[1-best] for p,_,best in items)
    real=sum((1-y[best])*y[1-best] for _,y,best in items)
    rate=action_law(0)[0]-action_law(1)[0]
    return dict(n=n,cells=dict(sorted(cells.items())),forecast=predicted,observed=observed,
        predictedDiscordance=expected,observedDiscordance=seen,linear=marginal,
        residualProduct=cov,forecastRescues=rate*free,integratedRescues=rate*real)


def run():
    spec,cases,_=load_cases()
    passive=[]
    selected=[]
    for meta,c in zip(spec['cases'],cases,strict=True):
        def records(a):
            with gzip.open(HERE/'traces'/(c['key']+'-'+a+'.json.gz')) as f:
                return json.load(f)['state']['records'][8:]
        no=records('passive')
        paid=records('active')
        for i,(r,w) in enumerate(zip(no,paid,strict=True)):
            p=r['priorDecision']
            y=tuple(int(0<=v<=1000) for v in c['values'][i+8])
            best=SCOPES.index(p['context']['temporalGoal']['preferred'])
            prob=[p['predictions'][s] for s in SCOPES]
            assert r['verdict']['accepted']==dict(zip(SCOPES,map(bool,y)))
            item=(prob,y,best)
            passive.append(item)
            if w['information']['attempts']:
                assert p['predictions']==w['priorDecision']['predictions']
                q=w['information']['decision']['context']['temporalPlan']
                j=SCOPES.index(w['information']['observation']['scope'])
                check(q['immediate'][j]-q['now'],compare([item])['forecastRescues'])
                selected.append(item)
    assert len(selected)==30 and len(passive)==480
    check(compare(selected)['integratedRescues'],json.loads((HERE/'sensitivity.json').read_bytes())['total']['active']['now'])
    # One column order and one tape per pair for the descriptive transfer diagnostic.
    def raw(folder,archive=False):
        data=json.loads((folder/('archive.json' if archive else 'inputs.json')).read_bytes())
        meta=json.loads((folder/'protocol.json').read_bytes())['archive' if archive else 'cases']
        pairs=[tuple(int(0<=x<=1000) for x in pair) for c,m in zip(data['cases'],meta,strict=True)
               if not m['order'] and not m.get('repeat') for pair in c['values'][0 if archive else 8:]]
        return dict(pairs=len(pairs),unequal=sum(x!=y for x,y in pairs))
    return dict(postHoc=True,independentSamples=False,paid=compare(selected),passive=compare(passive),
        paidByBlock=[compare(selected[i:i+6]) for i in range(0,30,6)],
        raw=[raw(HERE.parent/'phase3-batch120',True),raw(HERE.parent/'phase3-batch122'),raw(HERE)])


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    file=HERE/'joint.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==result
    print(result['paid'],result['passive'],result['raw'])
