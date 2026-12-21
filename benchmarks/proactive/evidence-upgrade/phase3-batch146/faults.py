"""Corrupt the native inputs to semantic checks, independent of file hashes."""
from copy import deepcopy
import json
from model import load,check,plan
from score import validate,loadtrace

def run():
    data,_,digest=load()
    rows=((c,loadtrace(c['key'])) for c in data['cases'])
    c,t=max(rows,key=lambda v:len(v[1]['review']['rounds']))
    assert t['review']['rounds']
    facts,ids,labels,*_=validate(t,c,digest,set())
    def reject(change):
        a=deepcopy(t)
        change(a)
        try:validate(a,c,digest,set())
        except (AssertionError,KeyError):return 1
        raise AssertionError('accepted damaged review')
    def window(a):return a['windows'][0]
    def rec(a):return window(a)['saved']['records'][0]
    def first(a):return a['review']['rounds'][0]
    def changed(a,k,v):
        r=json.loads(a['receipt'])
        r[k]=v
        a['receipt']=json.dumps(r)
    def changedCandidate(a):
        r=json.loads(first(a)['receipt'])
        r['candidates'][0]['immediate']+=1
        first(a)['receipt']=json.dumps(r)
    def crossed(a):
        first(a)['result']['id']=ids[(first(a)['result']['index']+1)%32]
    checks=[
        lambda a:changed(first(a),'probabilities',{'stop':1}),
        lambda a:changed(first(a),'best',-5),
        changedCandidate,crossed,
        lambda a:first(a)['result'].update(hit=not first(a)['result']['hit']),
        lambda a:first(a)['result'].update(digest='0'*64),
        lambda a:first(a)['result'].update(index=32),
        lambda a:a['review']['rounds'].insert(1,deepcopy(first(a))),
        lambda a:a['review']['rounds'].pop(),
        lambda a:changed(a['review'],'selected',4),
        lambda a:changed(a['review'],'predictedHits',65),
        lambda a:changed(a['windows'][32],'joint',[1,0,0,0]),
        lambda a:changed(a['windows'][-1],'rank',1-a['review']['rank']),
        lambda a:window(a)['artifacts'].clear(),
        lambda a:rec(a)['verdict'].update(goalAchieved=not rec(a)['verdict']['goalAchieved']),
        lambda a:rec(a)['observation']['files'].update(s0='eA=='),
        lambda a:window(a)['meter'].update(user=1e10),
        lambda a:window(a)['saved']['operations']['records'][0].update(state='outcome-unknown'),
        lambda a:a['windows'].reverse(),
        lambda a:a['windows'][2].update(saved=deepcopy(window(a)['saved'])),
    ]
    count=sum(reject(change) for change in checks)
    # No evaluation row or hidden unpurchased file enters the posterior.
    prefix={}
    for saved in t['review']['rounds']:
        check(json.loads(saved['receipt']),plan(facts,ids,prefix))
        v=saved['result']
        prefix[v['index']]=v['hit']
    check(json.loads(t['review']['receipt']),plan(facts,ids,prefix))
    print(count,'semantic mutations rejected')

if __name__=='__main__':run()
