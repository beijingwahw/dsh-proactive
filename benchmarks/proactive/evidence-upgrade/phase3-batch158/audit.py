"""B156 integer scorer for the exploratory B157 guard replication."""
import json,math,sys,base64,hashlib
from collections import Counter, defaultdict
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


def score():
    truth=labels()
    traces=read('measurements')
    jobs=read('jobs')
    methods=['width','slack0','slack1']
    assert len(traces)==len(jobs)*5*len(methods)
    result={}
    for j,job in enumerate(jobs):
        lo,hi,keys,ops,w,_=variables(job['input'],truth)
        total=sum(w[k]*truth[ops[k]][1] for k in keys)
        final=sign(lo+total,hi+total)
        if j==0:assert [(lo+total)/10,(hi+total)/10]==read('linked')['all']['range']
        costs=defaultdict(list)
        counts={}
        for r in range(5):
            for m in range(3):
                record=traces[15*j+3*r+m]
                t=record['trace']
                name=methods[(r+m)%3]
                assert (t['job'],t['rep'],t['method'])==(job['name'],r,name)
                point=0
                remain=set(keys)
                assert len(t['transcript'])==1+len(t['opened'])
                for i,status in enumerate(t['transcript']):
                    a=point+sum(min(0,w[k]) for k in remain)
                    b=point+sum(max(0,w[k]) for k in remain)
                    assert (status['lower'],status['upper'],status['used'],status['remaining'])==(
                        (lo+a)/10,(hi+b)/10,i,len(remain))
                    done=sign(lo+a,hi+a)==sign(lo+b,hi+b)
                    if i==len(t['opened']):
                        assert done and status['reason']==final and status['next'] is None
                        break
                    assert not done
                    k=status['next']['revision']
                    assert k in remain and status['next']['operation']==ops[k]
                    if name=='width':assert k==min(remain,key=lambda z:(-abs(w[z]),z))
                    assert t['opened'][i]==dict(operation=ops[k],bytes=1024)
                    point+=w[k]*truth[ops[k]][1]
                    remain.remove(k)
                n=len(t['opened'])
                assert counts.setdefault(name,n)==n
                host,child=record['host'],record['meter']
                assert all(math.isfinite(x) and x>=0 for x in [*host.values(),*child.values()])
                cpu=sum(v[k] for k in ['user','system'] for v in [host,child])
                costs[name].append(n*.4+cpu/1e6+host['wall']*.0001)
        assert counts['slack0']<=counts['width'] and counts['slack1']<=counts['width']+1
        result[job['name']]=dict(sign=final,available=len(keys),reads=counts,
            meanCost={m:round(mean(v),8) for m,v in costs.items()})
    return result

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=score()
    print(result['full'])
    if sys.argv[1:]==['--record']:
        with (HERE/'audit.json').open('x',newline='\n') as f:json.dump(result,f,indent=2)
    else:assert not sys.argv[1:] and result==read('audit')
