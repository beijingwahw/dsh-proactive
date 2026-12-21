"""Post hoc archive intervention. At the last unprobed action, before its
draw or labels, check whether the four write experts disagree. No new read.
Freeze action evidence but suppress just the validation-weight update in a
paired intervention. The selected file still updates its ordinary HMM."""
from audit import read,emit,check,plan,start,consume,old,b,fsum
from suffix import tail

arms=['locked','greedy','seek','masked']
def alternative(a,mode):
    assert a['choice']==0 and a['index']%4==3
    u=a['testRole']
    if a['index']==95 or u is None or a['support'] or u==a['first']:return a['first'],False
    if len({b.choose(x['p']) for x in a['branches']})<2:return a['first'],False
    return (a['first'] if mode=='locked' else b.choose(a['p']) if mode=='greedy' else u),True

def replay(c,mode):
    state=start('adaptive')
    events=[]
    path=[]
    for i,(_,d) in enumerate(c['draws']):
        a=plan(state,i,c['swaps'][i] if i<32 else 0,'adaptive')
        first,opportunity=alternative(a,mode) if i>=32 and i%4==3 else (a['first'],False)
        extra=c['values'][i][first] if a['choice'] else None
        role=first^int(d>=(old.LO if extra is not None and extra>1000 else old.HI))
        value=c['values'][i][role]
        before=state
        visible={**a,'first':first}
        test=opportunity and first!=a['first'] and role==a['testRole']
        if mode=='masked' and test:visible['mode']='equal'
        state,step=consume(state,visible,role,value,extra,d,0)
        path.append([a['choice'],first,role,int(value<=1000)])
        if not opportunity:continue
        item=dict(i=i,switched=first!=a['first'],tested=test,hit=int(value<=1000),
            expected=(old.H-old.L)*(a['p'][first]-a['p'][a['first']]))
        if mode=='seek' and first!=a['first']:
            # Intervene only here. Afterwards every branch uses the locked
            # continuation. The current file's hidden alternative is used
            # by the evaluator only, after plans and actions are fixed.
            orig=a['first']^int(d>=old.HI)
            original=c['values'][i][orig]
            base,_=consume(before,a,orig,original,None,d,0)
            mask,_=consume(before,{**visible,'mode':'equal'},role,value,None,d,0)
            def future(s):
                rows=tail(c,i+1,s,'adaptive')
                return dict(hits=sum(r[3] for r in rows),later=sum(r[3] for j,r in enumerate(rows) if j%4),
                            reads=sum(bool(r[0]) for r in rows))
            x,y,z=map(future,(state,base,mask))
            item.update(now=int(value<=1000)-int(original<=1000),future=x['hits']-y['hits'],
                later=x['later']-y['later'],readDelta=x['reads']-y['reads'],
                validationOnly=x['hits']-z['hits'],newActionLearning=z['hits']-y['hits'])
        events.append(item)
    hits=sum(r[3] for r in path[32:])
    later=sum(r[3] for i,r in enumerate(path) if i>=32 and i%4)
    return dict(hits=hits,later=later,reads=state['spent'],logical=(105*hits-22*64-4*state['spent'])/10,
        opportunities=len(events),switches=sum(x['switched'] for x in events),
        tested=sum(x['tested'] for x in events),events=events)

def summarize(rows):
    keys=['hits','later','reads','logical','opportunities','switches','tested']
    r={m:{k:round(fsum(x[m][k] for x in rows),6) for k in keys} for m in arms}
    x=[e for g in rows for e in g['seek']['events'] if e['switched']]
    r['forks']={k:fsum(e[k] for e in x) for k in ['now','future','later','readDelta','validationOnly','newActionLearning']}
    return r

def grade():
    scores={r['key']:r['scores']['adaptive'] for r in read('scores')['series']}
    data=[]
    for n in range(145,152):
        prefix='../phase3-batch'+str(n)+'/'
        meta={x['key']:x for x in read(prefix+'protocol')['cases']}
        for c in read(prefix+'inputs')['cases']:
            row={mode:replay(c,mode) for mode in arms}
            if n==151:
                base=scores[c['key']]
                for m in ['hits','later','reads','logical']:check(row['locked'][m],base[m])
            x=summarize([row])['forks']
            assert x['future']==x['validationOnly']+x['newActionLearning']
            assert row['seek']['hits']-row['locked']['hits']==x['now']+x['future']
            assert row['seek']['later']-row['locked']['later']==x['now']+x['later']
            assert row['seek']['reads']-row['locked']['reads']==x['readDelta']
            data.append(dict(batch=n,source=meta[c['key']]['source'],key=c['key'],**row))
    return dict(postHoc=True,history=summarize([r for r in data if r['batch']!=151]),
        current=summarize([r for r in data if r['batch']==151]),data=data)
if __name__=='__main__':
    d=grade()
    print(d['history'],d['current'])
    emit('probe',d)
