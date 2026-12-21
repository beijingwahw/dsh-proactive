"""Native path oracle. Candidate construction never sees task truth or logged scores."""
import sys,gzip,json,re
from concurrent.futures import ProcessPoolExecutor
from math import fsum
from functools import lru_cache
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch173'))
import archive_data174 as data
from audit_oracle173 import PRIOR,check,verify,optimize,outcome,UTILITY
from transition_oracle import solve,distribution,table,initial,update,sha
from window_oracle import old,js,native_hash,base,compare_task
TOL=1e-10
DESIGN=data.spec()
from prefix_oracle import evaluate as verify_prefix
CASES=json.loads((HERE/'inputs.json').read_bytes())['cases']


def reserve(laws):
    # Alternative to integrating the sorted CDF. Convolve future maxima
    # after each possible direct choice, retaining all 32 opening vectors.
    def expand(j,a):
        d=distribution(laws[j],a,True)
        now=fsum(p*x for p,x in zip(map(fsum,laws[j]),UTILITY[a]))
        return now+fsum(p*r for p,r,_ in d),[(p,g) for p,r,g in d]
    events=[[expand(j,a) for a in (0,1)] for j in range(len(laws))]
    def branch(j,mass,score,actions):
        if j==len(laws):
            yield score+fsum(k*v for k,v in mass.items()),actions
            return
        for a,(reward,groups) in enumerate(events[j]):
            merged={}
            for k,q in mass.items():
                for p,g in groups:
                    key=max(k,g)
                    merged[key]=merged.get(key,0.)+q*p
            yield from branch(j+1,merged,score+reward,[a]+actions)
    events.reverse()
    candidates=list(branch(0,{0.:1.},0.,[]))
    peak=max(x for x,_ in candidates)
    return next(item for item in candidates if item[0]>=peak-TOL)


def myopic(laws,allowed,rotation):
    m=solve(laws,1,allowed,True,rotation)
    return m['candidates'][m['chosen']]['actions']


@lru_cache(380)
def quotes(raw):return verify(json.loads(raw))


def opening(mode,streams,laws,rotation):
    now=[list(map(lambda a:optimize(t,a),range(4))) for t in laws]
    base=[max(u[:2]) for u in now]
    baseline=fsum(base)
    gains=[max(u[2:])-v for u,v in zip(now,base)]
    live=max(gains)
    wait,delayed=reserve(laws)
    archive=ideal=None
    req=None
    if mode in ('archive','flex','opening'):
        models=[quotes(js(s)) for s in streams]
        for t,m in zip(laws,models):check(t,m['law'])
        offers=[(q['value']-base[j],j,q) for j,p in enumerate(models) for q in p['offers']]
        archive=max(x for x,j,q in offers)
        ideal=max(p['upper']-v for p,v in zip(models,base))
        assert archive<=ideal+1e-9
    actions=[int(u[1]>u[0]+TOL) for u in now]
    choice='direct'
    if mode=='myopic':
        actions=myopic(laws,True,rotation)
        if max(actions)>=2:choice='live'
    elif mode=='wait' or (mode not in ('never','opening','archive') and
                          wait-baseline>max(0,live,archive or 0)+TOL):
        choice='wait'
        actions=delayed
    elif mode=='archive' or archive is not None and archive>max(0,live)+TOL:
        choice='archive'
        _,j,q=next(c for c in offers if c[0]>=archive-TOL)
        req=dict(stream=j,index=q['index'],role=q['role'],prefix=sha([PRIOR,streams]))
        actions[j]=-1
    elif mode!='never' and live>TOL:
        choice='live'
        j=next(j for j,v in enumerate(gains) if v>=live-TOL)
        actions[j]=2+int(now[j][3]>now[j][2]+TOL)
    return dict(version=DESIGN['version'],mode=mode,choice=choice,request=req,actions=actions,laws=laws,
        alternatives=dict(baseline=baseline,live=live,reserve=wait-baseline,archive=archive,ideal=ideal))


def read(p):
    with gzip.open(p) as file:return json.load(file)


def evaluate(k,mode,t,pre,ids):
    policy='wait' if mode.startswith('wait-') else 'flex' if mode=='bounded' else mode
    memory=mode.removeprefix('wait-')
    cases=CASES[k::4]
    n=len(cases)
    assert 1<=len(cases)<=3 and (t['panel'],t['mode'])==(k,mode)
    series=t['series']
    assert re.fullmatch('[a-f0-9-]{36}',series) and series not in ids
    ids.add(series)
    streams=[[] if memory in ('reset','static') else [x['state']['samples'][j] for x in pre] for j in range(n)]
    previous=sha([DESIGN,k,mode,series])
    masses=[initial('temporal') for s in streams]
    for j,s in enumerate(streams):
        for x in s:masses[j]=update('temporal',masses[j],x)
    archive=[[w['saved']['records'][0] for w in x['windows']] for x in pre]
    waits=first=second=hit=late=lateReads=oldReads=openingHits=rescued=0
    brier=integrated=0.
    meter=dict(user=0,system=0,wall=0.)
    credit=[sum(x['windows'][j]['saved']['records'][0]['verdict']['costs']['total'] for x in pre) for j in range(n)]
    events=[]
    skipped=queries=0
    for i,day in zip(range(64,96),t['days'],strict=True):
        a=json.loads(day['admission'])
        assert a['previous']==previous and a['i']==i
        laws=[table('temporal',m) for m in masses]
        rotation=(i-32)%n
        if i%2==0:
            proposal=opening(policy,streams,laws,rotation)
            if mode=='bounded':
                b=proposal['alternatives']
                outside=max(0,b['reserve'],b['live'])
                margin=outside-b['ideal']
                count=sum(sum(s['disclosed'] is None for s in stream) for stream in streams)
                check(day['certificate'],dict(version='boundary-value.v1',queries=count,
                    bound=b['ideal'],outside=outside,margin=margin,skipped=margin>1e-8))
                queries+=count
                if margin>1e-8:
                    assert proposal['choice']!='archive' and b['archive']<=b['ideal']+1e-9
                    skipped+=count
                    b['archive']=None
            else:assert day['certificate'] is None
            check(json.loads(a['proposal']),proposal)
            actions=proposal['actions'][:]
            req=proposal['request']
            waiting=proposal['choice']=='wait'
            waits+=waiting
            units=0
            reads=0
            event=dict(index=i,choice=proposal['choice'],alternatives=proposal['alternatives'])
        else:
            assert a['proposal']=='null' and day['certificate'] is None
            actions=myopic(laws,waiting,rotation)
            req=None
        if req:
            j,h,r=req['stream'],req['index'],req['role']
            s=streams[j][h]
            assert s['role']==1-r and s['disclosed'] is None and h<i
            saved=archive[h][j]
            truth=cases[j]['values'][h][r]<=1000
            check(a['reply'],dict(request=req,id=saved['task']['id'],operation=saved['operationId'],
                stream=cases[j]['key'],bytes=saved['observation']['files'][old.S[r]],hit=truth))
            streams[j][h]=dict(s,disclosed=truth)
            masses[j]=initial('temporal')
            for x in streams[j]:masses[j]=update('temporal',masses[j],x)
            laws[j]=table('temporal',masses[j])
            actions[j]=int(optimize(laws[j],1)>optimize(laws[j],0)+TOL)
            reads+=1
            oldReads+=1
            credit[j]+=.4
            units-=4
            lateReads+=int(i>=80)
        else:assert a['reply'] is None
        check(a['actions'],actions)
        check(a['laws'],laws)
        key=sha([previous,i,a['proposal'],a['reply'],a['actions'],a['laws']])
        assert a['key']==key
        selected=next((j for j,x in enumerate(actions) if x>=2),None)
        cfg=dict(series=series,streams=[x['key'] for x in cases])
        plan=dict(selected=selected,quotes=[dict(first=x%2) for x in actions])
        samples=[]
        records=[]
        assert len(day['windows'])==len(a['tasks'])==n
        for j,(case,task,w) in enumerate(zip(cases,a['tasks'],day['windows'],strict=True)):
            compare_task(task,cfg,j,i,key,plan)
            assert w['receipt']==js(task) and w['binding']==native_hash(w)
            r,truth,h,lift,cost=old.native(w,i,task,case,ids)
            z=2*int(truth['s0'])+int(truth['s1'])
            fact,sample,u=outcome(z,actions[j],case['draws'][i][1])
            assert h==fact['hit'] and old.S[fact['chosen']]==r['decision']['chosenModel']
            check(w['sample'],sample)
            assert abs(u/10-(10*h-cost))<1e-9
            credit[j]+=cost
            units+=u
            paid=actions[j]>=2
            reads+=paid
            first+=int(not i%2 and paid)
            second+=int(i%2 and paid)
            openingHits+=int(not i%2 and h)
            hit+=h
            late+=int(i>=80 and h)
            lateReads+=int(i>=80 and paid)
            rescued+=lift
            integrated+=UTILITY[actions[j]][z]
            brier+=fsum((v-int(l==z))**2 for l,v in enumerate(map(fsum,a['laws'][j])))
            samples.append(sample)
            records.append(r)
        assert reads<=1
        archive.append(records)
        if memory not in ('reset','static','frozen'):
            for j in range(n):
                s=samples[j-1 if memory=='shuffle' else j]
                if memory=='masked':s=dict(s,disclosed=None)
                streams[j].append(s)
                masses[j]=update('temporal',masses[j],s)
        previous=sha([key,[[w['binding'],w['sample']] for w in day['windows']],streams])
        assert day['previous']==previous
        base.meter(day['meter'],meter)
        meter=day['meter']
        if i%2:
            events.append(dict(**event,units=units,reads=reads))
        else:event['opening']=units
    prefix=pre[-1]['meter']
    cpu=(meter['user']+meter['system']+prefix['user']+prefix['system'])/1000
    wall=meter['wall']+prefix['wall']
    assert cpu<=90000 and wall<=180000
    charge=cpu*.001+wall*.0001
    paid=first+second+oldReads
    assert paid<=16 and max(credit)+charge<=320
    logical=(105*hit-22*32*n-4*paid)/10
    assert sum(e['units'] for e in events)==round(logical*10)
    return dict(skipped=skipped,queries=queries,hits=hit,opening=openingHits,later=hit-openingHits,waits=waits,first=first,second=second,
        archive=oldReads,rescued=rescued,logical=logical,net=logical-charge,late=(105*late-22*16*n-4*lateReads)/10,
        integrated=integrated-.4*oldReads,brier=brier/(32*n),cpuMs=cpu,wallMs=wall,events=events)


def panel(k):
    ids=set()
    raw=(HERE/'inputs.json').read_bytes()
    pre=verify_prefix(read(HERE/f'traces/{k}-random.json.gz'),'random',k,json.loads(raw),DESIGN,data.sha(raw),ids)
    out={}
    def trace(m):return read(HERE/f'native/{k}-{m}.json.gz')
    for mode in DESIGN['modes']:
        out[mode]=evaluate(k,mode,trace(mode),pre,ids)
        print(k,mode,out[mode]['hits'],flush=True)
    for x,y in zip(trace('bounded')['days'],trace('flex')['days'],strict=True):
        a,b=(json.loads(z['admission']) for z in (x,y))
        assert a['actions']==b['actions'] and a['laws']==b['laws']
        for field in ('request','stream','bytes','hit'):
            assert (a['reply'] or {}).get(field)==(b['reply'] or {}).get(field)
        for v,w in zip(x['windows'],y['windows'],strict=True):
            assert v['sample']==w['sample']
            l,r=(z['saved']['records'][0] for z in (v,w))
            for field in ('chosenModel','behaviorProbabilities'):
                assert l['decision'][field]==r['decision'][field]
            assert l['verdict']==r['verdict']
    return out


def main():
    assert data.materialize()==json.loads((HERE/'inputs.json').read_bytes())
    n=len(CASES)//4
    assert 1<=n<=3 and len(CASES)==4*n
    assert {p.name for p in (HERE/'native').iterdir()}=={f'{k}-{m}.json.gz' for k in range(4) for m in DESIGN['modes']}
    assert {p.name for p in (HERE/'traces').iterdir()}=={f'{k}-random.json.gz' for k in range(4)}
    with ProcessPoolExecutor(4) as workers:panels=list(workers.map(panel,range(4)))
    result={}
    for mode in DESIGN['modes']:
        rows=[r[mode] for r in panels]
        agg={k:sum(r[k] for r in rows) for k in rows[0] if k!='events'}
        agg['brier']/=4
        result[mode]=agg
        print(mode,agg['hits'],round(agg['logical'],2),round(agg['net'],2),agg['waits'])
    def delta(m,l):
        return {k:round(result[m][k]-result[l][k],9) for k in ('hits','logical','late','net','integrated','cpuMs','wallMs')}
    diffs={m:delta('wait',m) for m in DESIGN['modes'] if m!='wait'}
    gates={m:all(d[k]>0 for k in ('logical','late','net','integrated')) for m,d in diffs.items()}
    gates['sources']=n>=3
    gates['panels']=sum(r['wait']['logical']>r['wait-frozen']['logical'] for r in panels)>=3
    gains=delta('bounded','flex')
    faster=all(r['bounded']['cpuMs']<r['flex']['cpuMs'] for r in panels)
    assert gains['logical']==0 and gains['integrated']==0
    report=dict(sources=n,tasksPerMode=128*n,panels=panels,aggregate=result,delta=diffs,
        gates=gates,passed=all(gates.values()),equivalence=True,costDelta=gains,
        lowerCpuAllPanels=faster,promotion=False,offPolicy='unidentified, missing path support')
    print(gates,gains,faster)
    p=HERE/'result.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',newline='\n') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(p.read_bytes()),report)


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()


