"""Enumerate compatible file truth for each observation and require exact
agreement with the separately executed target path through the first gap."""
from score177 import HERE,read,trace,outcome,check
from collections import defaultdict
import json,sys


def main():
    report=read(HERE/'projected.json')
    num=len(read(HERE/'inputs.json')['cases'])
    seen=set()
    grouped=defaultdict(list)
    paths={}
    for r in report:
        i,k,l,t=(r[key] for key in ('source','panel','logger','target'))
        assert (i,k,l,t) not in seen
        seen.add((i,k,l,t))
        def load(m):
            tag=(i,k,m)
            if tag not in paths:
                path=trace(f'native/{i}-{k}-{m}.json.gz')
                paths[tag]=[(json.loads(d['admission'])['plan'],d['w']['fact']) for d in path['days']]
            return paths[tag]
        behavior=load(l)
        target=load(t)
        prefix=0
        extra=0
        n=len(r['path'])
        assert 1<=n<=32
        for j,e in enumerate(r['path']):
            logged,f=behavior[j]
            plan,actual=target[j]
            assert e['day']==logged['index']==plan['index']==64+j and e['logged']==logged['action'] and e['target']==plan['action']
            assert e['overlaps']==(e['logged']==e['target'])
            if not e['overlaps']:extra+=1
            values=[outcome(z,plan['action'],f['draw']) for z in range(4)
                    if outcome(z,logged['action'],f['draw'])[0]==f]
            assert any(x[0]==actual for x in values)
            assert e['lower']==min(x[2] for x in values) and e['upper']==max(x[2] for x in values)
            assert e['feedbackKnown']==all(x[0]==actual for x in values)
            if not e['feedbackKnown']:
                assert j+1==n and not r['complete']
                left=31-j
                assert r['lo']==prefix+e['lower']-22*left-4*((left+1)//2)
                assert r['hi']==prefix+e['upper']+83*left
                bounds=[]
                for (log,fact),(p,_) in zip(behavior[j+1:],target[j+1:],strict=True):
                    first=log['action']%2
                    assert first==p['first']
                    options=[first,first+2] if p['index']%2 and t!='never' else [first]
                    possible=[outcome(z,a,fact['draw'])[2] for z in range(4) for a in options
                              if outcome(z,log['action'],fact['draw'])[0]==fact]
                    bounds.append(dict(lower=min(possible),upper=max(possible)))
                assert bounds==r['tail']
                for key in ('lower','upper'):
                    assert r[key]==prefix+e[key]+sum(b[key] for b in bounds)
                break
            prefix+=e['lower']
        else:assert n==32 and r['complete'] and not r['tail'] and r['lo']==r['hi']==r['lower']==r['upper']==prefix
        def reward(p):return sum(105*int(f['hit'])-22-4*int(x['action']>=2) for x,f in p)
        logged=reward(behavior)
        assert r['lower']<=reward(target)<=r['upper']
        grouped[l+' to '+t].append((r,logged,extra))
    assert len(seen)==12*num and len(grouped)==12
    summary={}
    for name,rows in grouped.items():
        assert len(rows)==num
        gaps=[r['path'][-1] for r,_,_ in rows if not r['complete']]
        lower=sum(r['lower']-v for r,v,_ in rows)/10
        upper=sum(r['upper']-v for r,v,_ in rows)/10
        summary[name]=dict(complete=num-len(gaps),nonoverlap=sum(x for _,_,x in rows),
            uniqueCurrentOnly=sum(x['lower']==x['upper'] for x in gaps),
            logicalDifference=[lower,upper],targetPoint=None if gaps else lower,
            broad=[sum(r[key]-v for r,v,_ in rows)/10 for key in ('lo','hi')],
            identifiedIPS=False,ess=None,maximumWeight=None)
        print(name,summary[name])
    path=HERE/'projection-report.json'
    output=dict(postHoc=True,ips=None,population=None,unit='work-credit',directions=summary)
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(output,f,indent=2)
    else:
        assert not sys.argv[1:]
        check(read(path),output)


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
