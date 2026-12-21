"""Post-hoc, finite-horizon value of forcing a validation. Use no hidden
file, current draw or future outcomes in the quote. Model evolves separately
from the learner. Local return includes current action and next whole block."""
from audit import b,emit,read,plan,start,consume,check,old,mix,future,fsum
from probe import alternative
from itertools import product

# Representatives of the four sets. They only enter model transitions.
values=[710,910,1100,1500]
def dist(w):
    out=[b.observe(w,z,False) for z in range(4)]
    assert abs(fsum(r[0] for r in out)-1)<1e-9
    return out

def next_block(agent,world,i):
    a=plan(agent,i,0,'adaptive')
    u=a['first']
    # In an open-loop three-action commitment the later observations
    # do not change dispatch. Integrate them by the Markov matrix.
    pm=[dist(w) for w in world]
    score=[[future(b.move(posterior)) for _,posterior in table] for table in pm]
    groups={}
    for z in product(range(4),repeat=2):
        prob=pm[0][z[0]][0]*pm[1][z[1]][0]
        inspection=values[z[u]] if a['choice'] else None
        cut=old.LO if inspection is not None and inspection>1000 else old.HI
        for d,p in [(0,old.L),(old.LO,old.H-old.L),(old.HI,1-old.H)]:
            chosen=u^int(d>=cut)
            identifier=(chosen,z[chosen],inspection,d)
            # Only permitted observations determine the next priority.
            if identifier not in groups:
                state,_=consume(agent,a,chosen,values[z[chosen]],inspection,d,0)
                groups[identifier]=state['locked']
            k=groups[identifier]
            local=int(z[chosen]<2)
            rest=old.H*score[k][z[k]]+(1-old.H)*score[1-k][z[1-k]]
            yield prob*p,local,rest,int(inspection is not None)

def cost(now,then,following,reads):
    return 10.5*(now+then+following)-2.2*5-.4*reads

def quote(state,a):
    i=a['index']
    assert alternative(a,'seek')[1] and i<=91
    u=a['testRole']
    # Only the target role varies across the four experts, so their mixture
    # factorizes on this two-role window. The HMM is a predictive assumption.
    assert all(pair[1-u]==state['bank'][0][1-u] for pair in state['bank'])
    worlds=[mix(a['weights'],[pair[k] for pair in state['bank']]) for k in [0,1]]
    choices=[]
    for role in [0,1]:
        parts=[]
        for z,(p,post) in enumerate(dist(worlds[role])):
            # At a non-probe window the learner observes the action's full
            # numeric category. Its trial weights see just the verified bit.
            successor,_=consume(state,a,role,values[z],None,0 if role==a['first'] else old.HI,0)
            world=[b.move(w) for w in worlds]
            world[role]=b.move(post)
            branch=list(next_block(successor,world,i+1))
            assert abs(fsum(x[0] for x in branch)-1)<1e-9
            parts.append([p,int(z<2),*[fsum(x[0]*x[j] for x in branch) for j in [1,2,3]]])
        choices.append([fsum(x[0]*x[j] for x in parts) for j in range(1,5)])
    terms=[]
    for first in [a['first'],u]:
        avg=mix([old.H,1-old.H],[choices[first],choices[1-first]])
        assert abs(avg[0]-(old.H*a['p'][first]+(1-old.H)*a['p'][1-first]))<1e-9
        terms.append(dict(first=first,current=avg[0],next=avg[1],rest=avg[2],reads=avg[3],net=cost(*avg)))
    return dict(terms=terms,gain=terms[1]['net']-terms[0]['net'],
        current=10.5*(terms[1]['current']-terms[0]['current']))

def step(c,state,i,first=None):
    a=plan(state,i,c['swaps'][i] if i<32 else 0,'adaptive')
    if first is not None:
        assert not a['choice']
        a['first']=first
    u=a['first']
    extra=c['values'][i][u] if a['choice'] else None
    d=c['draws'][i][1]
    role=u^int(d>=(old.LO if extra is not None and extra>1000 else old.HI))
    v=c['values'][i][role]
    next_state,_=consume(state,a,role,v,extra,d,0)
    return next_state,int(v<=1000),int(extra is not None)

def local(c,i,state,k):
    state,now,_=step(c,state,i,k)
    hits=reads=0
    for j in range(i+1,i+5):
        state,x,y=step(c,state,j)
        hits+=x;reads+=y
    return dict(now=now,future=hits,reads=reads,net=cost(now,hits,0,reads))

def evaluate(c,ref):
    state=start('adaptive')
    hits=reads=later=0
    rows=[]
    for i in range(96):
        first=None
        if i>=32 and i%4==3:
            a=plan(state,i,0,'adaptive')
            k,eligible=alternative(a,'seek')
            if eligible:
                proposal=quote(state,a)
                accepted=proposal['gain']>1e-10
                first=k if accepted else a['first']
                base=local(c,i,state,a['first'])
                test=local(c,i,state,k)
                rows.append(dict(key=c['key'],i=i,**proposal,accepted=accepted,
                    now=test['now']-base['now'],future=test['future']-base['future'],
                    actual=round(test['net']-base['net'],6)))
        state,x,y=step(c,state,i,first)
        if i>=32:
            hits+=x;reads+=y
            if i%4:later+=x
    return dict(delta=round((105*hits-4*reads-22*64)/10-ref['locked']['logical'],6),
        hits=hits-ref['locked']['hits'],later=later-ref['locked']['later'],reads=reads-ref['locked']['reads'],events=rows)

def grade():
    reference={x['key']:x for x in read('probe')['data']}
    assert len(reference)==len(read('probe')['data'])
    result=[]
    for n in range(145,152):
        for c in read('../phase3-batch'+str(n)+'/inputs')['cases']:
            result.append(dict(key=c['key'],batch=n,**evaluate(c,reference[c['key']])))
    def group(rows):
        events=[e for r in rows for e in r['events']]
        accepted=[e for e in events if e['accepted']]
        return dict(n=len(events),accepted=len(accepted),sacrifice=sum(e['current']<0 for e in accepted),
            predicted=fsum(e['gain'] for e in accepted),actual=fsum(e['actual'] for e in accepted),
            **{k:fsum(r[k] for r in rows) for k in ['delta','hits','later','reads']})
    return dict(postHoc=True,history=group(result[:-len(read('inputs')['cases'])]),
        current=group([r for r in result if r['batch']==151]),series=result)

if __name__=='__main__':
    out=grade()
    print(out['history'],out['current'])
    emit('value',out)
