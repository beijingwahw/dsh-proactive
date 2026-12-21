"""Two independent estimates. Native one-step forks vs full trajectory
counterfactual simulation under exogenous files. Post-hoc only."""
from score import read,emit,old,check,native_hash,trace,HERE,js,plan,start,consume
from oracle import events,dispatch,bit
from math import fsum,isfinite
import json,hashlib,gzip

def price(a):
    assert a['index']%4==3 and a['mode']=='baseline' and a['action']==a['locked']<2
    x=a['locked']
    options=[10.5*fsum(p*w*h for z,p in enumerate(a['joint']) for (_,h,_),w in events(j,z))-2.2 for j in [0,1]]
    gain=options[1-x]-options[x]
    k=1-x if gain>1e-10 else x
    return dict(version='final-revision.v1',index=a['index'],locked=x,action=k,changeCost=0,
        gain=gain,probabilities=[1-k,k],expected=options[k])

def grade_native(c,seen):
    orig=trace(c['key'],'baseline')
    path=HERE/'revision-traces'/(c['key']+'.json.gz')
    with gzip.open(path) as f:windows=json.load(f)
    assert len(windows)==32
    out=[]
    for j,i in enumerate(range(35,96,4)):
        w=orig['windows'][i]
        a=json.loads(w['receipt'])
        q=price(a)
        scores={}
        for t,arm in enumerate(['retain','revise'] if i%8==3 else ['revise','retain']):
            v=windows[2*j+t]
            admit=json.loads(v['receipt'])
            assert admit['id'] not in seen and admit['id']!=a['id']
            seen.add(admit['id'])
            k=q['action'] if arm=='revise' else a['locked']
            check(admit,dict(id=admit['id'],at=a['at'],tenantId='paired',index=i,source=a['id'],
                origin=old.sha(w['receipt'].encode()),arm=arm,quote=q,first=k,choice=0,enable=False,selected='none',
                ordered=[old.S[k],old.S[1-k]],probabilities=[1-k,k],budget=dict(actions=1,reads=0,maxCredits=2.2,modelTokens=0)))
            assert native_hash(v)==v['binding']
            r,_,hit,_,cost=old.native(v,i,admit,c,seen)
            if arm=='retain':
                assert r['decision']['chosenModel']==w['saved']['records'][0]['decision']['chosenModel']
                assert bool(hit)==w['result']['fact']['hit']
            m=v['meter']
            assert m.keys()=={'user','system','wall'} and all(type(t) in (float,int) and isfinite(t) and t>=0 for t in m.values())
            charge=.001*(m['user']+m['system'])/1000+.0001*m['wall']
            scores[arm]=dict(hit=hit,logical=10*hit-cost,charge=charge)
        out.append(dict(index=i,key=c['key'],changed=q['action']!=q['locked'],gain=q['gain'],scores=scores))
    return out

def simulate(c,order,draw,revise):
    s=start('baseline')
    changes=hits=late=0
    for i in range(96):
        a=plan(s,i,order[i] if i<32 else 0,'baseline')
        if revise and i>=32 and i%4==3:
            q=price(a)
            if q['action']!=a['action']:
                changes+=1
                a=dict(a,action=q['action'],first=q['action'],probabilities=q['probabilities'])
        truth=2*int(c['values'][i][0]<=1000)+int(c['values'][i][1]<=1000)
        role,h,symbol=dispatch(a['action'],truth,draw[i])
        x=bool(bit(truth,a['first'])) if a['choice'] else None
        assert consume(s,a,role,h,x,draw[i],0)['symbol']==symbol
        if i>=32:
            hits+=h
            late+=h*int(i%4>=2)
    return dict(hits=hits,later=late,reads=s['spent'],changes=changes,logical=(105*hits-4*s['spent']-22*64)/10)

def grade():
    inputs=read('inputs')
    spec=read('protocol')
    red=read('redraw')
    meta={x['key']:x for x in spec['cases']}
    assert set(x.name for x in (HERE/'revision-traces').glob('*'))=={c['key']+'.json.gz' for c in inputs['cases']}
    seen=set()
    rows=[x for c in inputs['cases'] for x in grade_native(c,seen)]
    native={arm:{k:round(fsum(r['scores'][arm][k] for r in rows),8) for k in ('hit','logical','charge')} for arm in ['retain','revise']}
    native['changes']=[r for r in rows if r['changed']]
    native['predicted']=fsum(x['gain'] for x in native['changes'])
    assert all(x['scores']['retain']['hit']==x['scores']['revise']['hit'] for x in rows if not x['changed'])
    trials=[]
    for rep in range(-1,16):
        diff=[]
        for c in inputs['cases']:
            key=c['key']
            m=meta[key]
            order=c['swaps']
            draws=[x[1] for x in c['draws']]
            if rep>=0:
                raw=hashlib.shake_256(js([spec['version'],m['source'],m['repeat'],rep]).encode()).digest(704)
                order=[v%2 for v in raw[:32]]
                draws=[int.from_bytes(raw[j:j+6],'big') for j in range(128,704,6)]
            base=(red['fixed'] if rep<0 else red['rows'][rep])[key]['baseline']
            if rep<0:
                ref=simulate(c,order,draws,False)
                for k in ['hits','later','reads','logical']:check(base[k],ref[k])
            alt=simulate(c,order,draws,True)
            diff.append({k:round(v-base.get(k,0),5) for k,v in alt.items()})
        trials.append(dict(rep=rep,**{k:round(fsum(d[k] for d in diff),5) for k in diff[0]},paths=diff))
    summary={k:fsum(v[k] for v in trials[1:])/16 for k in diff[0]}
    print('Native',native['retain'],native['revise'],len(native['changes']),native['predicted'])
    print('Sequential', {k:v for k,v in trials[0].items() if k!='paths'},summary)
    return dict(postHoc=True,native=native,simulated=trials,redrawMean=summary)

if __name__=='__main__':emit('revision',grade())
