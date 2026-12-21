"""Exploratory only. Evaluate whole, matched paths, then separate the first
disagreement from later decisions. Sources, not windows or draws, are units.
"""
from pathlib import Path
from collections import Counter
from math import comb,fsum,floor
import json,sys

HERE=Path(__file__).resolve().parent
def read(name):return json.loads((HERE/(name+'.json')).read_bytes())


def paired(effects):
    # Diagnostic under exchangeable independent signs, conditional on non-ties.
    wins=sum(x>0 for x in effects)
    losses=sum(x<0 for x in effects)
    n=wins+losses
    p=min(1.,2*sum(comb(n,k) for k in range(min(wins,losses)+1))/2**n) if n else None
    total=sum(effects)
    return dict(effects=effects,total=total,wins=wins,losses=losses,ties=len(effects)-n,
        minLeaveOut=min(total-x for x in effects),maxLeaveOut=max(total-x for x in effects),
        signP=p)


def stability(fit):
    # Only the objective is recomputed. Nothing is fit on the external test.
    def best(omit,clipped):
        def rank(r):
            a,b=r['cents']
            values=[g*(2*(19*2**48//20)/2**48-1)/32 for i,g in enumerate(r['gains']) if omit!=i]
            u=fsum(max(-1,min(1,x)) if clipped else x for x in values)/len(values)
            return -floor(u*1e10+.5),abs(a-10)+abs(b-10),a,b
        return min(fit['rows'],key=rank)['cents']
    rows={}
    for k in ('transfer','pooled'):
        assert best(None,k=='transfer')==fit['winners'][k]
        choices=[best(i,k=='transfer') for i in range(45)]
        rows[k]=dict(changed=sum(c!=fit['winners'][k] for c in choices),choices=choices)
    return rows


def analyze():
    assert paired([0,0])['signP'] is None and paired([2,0,1,4])['signP']==.25
    assert paired([1,-1])['signP']==1 and paired([-1]*6)['signP']==1/32
    grades,sim,fit=read('scores'),read('sensitivity'),read('fit')
    spec=read('protocol')
    sources=list(grades['sources'])
    assert set(sources)==set(sim['sources'])
    rr=len(sim['trials'])
    assert rr==64
    def compare(k):
        def delta(row,field):return row['transfer'][field]-row[k][field]
        original=paired([delta(grades['sources'][s],'unpaidGoals') for s in sources])
        redraw=paired([delta(sim['sources'][s],'unpaid')/rr for s in sources])
        assert original['total']==delta(grades['pooled'],'unpaidGoals')
        assert redraw['total']==sim['transfer'][k]['mean']
        pairs=[]
        for r in grades['paths']:
            a,b=[r['scores'][j]['path'][32:] for j in ('transfer',k)]
            assert all(x==y for x,y in zip(a,b,strict=True) if x[1])
            diffs=[j for j,(x,y) in enumerate(zip(a,b)) if x[0]!=y[0]]
            if not diffs:
                assert a==b
                continue
            j=diffs[0]
            assert a[:j]==b[:j] and a[j][2]!=b[j][2] and a[j][1]==b[j][1]==0
            pairs.append(dict(key=r['key'],source=r['source'],t=j+32,changes=len(diffs),
                immediate=a[j][3]-b[j][3],later=sum(x[3]-y[3] for x,y in zip(a[j+1:],b[j+1:]))))
        first=sum(r['immediate'] for r in pairs)
        later=sum(r['later'] for r in pairs)
        assert original['total']==first+later
        return dict(original=original,redraw=redraw,immediate=first,later=later,diverged=len(pairs),pairs=pairs)
    by={k:compare(k) for k in spec['arms'] if k not in ('transfer','noRead')}
    if fit['winners']['transfer']==fit['winners']['pooled']:
        assert not by['pooled']['diverged'] and sim['transfer']['pooled']['tie']==rr
    branches={}
    for row in read('pricing')['rows']:
        assert row['branch']==int(row['support']>=2/3-1e-12)
        bucket=str(row['branch'])+'/'+row['kind']
        entry=branches.setdefault(bucket,Counter())
        entry.update(dict(n=1,effect=row['effect'],charge=row['charge'],gain=row['gain'],actual=row['actual']))
    return dict(exploratory=True,training=stability(fit),sources=[spec['sources'][int(i)]['repo'] for i in sources],
        comparisons=by,branches=branches,
        limits='Later includes different feedback, action rules and remaining credit. Sign diagnostics assume independent fair signs. No population or promotion claim.')


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=analyze()
    file=HERE/'groups.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and result==json.loads(file.read_bytes())
    for k,c in result['comparisons'].items():
        print(k,c['diverged'],c['immediate'],c['later'],c['original']['effects'],c['redraw']['total'])
