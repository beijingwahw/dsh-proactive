"""Independent witness for every delayed access. Use only actual actions
and their verified outcomes plus the masses before the original purchase.
No opposite label is passed to possible(), even when the eager run paid.
"""
from math import fsum
import json
from reference import read,b,check
from score import trace,verify

def possible(before,role,history):
    if len(history)!=4:raise ValueError('incomplete history')
    def attempt(y):
        skip=before
        _,write=b.observe(before,y,False)
        support=0
        lg=bg=0.
        from math import log
        for r,x in history:
            write,skip=b.move(write),b.move(skip)
            if r!=role:continue
            support+=1
            outcome=x<=1000
            p,q=b.mean(write),b.mean(skip)
            lg+=log(p/q if outcome else (1-p)/(1-q))
            bg+=(q-outcome)**2-(p-outcome)**2
            symbol=b.symbol(x,False)
            _,write=b.observe(write,symbol,False)
            _,skip=b.observe(skip,symbol,False)
        return support>=2 and lg>1e-10 and bg>1e-10
    return [attempt(y) for y in range(4)]

def grade():
    data=read('paced')
    scores=read('scores')
    assert data['postHoc'] and not data['promotion']
    cases=[]
    failed=read('delayed')
    over=[]
    assert len(failed['cases'])==len(data['cases'])
    for s,r in zip(scores['series'],data['cases'],strict=True):
        assert s['key']==r['key']
        windows=trace(s['key'],'trial')['windows']
        events={}
        old=next(x for x in failed['cases'] if x['key']==s['key'])
        for event in old['events']:
            if not event['resolved']:continue
            w=windows[event['i']]
            if not event['deferred'] and w['result']['disclosure']:
                assert not w['saved']['records'][0]['verdict']['goalAchieved']
                over.append((s['key'],event['i']))
        queued=skipped=0
        def event(i):
            return events.setdefault(i,dict(i=i,deferred=False,skipped=None,resolved=None))
        verdicts=[]
        for i in range(31,92,4):
            x=json.loads(windows[i]['intent'])
            q=x['feedback']['quote']
            if not q['read'] or any(v['rank']!=q['preferred'] for v in q['branches']):continue
            queued+=1
            event(i)['deferred']=True
            role=q['other']
            assert role!=x['fact']['role']
            req=dict(index=i,decision=x['source']['decisionId'],operation=x['source']['operationId'],role=role)
            v=windows[i-1]['result']['state']
            # Use the written posterior at expiry if the old
            # write was accepted, otherwise restore the no-write branch.
            decision=x['feedback']['verdict']
            before=(v['trial']['skip'] if decision and not decision['accept'] else v['mass'])[role]
            subsequent=[json.loads(w['intent'])['fact'] for w in windows[i+1:i+5]]
            mask=possible(before,role,[(t['role'],t['value']) for t in subsequent]) if i<91 else [False]*4
            need=i<91 and any(t['role']==role for t in subsequent[:3])
            assert need or not any(mask)
            skipped+=int(not need)
            event(i+3 if need else i+4)['resolved' if need else 'skipped']=req
            # The actual eager branch is checked only after the read decision.
            v=windows[i]['result']['disclosure']['value']
            actual=json.loads(windows[i+4]['intent'])['feedback']['verdict']
            assert mask[b.symbol(v,False)]==actual['accept']
            verdicts.append(dict(i=i,mask=mask,support=actual['support']))
        check(r['events'],list(events.values()))
        assert r['reservations']==s['scores']['trial']['reads']==r['reads']+skipped
        assert skipped==r['released'] and r['hits']==s['scores']['trial']['hits']
        cases.append(dict(key=s['key'],source=s['source'],queued=queued,skipped=skipped,branches=verdicts))
    assert sorted(over)==[('752bd26898f725bb',47),('ac6f82032e13acea',43)]
    assert read('delay-check')['skipped']==34
    controls=read('sensitivity')['rows']
    diffs=[]
    for a,x in zip(data['rows'],controls,strict=True):
        assert a['hits']==x['trial']['hits'] and a['reads']+a['released']==x['trial']['reads']
        assert 0<=a['released']<=a['reservations']
        diffs.append(round(x['trial']['net']-x['free']['net']+.4*a['released'],8))
    n=sum(r['skipped'] for r in cases)
    u=scores['pooled']['trial']
    return dict(kind='post-hoc fixed-file logical score, no metered claim',promotion=False,
        hits=u['hits'],reads=u['reads']-n,queued=sum(r['queued'] for r in cases),skipped=n,
        net=u['logicalNet']+.4*n,vsFree=round(u['logicalNet']+.4*n-scores['pooled']['free']['logicalNet'],8),
        redraw=dict(meanVsFree=fsum(diffs)/len(diffs),wins=sum(m>0 for m in diffs),
                    losses=sum(m<0 for m in diffs),minSaved=min(a['released'] for a in data['rows']),
                    meanSaved=fsum(x['released'] for x in data['rows'])/len(data['rows'])),
        cases=cases)

if __name__=='__main__':
    result=grade()
    print({k:v for k,v in result.items() if k!='cases'})
    verify('paced-check',result)
