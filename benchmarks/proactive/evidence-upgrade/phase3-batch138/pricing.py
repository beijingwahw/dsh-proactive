"""Counterfactuals here require fixed external labels. All comparisons except
the complete-policy scores in verify.py freeze the original actor history."""
import gzip,json,sys
from pathlib import Path
from math import fsum

HERE=Path(__file__).resolve().parent
H=(19*(2**48)//20)/2**48
HI=19*(2**48)//20
def evaluate():
    data=json.loads((HERE/'inputs.json').read_bytes())
    spec=json.loads((HERE/'protocol.json').read_bytes())
    cases={x['key']:x for x in spec['cases']}
    rows=[]
    for c in data['cases']:
        with gzip.open(HERE/'traces'/(c['key']+'-transfer.json.gz')) as f:t=json.load(f)
        assert t['key']==c['key']
        balance=4
        for i,w in enumerate(t['windows'][32:],32):
            a=json.loads(w['receipt'])
            b=a['reserve']
            assert balance==b['before']['remaining']
            if a['enable']:continue
            ref=b['reference']
            y=[int(0<=v<=1000) for v in c['values'][i]]
            role=b['proposal']
            assert a['roles'].index(a['ordered'][0])==(role if b['accept'] else ref)
            flip=int(c['draws'][i][1]>=HI)
            x0=y[ref^flip]
            x1=y[role^flip]
            action=x1 if b['accept'] else x0
            assert action==int(w['saved']['records'][0]['verdict']['goalAchieved'])
            debit=b['accept']*(1-action)
            balance-=debit
            assert 0<=balance==w['result']['debit']['after']['remaining']
            if ref==role:continue
            kind='accepted' if b['accept'] else 'unfunded' if not b['before']['remaining'] else 'deferred'
            prob=H*y[role]+(1-H)*y[1-role]
            actual=(2*H-1)*(y[role]-y[ref])
            record=dict(source=cases[c['key']]['source'],key=c['key'],phase=c['phase'],index=i,kind=kind,
                branch=b['transfer']['branch'],support=b['transfer']['support'],price=b['price'],gain=b['offer']['gain'],miss=b['offer']['miss'],actual=actual,risk=1-prob,
                effect=x1-x0,proposalMiss=1-x1,charge=debit,loss=int(x1<x0),win=int(x1>x0))
            rows.append(record)
    def report(items):
        def add(k):return fsum(e[k] for e in items)
        return dict(n=len(items),**{k:add(k) for k in ['gain','miss','actual','risk','effect','proposalMiss','charge','loss','win']},
            gainSE=fsum((e['gain']-e['actual'])**2 for e in items),
            missBrier=fsum((e['miss']-e['proposalMiss'])**2 for e in items))
    def group(field):
        return {str(k):report([r for r in rows if r[field]==k]) for k in sorted({r[field] for r in rows})}
    summary=group('kind')
    scores=json.loads((HERE/'scores.json').read_bytes())['pooled']['transfer']
    assert summary.get('accepted',{}).get('effect',0)==scores['wins']-scores['losses']
    assert summary.get('accepted',{}).get('charge',0)==scores['debits']
    return dict(summary=summary,branch=group('branch'),source=group('source'),phase=group('phase'),rows=rows,
        scope='Local proposed action minus frozen on transfer histories. No trajectory value from summing deferred effects.')


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    out=evaluate()
    print(out['summary'])
    file=HERE/'pricing.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and out==json.loads(file.read_bytes())
