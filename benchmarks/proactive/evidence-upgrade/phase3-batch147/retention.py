"""Post-hoc four-path mediation on exogenous revisions. Follow the original
full prefix. No additional purchases after the intervention under study.
Change only (a) the next block rank and (b) whether the new label survives
in the filter. Neither branch can see a label from a future action."""
from math import fsum
from reference import load,read,check,move,block,choose,symbol,old,observe
from score import trace,verify

def replay(c,start,mass,rank):
    path=[]
    for j in range(start,96):
        k=rank^int(c['draws'][j][1]>=old.HI)
        v=c['values'][j][k]
        path.append((k,int(v<=1000)))
        _,mass[k]=observe(mass[k],symbol(v,False),False)
        if j%4==3:rank=choose(list(map(block,mass)))
        mass=list(map(move,mass))
    return path

def grade():
    data,_,digest=load()
    credit=read('credit')
    scores=read('scores')
    assert scores['inputs']==digest
    results=[]
    for c,r,events in zip(data['cases'],scores['series'],credit['series'],strict=True):
        assert c['key']==events['key']==r['key']
        t=trace(c['key'],'full')
        for row in events['events']:
            if not row['paid']:continue
            i=row['i']
            fact=t['windows'][i]['result']['fact']
            state=t['windows'][i-1]['result']['state']['mass'][:]
            k=fact['role']
            _,state[k]=observe(state[k],symbol(fact['value'],False),False)
            before=list(map(move,state))
            after=t['windows'][i]['result']['state']['mass']
            assert before[k]==after[k] or max(abs(a-b) for a,b in zip(before[k],after[k]))<1e-12
            paths=[replay(c,i+1,m[:],q) for m in [before,after] for q in [row['stopRank'],row['readRank']]]
            for j in (0,1):assert paths[j][:4]==paths[j+2][:4]
            def delta(a,b,start=0,end=None):
                return 10.5*sum(x[1]-y[1] for x,y in zip(paths[a][start:end],paths[b][start:end],strict=True))
            direct=delta(1,0,0,4)-.4
            # Two equally valid orders of intervention attribute interactions differently.
            feedback=delta(1,0,4)
            retention=delta(3,1,4)
            retainedFirst=delta(2,0,4)
            feedbackSecond=delta(3,2,4)
            check(direct,row['actual'])
            check(direct+feedback+retention,row['suffixNet'])
            check(direct+retainedFirst+feedbackSecond,row['suffixNet'])
            if not row['changed']:assert feedback==feedbackSecond==0
            results.append(dict(key=c['key'],source=r['source'],i=i,changed=row['changed'],
                direct=direct,actionFeedback=feedback,retention=retention,retainedFirst=retainedFirst,
                feedbackSecond=feedbackSecond,total=row['suffixNet'],
                hits=[sum(h for _,h in v) for v in paths]))
    def group(rows):
        return dict(n=len(rows),**{k:fsum(row[k] for row in rows) for k in
            ['direct','actionFeedback','retention','retainedFirst','feedbackSecond','total']})
    return dict(kind='post-hoc, full prefixes, no subsequent purchase',promotion=False,
        all=group(results),unchanged=group([r for r in results if not r['changed']]),
        changed=group([r for r in results if r['changed']]),rows=results)

if __name__=='__main__':
    result=grade()
    for k in ('all','changed','unchanged'):print(k,result[k])
    verify('retention',result)
