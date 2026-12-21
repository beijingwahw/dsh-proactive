"""Post-registration diagnostics using fixed labels on the scorer side only.
Each switch compares orders on the same current input and native draw.
It does not infer the history an unexecuted policy would have seen.
"""
import json,gzip,sys
from collections import Counter,defaultdict
from math import isclose,log
from pathlib import Path

here=Path(__file__).resolve().parent
grid=2**48
high=19*grid//20
H=high/grid
def decode(c):
    with gzip.open(here/'traces'/(c['key']+'-minimax.json.gz')) as f:
        return json.load(f)['windows']

def analyze():
    scores=json.loads((here/'scores.json').read_bytes())
    data=json.loads((here/'inputs.json').read_bytes())
    groups=defaultdict(Counter)
    comparisons=defaultdict(Counter)
    histories=[]
    for c,r in zip(data['cases'],scores['paths'],strict=True):
        assert c['key']==r['key']
        windows=decode(c)
        paths=r['scores']
        total=Counter()
        paid=full=lone=0
        loss=Counter()
        for i in range(32,96):
            w=windows[i]
            a=json.loads(w['receipt'])
            p=a['contrast']
            y=[int(0<=v<=1000) for v in c['values'][i]]
            d=y[1]-y[0]
            assert p['totals']['count']==paid
            assert int(a['enable'])==(i%4==0)
            if a['enable']:
                paid+=1
                labels=w['result']['labels']
                if None in labels:lone+=1
                elif labels[0]!=labels[1]:full+=1
                z=w['result']['observation']['sample']
                for j in ['frozen','adaptive','estimate']:
                    loss[j+'True']+=(p[j]-d)**2
                    loss[j+'Observed']+=(p[j]-z)**2
                gap=loss['estimateObserved']-min(loss['frozenObserved'],loss['adaptiveObserved'])
                assert gap<=2*p['radius']**2*log(2)+1e-10
                continue
            flip=int(c['draws'][i][1]>=high)
            chosen=p['preferred']
            assert chosen==p['first']
            actual=y[chosen^flip]
            m=paths['minimax']['path'][i]
            assert m[:4]==[chosen,0,chosen^flip,actual]
            # Best single-step choice with both labels, same randomization law.
            detail=dict(free=1,goals=actual,discordant=abs(d),wrong=max(y)-y[chosen],
                expected=H*y[chosen]+(1-H)*y[1-chosen],oracleGap=(2*H-1)*(max(y)-y[chosen]),
                gainFrozen=actual-y[p['reference']^flip],gainProposal=actual-y[p['proposal']^flip],
                gapSe=(p['estimate']-d)**2,worldSe=(p['adaptive']-d)**2,anchorSe=(p['frozen']-d)**2)
            total.update(detail)
            for tag in ['all','source'+str(r['source']), 'previousDiscordance' if full else 'noneYet',
                        'early' if paid<=8 else 'late','onlySingletons' if paid==lone else 'pairSeen']:
                groups[tag].update(detail)
            for mode,record in paths.items():
                other=record['path'][i]
                assert other[:4]==[other[0],0,other[0]^flip,y[other[0]^flip]]
                delta=actual-other[3]
                comparisons[mode].update(dict(changed=int(chosen!=other[0]),win=int(delta>0),loss=int(delta<0),
                    delta=delta,integrated=(2*H-1)*(y[chosen]-y[other[0]])))
        assert paid==16
        for key,field in [('estimate','combined'),('frozen','frozen'),('adaptive','adaptive')]:
            assert isclose(loss[key+'Observed'],paths['minimax']['contrastLoss'][field],abs_tol=1e-10)
        histories.append(dict(key=c['key'],source=r['source'],singletons=lone,discordantPairs=full,**loss,**total))
    base=scores['pooled']['minimax']
    for k,b in comparisons.items():
        ref=scores['pooled'][k]
        assert b['delta']==base['unpaidGoals']-ref['unpaidGoals']
        assert isclose(b['integrated'],base['conditional']-ref['conditional'],abs_tol=1e-9)
    assert groups['all']['gainProposal']==base['vetoGain']
    assert groups['all']['free']==base['unpaidWindows']
    assert groups['all']['goals']==base['unpaidGoals']
    return dict(postHoc=True,groups=dict(groups),versus=dict(comparisons),histories=histories)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=analyze()
    file=here/'decompose.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==result
    print(result['groups']['all'])
