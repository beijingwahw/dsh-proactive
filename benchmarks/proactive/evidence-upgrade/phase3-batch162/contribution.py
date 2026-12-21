"""Post hoc decomposition. Fix each treatment action prefix. Replay the
remaining dates with the full planner but no more test-pair updates.
Observe both file values only in the isolated outcome function.
"""
from math import fsum
from functools import lru_cache
from score_native import read,emit,trace
from agreement_oracle import start,learn,solve,check,sha
from replay import outcomes


def calculate(panel,mode,scores,data):
    cases=data['cases'][panel::4]
    n=len(cases)
    history={}
    states=start(n)
    original=trace(panel,mode)['days']
    for i,day in enumerate(original[:48]):
        states=learn(states,mode,i,day['state']['samples'],{},history)
    def weights(x):
        return tuple(tuple(s['allocation']) for s in x)
    def advance(w,i,write):
        # The shadow and treatment policy always select the same action on
        # this state. Only the write mask differs.
        p=solve(w,1 if i==95 else 2,True,(i-32)%n)
        c=p['candidates'][p['chosen']]
        actions=c['actions']
        hit,base,samples=outcomes([a%2 for a in actions],c['selected'],cases,i)
        states=[dict(allocation=x,direct=x) for x in w]
        post=learn(states,mode,i,samples,dict(writePair=write),{})
        value=105*sum(hit)-22*n-4*int(c['selected'] is not None)
        return actions,hit,base,samples,value,weights(post)
    @lru_cache(maxsize=4096)
    def shadow(i,w):
        if i==96:return 0
        *_,value,next_w=advance(w,i,False)
        return value+shadow(i+1,next_w)
    start_w=weights(states)
    before=shadow(48,start_w)
    assert before==round(10*scores['panels'][panel]['shadow']['logical'])
    rows=[]
    total=0
    w=start_w
    for i,day in enumerate(original[48:],48):
        actual=scores['decisions'][panel][mode][i-48]
        a,hit,base,samples,now,post=advance(w,i,actual['write'])
        assert (a,hit,base)==(actual['actions'],actual['hits'],actual['base'])
        assert sha([list(x) for x in post])==day['state']['weights'] and samples==day['state']['samples']
        total+=now
        credit=now+shadow(i+1,post)-shadow(i,w)
        if actual['write'] and actual['pair']:
            j=next(j for j,x in enumerate(a) if x>=2)
            assert samples[j]['disclosed'] is not None
            if i==95:assert credit==0
            fact=day['windows'][j]['fact']
            assert fact['inspection'] and fact['operation'] and fact['inspection']!=fact['operation']
            rows.append(dict(panel=panel,index=i,date=data['dates'][i-32],stream=j,
                reference=samples[j]['hit'],extra=samples[j]['disclosed'],
                operation=fact['operation'],inspection=fact['inspection'],
                agreement=actual['comparison']['chosen']==actual['choice'],gain=credit/10))
        else:
            assert credit==0
        w=post
    assert total==round(10*scores['panels'][panel][mode]['logical'])
    assert sum(round(10*x['gain']) for x in rows)==total-before
    shadow.cache_clear()
    return rows


def group(xs):
    return dict(n=len(xs),gain=fsum(x['gain'] for x in xs),win=sum(x['gain']>0 for x in xs),
        loss=sum(x['gain']<0 for x in xs),neutral=sum(x['gain']==0 for x in xs))


def main():
    scores,data=read('native'),read('inputs')
    summary={}
    for mode in ('agree','disagree','joint'):
        xs=[item for k in range(4) for item in calculate(k,mode,scores,data)]
        assert len(xs)==scores['stats'][mode]['written']
        assert len({x['operation'] for x in xs})==len(xs)
        result=dict(total=group(xs),same=group([x for x in xs if x['agreement']]),
                    different=group([x for x in xs if not x['agreement']]))
        check(result['total']['gain'],round(scores['pooled'][mode]['logical']-scores['pooled']['shadow']['logical'],8))
        print(mode,result,flush=True)
        summary[mode]=dict(**result,events=xs)
    emit('contribution',dict(exploratory=True,baseline='shadow',results=summary))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
