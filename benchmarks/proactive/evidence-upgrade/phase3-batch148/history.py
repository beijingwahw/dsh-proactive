"""Exploratory. On each original free trajectory, replay only the verified
action feedback under a stationary model and the training snapshot. Replace
one block rank at a time, keeping the preceding observed history fixed."""
from reference import read,check,load,b,old
import json
move,block,choose,observe,symbol,initialize=b.move,b.block,b.choose,b.observe,b.symbol,b.initialize
from score import trace,verify
from math import fsum

def grade():
    data,_,digest=load()
    scores=read('scores')
    assert scores['inputs']==digest
    results=[]
    for c,s in zip(data['cases'],scores['series'],strict=True):
        assert c['key']==s['key']
        t=trace(c['key'],'free')
        state=initialize('stationary')
        active=initialize('free')
        for i,w in enumerate(t['windows']):
            x=json.loads(w['intent'])['fact']
            k=x['role']
            for m in [state,active]:
                _,m[k]=observe(m[k],symbol(x['value'],False),False)
            assert w['result']['disclosure'] is None
            if i in range(31,92,4):
                a=choose(list(map(block,active)))
                b=choose(list(map(block,state)))
                if i==31:frozen=a
                assert frozen==s['scores']['frozen']['path'][i+1][0]
                assert a==s['scores']['free']['path'][i+1][0]
                def hits(rank):
                    return sum(c['values'][j][rank^int(c['draws'][j][1]>=old.HI)]<=1000 for j in range(i+1,i+5))
                current=hits(a)
                assert current==sum(v[2] for v in s['scores']['free']['path'][i+1:i+5])
                results.append(dict(key=s['key'],source=s['source'],i=i,active=a,stationary=b,frozen=frozen,
                    vsStationary=current-hits(b),vsFrozen=current-hits(frozen)))
            state=list(map(move,state))
            active=list(map(move,active))
            check(w['result']['state']['mass'],active)
    def compare(rows,mode):
        v=[r['vs'+mode.title()] for r in rows if r['active']!=r[mode]]
        return dict(changes=len(v),extraHits=sum(v),wins=sum(x>0 for x in v),losses=sum(x<0 for x in v),ties=v.count(0))
    def summary(rows):
        return {k:compare(rows,k) for k in ('stationary','frozen')}
    allrows=summary(results)
    assert allrows['frozen']['extraHits']==scores['pooled']['free']['hits']-scores['pooled']['frozen']['hits']
    trials=read('sensitivity')['rows']
    redraw={}
    for mode in ('trial','frozen','keep','expire','greedy','shuffle','static'):
        d=[round(r['free']['net']-r[mode]['net'],6) for r in trials]
        redraw[mode]=dict(mean=fsum(d)/len(d),wins=sum(v>0 for v in d),losses=sum(v<0 for v in d),ties=d.count(0))
    return dict(kind='post-hoc, identical verified history per block',promotion=False,pooled=allrows,
        sources={str(k):summary([r for r in results if r['source']==k]) for k in data['eligible']},
        freePolicyRedraws=redraw,rows=results)

if __name__=='__main__':
    result=grade()
    print(result['pooled'],result['sources'])
    verify('history',result)
