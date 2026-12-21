"""Independent integer scoring and exhaustive certification of each stop."""
import json,math,sys,base64,hashlib
from itertools import product
from collections import Counter, defaultdict
from functools import lru_cache
from statistics import mean
from links import read,HERE

def sign(lo,hi):
    if lo>0:return 'positive'
    if hi<0:return 'negative'
    if lo==hi:return 'equal'
    return 'inconclusive'

def labels():
    out={}
    for op,h in read('vault').items():
        raw=(HERE/'detached'/(op+'.json')).read_bytes()
        assert len(raw)==1024 and hashlib.sha256(raw).hexdigest()==h
        doc=json.loads(raw)
        assert op==doc['operation']==doc['artifact']['operationId']
        payload=base64.b64decode(doc['bytes'],validate=True)
        assert hashlib.sha256(payload).hexdigest()==doc['artifact']['digest']
        x=json.loads(payload)
        assert x==dict(schema='config.v1',revision=1,unit='ms',value=x['value'])
        assert type(x['value'])==int and 0<=x['value']
        hit=x['value']<=1000
        if 'qualifies' in doc['artifact']:assert doc['artifact']['qualifies'] is hit
        out[op]=(doc['revision'],hit)
    return out

def variables(p,truth):
    observed={}
    for x in p['direct']:
        assert observed.setdefault(x['revision'],x['qualifies']) is x['qualifies']
    weights=Counter()
    for x in p['terms']:weights[x['revision']]+=105*x['sign']
    known=4*(p['maskReads']-p['retainReads'])+sum(weights[k]*v for k,v in observed.items())
    hidden={k:c for k,c in weights.items() if k not in observed and c}
    available={}
    for x in p['available']:
        k=x['revision']
        op=x['operation']
        assert truth[op][0]==k
        assert observed.setdefault(k,truth[op][1]) is truth[op][1]
        if k in hidden:available.setdefault(k,op)
    absent=[v for k,v in hidden.items() if k not in available]
    lo=known+sum(min(x,0) for x in absent)
    hi=known+sum(max(x,0) for x in absent)
    probs={v['revision']:v['numerator'] for v in p['forecasts']}
    return lo,hi,tuple(available),available,hidden,probs

def check(job,truth,methods,traces):
    lo,hi,keys,ops,w,probs=variables(job['input'],truth)
    answers={k:int(truth[ops[k]][1]) for k in keys}
    # Enumerate all available label vectors, holding inaccessible values free.
    worlds=[]
    for bits in product((0,1),repeat=len(keys)):
        diff=sum(w[k]*z for k,z in zip(keys,bits))
        worlds.append((bits,lo+diff,hi+diff,sign(lo+diff,hi+diff)))
    fixed=next(x for x in worlds if x[0]==tuple(answers.values()))
    if job['name']=='full':
        assert [fixed[1]/10,fixed[2]/10]==read('linked')['all']['range']
    # Dual certificate. A subset of the observed labels eliminates every world
    # with a different answer iff it hits each disagreement mask.
    masks={sum((b^answers[k])<<i for i,(k,b) in enumerate(zip(keys,x[0]))) for x in worlds if x[3]!=fixed[3]}
    minimal=[]
    for mask in sorted(masks,key=int.bit_count):
        if not any(m&mask==m for m in minimal):minimal.append(mask)
    floor=min(s.bit_count() for s in range(1<<len(keys)) if all(s&m for m in minimal))
    order=lambda k:(-abs(w[k]),k)
    @lru_cache(None)
    def optimum(rest,point,uniform):
        # Independent recursion using signed contributions in original coordinates.
        low=point+sum(min(0,w[k]) for k in rest)
        high=point+sum(max(0,w[k]) for k in rest)
        if sign(lo+low,hi+low)==sign(lo+high,hi+high):return 0,None
        scores=[]
        for k in rest:
            p=512 if uniform else probs[k]
            others=tuple(t for t in rest if t!=k)
            a=optimum(others,point,uniform)[0]
            b=optimum(others,point+w[k],uniform)[0]
            scores.append(((1024-p)*a+p*b,order(k),k))
        value,_,action=min(scores)
        return value+1024**len(rest),action
    counts={}
    for m in methods:
        record=traces[m]
        path,opens=record['transcript'],record['opened']
        assert floor<=len(opens)<=len(keys) and len(path)==len(opens)+1
        remaining=keys
        candidates=worlds
        point=0
        for step,row in enumerate(path):
            outcomes={x[3] for x in candidates}
            assert row['lower']==min(x[1] for x in candidates)/10
            assert row['upper']==max(x[2] for x in candidates)/10
            assert row['used']==step and row['remaining']==len(remaining)
            done=not remaining or (m!='exhaustive' and len(outcomes)==1)
            if done:
                assert step==len(opens) and row['reason']==fixed[3] and not row['next'] and row['expected'] is None
                break
            assert row['reason']=='review' and step<len(opens)
            if m in ('forecast','uniform') and len(remaining)<=14:
                value,key=optimum(remaining,point,m=='uniform')
                assert row['expected']==dict(revision=key,numerator=str(value),exponent=10*len(remaining))
            else:
                key=remaining[0] if m in ('arrival','exhaustive') else min(remaining,key=order)
                assert row['expected'] is None
            assert row['next']==dict(operation=ops[key],revision=key)
            assert opens[step]==dict(operation=ops[key],bytes=1024)
            point+=w[key]*answers[key]
            candidates=[x for x in candidates if x[0][keys.index(key)]==answers[key]]
            remaining=tuple(k for k in remaining if k!=key)
        else:raise AssertionError('incomplete path')
        counts[m]=len(opens)
    optimum.cache_clear()
    return dict(minimum=floor,completions=len(worlds),verdict=fixed[3],fullBounds=[fixed[1]/10,fixed[2]/10],reads=counts)

def rate(sample):
    h,c=sample['host'],sample['meter']
    assert all(type(t) in (float,int) and math.isfinite(t) and t>=0 for t in [*h.values(),*c.values()])
    assert c['elapsed']<=h['wall']+1
    cpu=sum(x['user']+x['system'] for x in (h,c))/1000
    n=len(sample['trace']['opened'])
    assert n<=192
    return dict(cpuMs=cpu,wallMs=h['wall'],credits=.4*n+.001*cpu+.0001*h['wall'])

def score():
    truth=labels()
    runs=iter(read('measurements'))
    methods=read('protocol')['review']['methods']
    results={}
    for j in read('jobs'):
        name=j['name']
        traces={}
        fees=defaultdict(list)
        for rep in range(5):
            for m in methods[rep:]+methods[:rep]:
                sample=next(runs)
                log=sample['trace']
                assert (log['job'],log['method'],log['rep'])==(name,m,rep)
                fees[m].append(rate(sample))
                path={k:v for k,v in log.items() if k!='rep'}
                assert traces.setdefault(m,path)==path
        r=check(j,truth,methods,traces)
        r['meter']={m:{k:round(mean(x[k] for x in a),8) for k in a[0]} for m,a in fees.items()}
        results[name]=r
    assert next(runs,None) is None and len(results)==59
    main=results['full']
    gates={m:main['reads']['forecast']<main['reads'][m] and
           main['meter']['forecast']['credits']<main['meter'][m]['credits'] for m in ('width','arrival')}
    print('Full',main)
    print('Gates',gates,'windows',len(results),'worlds',sum(r['completions'] for r in results.values()))
    return dict(passed=all(gates.values()),deploy=False,gates=gates,windows=results)

if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise SystemExit('invalid options')
    out=score()
    if sys.argv[1:]:
        with (HERE/'audit.json').open('x',newline='\n') as f:json.dump(out,f,indent=2)
    else:assert read('audit')==out
