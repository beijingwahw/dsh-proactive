"""Exploratory only. Where did the matched receipt cease to matter?
No simulated actions and no access to unchosen labels in the controller.
"""
from grade_factorial import read,trace,emit
from factorial_oracle import PAID
import json
from math import fsum

def unpack(k,m):
    rows=[]
    for i,d in enumerate(trace(k,m)['days'][64:],64):
        plan=json.loads(d['admission'])['plan']
        auth=plan['authorization']
        rows.append(dict(index=i,question=d['request']['next'],receipt=d['witness'],
            predictions=[q['joint'] for q in plan['quotes']],bids=[q['net'] for q in plan['quotes']],
            proposed=auth['proposed'],allowed=auth['allowed'],lower=auth['start'],baseline=auth['baseline'],
            selected=plan['selected'],goals=[w['fact']['hit'] for w in d['windows']]))
    return rows

def compare(a,b,day,stream):
    rows=[]
    for l,r in zip(a,b,strict=True):
        assert l['index']==r['index'] and l['baseline']==r['baseline']
        dist=[fsum(abs(p-q) for p,q in zip(x,y,strict=True))/2
              for x,y in zip(l['predictions'],r['predictions'],strict=True)]
        assert all(d<=1e-12 for i,d in enumerate(dist) if i!=stream)
        for t in [l,r]:
            assert t['selected']==(t['proposed'] if t['allowed'] else t['baseline'])
        if day is None or l['index']<day:
            assert l==r
            continue
        winner=l['proposed']!=r['proposed']
        changed=l['selected']!=r['selected']
        if not changed:assert l['goals']==r['goals']
        lost=sum(l['goals'])-sum(r['goals'])
        rows.append(dict(index=l['index'],tv=max(dist),prediction=max(dist)>1e-12,
            capacity=(l['lower']>=-8)!=(r['lower']>=-8),proposal=winner,
            permission=l['allowed']!=r['allowed'],selection=changed,goalVector=l['goals']!=r['goals'],
            netHits=lost,blockedProposal=winner and not changed,
            selected=[l['selected'],r['selected']],proposed=[l['proposed'],r['proposed']],
            lower=[l['lower']/10,r['lower']/10]))
    fields=['prediction','capacity','proposal','permission','selection','goalVector','netHits','blockedProposal']
    return dict(totals={f:sum(x[f] for x in rows) for f in fields},rows=rows)

def main():
    contrasts=read('factorial')
    panels=[]
    pairs={'update':('learn','masked'),'release':('reconcile','masked'),
           'updateWithRelease':('both','reconcile'),'releaseWithUpdate':('both','learn')}
    for k,p in enumerate(contrasts['panels']):
        records={m:unpack(k,m) for m in PAID}
        day=p['day']
        paid=[x for x in records['reconcile'] if x['receipt']]
        assert len(paid)==int(day is not None)
        stream=None
        if paid:
            assert paid[0]['index']==day and paid[0]['receipt']==p['receipt']
            stream=paid[0]['question']['stream']
        info={}
        for label,(l,r) in pairs.items():
            out=compare(records[l],records[r],day,stream)
            delta=p['contrasts'][label]
            assert out['totals']['netHits']==delta['hits']
            assert [x['index'] for x in out['rows'] if x['selection']]==delta['changes']
            if label.startswith('release'):
                assert out['totals']['prediction']==out['totals']['proposal']==0
            info[label]=out
        panels.append(dict(day=day,stream=stream,receipt=p['receipt'],pairs=info))
    totals={label:{f:sum(row['pairs'][label]['totals'][f] for row in panels)
        for f in panels[0]['pairs'][label]['totals']} for label in pairs}
    print(totals)
    emit('mechanism',dict(postHoc=True,panels=panels,totals=totals))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
