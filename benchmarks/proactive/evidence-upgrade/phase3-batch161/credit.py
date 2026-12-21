"""Fixed-archive policy difference by prefix substitution.
Decomposes a joint-vs-control return into choice and observation contributions.
No causal extrapolation to tools that alter the environment.
"""
from functools import lru_cache
from joint_oracle import start,plan,learn,solve
from replay import outcomes,inputs
from score_native import read,emit


def proposal(states, i, mode):
    w=[s['allocation'] for s in states]
    p=solve(w,1 if i==95 or mode=='myopic' else 2,mode!='single',(i-32)%len(w))
    return p['candidates'][p['chosen']]['actions']


def step(states,i,actions,mode,cases):
    first=[a%2 for a in actions]
    paid=[j for j,a in enumerate(actions) if a>=2]
    assert len(paid)<=1
    hits,_,samples=outcomes(first,paid[0] if paid else None,cases,i)
    reward=105*sum(hits)-22*len(first)-4*len(paid)
    return reward,learn(states,mode,i,samples),any(s['disclosed'] is not None for s in samples)


def compare(initial, cases, control, stats, events):
    # V_b(t,s) is realized utility under b on the same exogenous suffix.
    # Cache by exact weights. Neither unseen labels nor future rewards enter proposal().
    @lru_cache(maxsize=4096)
    def suffix(i,weights):
        if i==96:return 0
        states=[dict(direct=w,allocation=w) for w in weights]
        a=proposal(states,i,control)
        r,w,_=step(states,i,a,control,cases)
        return r+value(i+1,w)

    def value(i,states):
        # Only allocation enters the test policy and its next allocation.
        return suffix(i,tuple(tuple(s['allocation']) for s in states))

    states=initial
    base=value(48,states)
    assert base==round(10*stats[control]['logical'])
    total=0
    output=[]
    for i in range(48,96):
        a=proposal(states,i,'joint')
        b=proposal(states,i,control)
        r,after,extra=step(states,i,a,'joint',cases)
        rb,following,_=step(states,i,b,control,cases)
        assert rb+value(i+1,following)==value(i,states)
        # Use the new action but assimilate only what the control would retain.
        r0,without,_=step(states,i,a,control,cases)
        assert r0==r
        immediate=r-rb
        adaptation=value(i+1,without)-value(i+1,following)
        observation=value(i+1,after)-value(i+1,without)
        if not extra or control=='myopic':assert observation==0
        if a==b:assert immediate==adaptation==0
        if i==95:assert adaptation==observation==0
        if a!=b or (extra and control=='single'):
            source=next((j for j,x in enumerate(a) if x>=2),None)
            alt=next((j for j,x in enumerate(b) if x>=2),None)
            changed=[j for j,(x,y) in enumerate(zip(a,b)) if x%2!=y%2]
            kind=('same' if a==b else 'read' if source!=alt else 'order' if changed==[source] else 'other')
            output.append(dict(index=i,actions=a,baseline=b,kind=kind,pair=extra,
                    immediate=immediate,continuation=adaptation,observation=observation,
                    total=immediate+adaptation+observation))
        total+=r
        states=after
    assert total==round(10*stats['joint']['logical'])
    assert sum(x['total'] for x in output)==total-base
    if control=='myopic':
        assert len(events)==len(output)
        for e,x in zip(events,output,strict=True):
            assert (x['index'],x['kind'],x['actions'],x['baseline'],x['immediate'])==(
                e['index'],e['kind'],e['chosen'],e['greedy'],105*e['delta'])
    suffix.cache_clear()
    return output


def panel(batch,k,rows):
    data,cfg,_=inputs(batch)
    cases=data['cases'][k::4]
    states=start(len(cases))
    spent=0
    for i in range(48):
        p=plan(states,'joint',i,[c['swaps'][i] if i<32 else 0 for c in cases],spent,cfg['tapes'][k][i])
        first=[q['first'] for q in p['quotes']]
        _,_,samples=outcomes(first,p['selected'],cases,i)
        states=learn(states,'joint',i,samples)
        spent+=int(p['selected'] is not None)
    assert spent==16
    return [dict(batch=batch,panel=k,control=m,**x) for m in ['myopic','single']
            for x in compare(states,cases,m,rows['panels'][k],[e for e in rows['events'] if e['panel']==k])]


def summary(xs):
    s={j:sum(x[j] for x in xs)/10 for j in ('immediate','continuation','observation','total')}
    return dict(s,count=len(xs),positive=sum(x['observation']>0 for x in xs),
                negative=sum(x['observation']<0 for x in xs),pairs=sum(x['pair'] for x in xs),
                changed=sum(x['kind']!='same' for x in xs))


def main():
    from concurrent.futures import ProcessPoolExecutor
    tables=read('replay')['archives']
    with ProcessPoolExecutor(max_workers=4) as pool:
        futures=[pool.submit(panel,int(b),k,data) for b,data in tables.items() for k in range(4)]
        rows=[x for f in futures for x in f.result()]
    totals={}
    for mode in ('myopic','single'):
        selected=[x for x in rows if x['control']==mode]
        totals[mode]=dict(all=summary(selected),
           groups={b:summary([x for x in selected if x['batch']==int(b)]) for b in tables},
           kinds={k:summary([x for x in selected if x['kind']==k]) for k in ['order','read','other','same']})
        print(mode,totals[mode]['all'])
    emit('credit',dict(exploratory=True,unit='tenths per event, credits in summaries',totals=totals,rows=rows))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    main()
